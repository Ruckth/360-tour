import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { lastUsableAt } from '../../shared/commerce';
import { grantUsable, voucherSpendable } from './benefitUse';
import type { BudgetedReads } from './customerReads';
import { voucherCodeMask } from './orderLifecycle';

/** Live and ended vouchers, and live and ended packages, read per profile; more marks the ledger partial. */
export const BENEFITS = 50;
/** Usable instruments ending within this many days are marked as expiring. */
export const EXPIRING_DAYS = 30;
const DAY = 86_400_000;
/** Vouchers that no longer spend whatever their end: read after the live ones, latest end first. */
const CLOSED_STATUSES = ['disabled', 'expired', 'revoked'] as const;

/** A profile whose instruments count for the customer: the customer itself, or one merged into it. */
export type Owner = { _id: Id<'customers'>; name: string; merged: boolean };
export type OwnedGrant = { grant: Doc<'sessionGrants'>; owner: Owner };
export type OwnedVoucher = { voucher: Doc<'vouchers'>; owner: Owner };

/**
 * The vouchers (`vouchers.customerId`) and package grants (`sessionGrants.ownerId`) each profile owns.
 * Merge leaves them on the merged profile, so callers pass the whole merge chain. Per profile, the
 * live ones first (not ended at `now`: soonest end first, vouchers with no end too), at most 50 of
 * each, then at most 50 of each that ended or were closed, latest end first. `liveCut` says a cap
 * hid live ones, so a balance summed from them is incomplete; `historyCut` that it hid ended ones.
 */
