import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { lastUsableAt } from '../../shared/commerce';
import type { BudgetedReads } from './customerReads';
import { voucherCodeMask } from './orderLifecycle';
import { voucherStatus } from './returnPlan';

/** Vouchers and packages read per profile; more marks the ledger partial. */
export const BENEFITS = 50;
/** Usable instruments ending within this many days are marked as expiring. */
export const EXPIRING_DAYS = 30;
const DAY = 86_400_000;

/** A profile whose instruments count for the customer: the customer itself, or one merged into it. */
export type Owner = { _id: Id<'customers'>; name: string; merged: boolean };
export type OwnedGrant = { grant: Doc<'sessionGrants'>; owner: Owner };
export type OwnedVoucher = { voucher: Doc<'vouchers'>; owner: Owner };

/**
 * The vouchers (`vouchers.customerId`) and package grants (`sessionGrants.ownerId`) each profile owns.
 * Merge leaves them on the merged profile, so callers pass the whole merge chain. Per profile: the 50
 * grants with the latest expiry, and 50 vouchers, active ones first (the index sorts status `active`
 * before `disabled`, `expired` and `revoked`).
 */
export async function ownedBenefits(ctx: QueryCtx, owners: readonly Owner[], read: BudgetedReads) {
	const grants: OwnedGrant[] = [];
	const vouchers: OwnedVoucher[] = [];
	for (const owner of owners) {
		read.next();
		for (const grant of await read.rows(ctx.db.query('sessionGrants').withIndex('by_ownerId_and_expiresAt', q => q.eq('ownerId', owner._id)).order('desc').take(BENEFITS + 1), BENEFITS)) grants.push({ grant, owner });
		for (const voucher of await read.rows(ctx.db.query('vouchers').withIndex('by_customerId_and_status', q => q.eq('customerId', owner._id)).take(BENEFITS + 1), BENEFITS)) vouchers.push({ voucher, owner });
	}
	return { grants, vouchers };
}

/** Names read once each (package versions, branches), counted against the budget. */
export function nameReader(ctx: QueryCtx, read: BudgetedReads) {
	const names = new Map<string, Promise<string | null>>();
	return (id: Id<'packageVersions'> | Id<'branches'>) => {
		let name = names.get(id);
		if (!name) {
			name = read.get(ctx.db.get(id)).then(doc => doc?.name ?? null);
			names.set(id, name);
		}
		return name;
	};
}

/** A voucher's label as Checkout shows it: its name, else its masked code. */
export async function voucherLabel(ctx: QueryCtx, voucher: Doc<'vouchers'>) {
	return voucher.name ?? await voucherCodeMask(ctx, voucher) ?? 'Gift voucher';
}

export type LedgerState = 'active' | 'paused' | 'expired' | 'used' | 'disabled';

/** Active or paused, with something left. */
const usable = (state: LedgerState) => state === 'active' || state === 'paused';

/**
 * Each instrument with what is left (the stored balance Checkout spends from: paid plus goodwill
 * units or money), when it ends, whether it ends within 30 days, and when it was last used. State
 * follows Checkout's rule (returnPlan voucherStatus; a package as Checkout checks it before a use):
 * paused, else ended at its exclusive end time.
 */
export async function ledgerItems(ctx: QueryCtx, owned: { grants: readonly OwnedGrant[]; vouchers: readonly OwnedVoucher[] }, read: BudgetedReads, now: number) {
	const name = nameReader(ctx, read);
	const state = (raw: 'active' | 'paused' | 'expired' | 'disabled', balance: number): LedgerState => raw === 'active' || raw === 'paused' ? (balance > 0 ? raw : 'used') : raw;
	const timing = (expiresAt: number | null, itemState: LedgerState, balance: number) => ({
		validThrough: expiresAt === null ? null : lastUsableAt(expiresAt),
		expiringSoon: itemState === 'active' && balance > 0 && expiresAt !== null && expiresAt - now <= EXPIRING_DAYS * DAY,
	});
	const items = [];
	for (const { grant, owner } of owned.grants) {
		read.next();
		const lastUse = await read.get(ctx.db.query('sessionUses').withIndex('by_grantId_and_kind_and_createdAt', q => q.eq('grantId', grant._id).eq('kind', 'use')).order('desc').first());
		const balance = grant.paidUnits + grant.goodwillUnits;
		const itemState = state(grant.pause ? 'paused' : now >= grant.expiresAt ? 'expired' : 'active', balance);
		items.push({
			kind: 'package' as const, id: grant._id as string, label: await name(grant.packageVersionId) ?? 'Package', branch: await name(grant.branchId),
			balance, total: grant.total, state: itemState, expiresAt: grant.expiresAt, ...timing(grant.expiresAt, itemState, balance),
			lastUsedAt: lastUse?.createdAt ?? null, from: owner.merged ? owner.name : null,
		});
	}
	for (const { voucher, owner } of owned.vouchers) {
		read.next();
		const lastSpend = await read.get(ctx.db.query('voucherEntries').withIndex('by_voucherId_and_kind', q => q.eq('voucherId', voucher._id).eq('kind', 'spend')).order('desc').first());
		const balance = voucher.paidBalance + voucher.goodwillBalance;
		const itemState = state(voucherStatus(voucher, now), balance);
		items.push({
			kind: 'voucher' as const, id: voucher._id as string, label: await voucherLabel(ctx, voucher), branch: await name(voucher.branchId),
			balance, total: voucher.faceValue, state: itemState, expiresAt: voucher.effectiveExpiresAt, ...timing(voucher.effectiveExpiresAt, itemState, balance),
			lastUsedAt: lastSpend?.createdAt ?? null, from: owner.merged ? owner.name : null,
		});
	}
	// Usable first, soonest end first (no end last); then the rest, latest end first.
	const end = (item: { expiresAt: number | null }) => item.expiresAt ?? Number.MAX_SAFE_INTEGER;
	items.sort((a, b) => Number(usable(b.state)) - Number(usable(a.state)) || (usable(a.state) ? end(a) - end(b) : end(b) - end(a)));
	return items;
}

export type LedgerItem = Awaited<ReturnType<typeof ledgerItems>>[number];

/** The Money card's Balances line: what usable vouchers and packages hold, and how many end within 30 days. */
export function ledgerSummary(items: readonly LedgerItem[]) {
	const open = items.filter(item => usable(item.state));
	return {
		voucherBalance: open.filter(item => item.kind === 'voucher').reduce((sum, item) => sum + item.balance, 0),
		sessions: open.filter(item => item.kind === 'package').reduce((sum, item) => sum + item.balance, 0),
		instruments: open.length,
		expiringSoon: items.filter(item => item.expiringSoon).length,
	};
}