export async function ownedBenefits(ctx: QueryCtx, owners: readonly Owner[], read: BudgetedReads, now: number) {
	const grants: OwnedGrant[] = [];
	const vouchers: OwnedVoucher[] = [];
	let liveCut = false, historyCut = false;
	/** At most 50 rows of the live or ended set; more marks that set cut. */
	const first = <T>(found: T[], live: boolean) => {
		if (found.length > BENEFITS) {
			if (live) liveCut = true;
			else historyCut = true;
		}
		return found.slice(0, BENEFITS);
	};
	/** One range of at most 51 rows. */
	const rows = async <T>(query: Promise<T[]>, live: boolean) => first(await read.rows(query, BENEFITS + 1), live);
	for (const owner of owners) {
		read.next();
		const liveOrEnded = (live: boolean) => ctx.db.query('sessionGrants').withIndex('by_ownerId_and_expiresAt', q => live ? q.eq('ownerId', owner._id).gt('expiresAt', now) : q.eq('ownerId', owner._id).lte('expiresAt', now));
		for (const grant of [...await rows(liveOrEnded(true).take(BENEFITS + 1), true), ...await rows(liveOrEnded(false).order('desc').take(BENEFITS + 1), false)]) grants.push({ grant, owner });

		const byStatus = (status: Doc<'vouchers'>['status']) => ctx.db.query('vouchers').withIndex('by_customerId_and_status_and_effectiveExpiresAt', q => q.eq('customerId', owner._id).eq('status', status));
		const ending = await rows(ctx.db.query('vouchers').withIndex('by_customerId_and_status_and_effectiveExpiresAt', q => q.eq('customerId', owner._id).eq('status', 'active').gt('effectiveExpiresAt', now)).take(BENEFITS + 1), true);
		const noEnd = await rows(ctx.db.query('vouchers').withIndex('by_customerId_and_status_and_effectiveExpiresAt', q => q.eq('customerId', owner._id).eq('status', 'active').eq('effectiveExpiresAt', null)).take(BENEFITS + 1), true);
		const ended = await rows(ctx.db.query('vouchers').withIndex('by_customerId_and_status_and_effectiveExpiresAt', q => q.eq('customerId', owner._id).eq('status', 'active').gte('effectiveExpiresAt', 0).lte('effectiveExpiresAt', now)).order('desc').take(BENEFITS + 1), false);
		const closed: Doc<'vouchers'>[] = [];
		for (const status of CLOSED_STATUSES) closed.push(...await rows(byStatus(status).order('desc').take(BENEFITS + 1), false));
		const end = (voucher: Doc<'vouchers'>) => voucher.effectiveExpiresAt ?? 0;
		for (const voucher of [...first([...ending, ...noEnd], true), ...first([...ended, ...closed].sort((a, b) => end(b) - end(a)), false)]) vouchers.push({ voucher, owner });
	}
	return { grants, vouchers, liveCut, historyCut };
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

/** `held`: a return in progress holds it. Only `active` can be spent now (Checkout's rule, benefitUse). */
export type LedgerState = 'active' | 'paused' | 'held' | 'expired' | 'used' | 'disabled';

/** A state from Checkout's spend rule first, then why it can't be spent, so the two never disagree. */
function ledgerState(spendable: boolean, balance: number, item: { ended: boolean; closed?: Doc<'vouchers'>['status']; pendingReturnId?: unknown; pause?: unknown }): LedgerState {
	if (spendable) return balance > 0 ? 'active' : 'used';
	if (item.closed && item.closed !== 'active') return item.closed === 'expired' ? 'expired' : 'disabled';
	if (item.ended) return 'expired';
	if (item.pendingReturnId) return 'held';
	return item.pause ? 'paused' : 'used';
}

/** Usable now first, then paused or held, both soonest end first (no end last); then the rest, latest end first. */
const RANK: Record<LedgerState, number> = { active: 0, paused: 1, held: 1, used: 2, expired: 2, disabled: 2 };

/**
 * Each instrument with what is left (the stored balance Checkout spends from: paid plus goodwill
 * units or money), when it ends, whether it ends within 30 days, and when it was last used. Whether
 * it can be spent is Checkout's own rule (benefitUse); a paused or held balance stays on its row.
 */
export async function ledgerItems(ctx: QueryCtx, owned: { grants: readonly OwnedGrant[]; vouchers: readonly OwnedVoucher[] }, read: BudgetedReads, now: number) {
	const name = nameReader(ctx, read);
	const timing = (expiresAt: number | null, itemState: LedgerState) => ({
		validThrough: expiresAt === null ? null : lastUsableAt(expiresAt),
		expiringSoon: itemState === 'active' && expiresAt !== null && expiresAt - now <= EXPIRING_DAYS * DAY,
	});
	const items = [];
	for (const { grant, owner } of owned.grants) {
		read.next();
		const lastUse = await read.get(ctx.db.query('sessionUses').withIndex('by_grantId_and_kind_and_createdAt', q => q.eq('grantId', grant._id).eq('kind', 'use')).order('desc').first());
		const balance = grant.paidUnits + grant.goodwillUnits;
		const itemState = ledgerState(grantUsable(grant, now), balance, { ended: now >= grant.expiresAt, pendingReturnId: grant.pendingReturnId, pause: grant.pause });
		items.push({
			kind: 'package' as const, id: grant._id as string, label: await name(grant.packageVersionId) ?? 'Package', branch: await name(grant.branchId),
			balance, total: grant.total, state: itemState, expiresAt: grant.expiresAt as number | null, ...timing(grant.expiresAt, itemState),
			lastUsedAt: lastUse?.createdAt ?? null, from: owner.merged ? owner.name : null,
		});
	}
	for (const { voucher, owner } of owned.vouchers) {
		read.next();
		const lastSpend = await read.get(ctx.db.query('voucherEntries').withIndex('by_voucherId_and_kind', q => q.eq('voucherId', voucher._id).eq('kind', 'spend')).order('desc').first());
		const balance = voucher.paidBalance + voucher.goodwillBalance;
		const ended = voucher.effectiveExpiresAt !== null && now >= voucher.effectiveExpiresAt;
		const itemState = ledgerState(voucherSpendable(voucher, now), balance, { ended, closed: voucher.status, pendingReturnId: voucher.pendingReturnId, pause: voucher.pause });
		items.push({
			kind: 'voucher' as const, id: voucher._id as string, label: await voucherLabel(ctx, voucher), branch: await name(voucher.branchId),
			balance, total: voucher.faceValue, state: itemState, expiresAt: voucher.effectiveExpiresAt, ...timing(voucher.effectiveExpiresAt, itemState),
			lastUsedAt: lastSpend?.createdAt ?? null, from: owner.merged ? owner.name : null,
		});
	}
	const end = (item: { expiresAt: number | null }) => item.expiresAt ?? Number.MAX_SAFE_INTEGER;
	items.sort((a, b) => RANK[a.state] - RANK[b.state] || (RANK[a.state] < 2 ? end(a) - end(b) : end(b) - end(a)));
	return items;
}

export type LedgerItem = Awaited<ReturnType<typeof ledgerItems>>[number];

/** The Money card's Balances line: what can be spent now (vouchers and package sessions), and how many end within 30 days. */
export function ledgerSummary(items: readonly LedgerItem[]) {
	const open = items.filter(item => item.state === 'active');
	return {
		voucherBalance: open.filter(item => item.kind === 'voucher').reduce((sum, item) => sum + item.balance, 0),
		sessions: open.filter(item => item.kind === 'package').reduce((sum, item) => sum + item.balance, 0),
		instruments: open.length,
		expiringSoon: items.filter(item => item.expiringSoon).length,
	};
}
