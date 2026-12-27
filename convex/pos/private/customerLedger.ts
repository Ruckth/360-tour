import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { endToday, isCredit, lastUsableAt } from '../../shared/commerce';
import { grantUsable, voucherSpendable } from './benefitUse';
import { inGroups, readBudget, ReadBudgetExceeded } from '../../lib/readBudget';
import type { BudgetedReads } from './customerReads';
import { voucherCodeMask } from './orderLifecycle';
import { grantEnded } from './sessionDesk';
import { lastDayPassed } from './voucherEdits';

/** Live and ended vouchers, and live and ended packages, read per profile; more marks the ledger partial. */
export const BENEFITS = 50;
/** Usable instruments ending within this many days are marked as expiring. */
export const EXPIRING_DAYS = 30;
/** Ledger rows built per call (every profile of a long merge chain adds up to 200); more are left off and the ledger says so. */
export const LEDGER_ROWS = 8_000;
/** Rows whose name, branch and last use are read side by side. */
const ROWS_AT_ONCE = 16;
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
 * Adds to `owned` (the caller's, when given) as it reads.
 */
export async function ownedBenefits(ctx: QueryCtx, owners: readonly Owner[], read: BudgetedReads, now: number, owned: Owned = ownedList()) {
	const { grants, vouchers } = owned;
	/** At most 50 rows of the live or ended set; more marks that set cut. */
	const first = <T>(found: T[], live: boolean) => {
		if (found.length > BENEFITS) {
			if (live) owned.liveCut = true;
			else owned.historyCut = true;
		}
		return found.slice(0, BENEFITS);
	};
	/** One range of at most 51 rows. */
	const rows = async <T>(query: Promise<T[]>, live: boolean) => first(await read.rows(query, BENEFITS + 1), live);
	for (const owner of owners) {
		read.next();
		const liveOrEnded = (live: boolean) => ctx.db.query('sessionGrants').withIndex('by_ownerId_and_expiresAt', q => live ? q.eq('ownerId', owner._id).gt('expiresAt', now) : q.eq('ownerId', owner._id).lte('expiresAt', now));
		const byStatus = (status: Doc<'vouchers'>['status']) => ctx.db.query('vouchers').withIndex('by_customerId_and_status_and_effectiveExpiresAt', q => q.eq('customerId', owner._id).eq('status', status));
		const [liveGrants, endedGrants, ending, noEnd, ended, ...closed] = await Promise.all([
			rows(liveOrEnded(true).take(BENEFITS + 1), true),
			rows(liveOrEnded(false).order('desc').take(BENEFITS + 1), false),
			rows(ctx.db.query('vouchers').withIndex('by_customerId_and_status_and_effectiveExpiresAt', q => q.eq('customerId', owner._id).eq('status', 'active').gt('effectiveExpiresAt', now)).take(BENEFITS + 1), true),
			rows(ctx.db.query('vouchers').withIndex('by_customerId_and_status_and_effectiveExpiresAt', q => q.eq('customerId', owner._id).eq('status', 'active').eq('effectiveExpiresAt', null)).take(BENEFITS + 1), true),
			rows(ctx.db.query('vouchers').withIndex('by_customerId_and_status_and_effectiveExpiresAt', q => q.eq('customerId', owner._id).eq('status', 'active').gte('effectiveExpiresAt', 0).lte('effectiveExpiresAt', now)).order('desc').take(BENEFITS + 1), false),
			...CLOSED_STATUSES.map(status => rows(byStatus(status).order('desc').take(BENEFITS + 1), false)),
		]);
		for (const grant of [...liveGrants, ...endedGrants]) grants.push({ grant, owner });
		const end = (voucher: Doc<'vouchers'>) => voucher.effectiveExpiresAt ?? 0;
		// A paused one past its old last day hasn't ended: the pause stops its clock.
		const paused = ended.filter(voucher => voucher.pause);
		for (const voucher of [...first([...paused, ...ending, ...noEnd], true), ...first([...ended.filter(voucher => !voucher.pause), ...closed.flat()].sort((a, b) => end(b) - end(a)), false)]) vouchers.push({ voucher, owner });
	}
	return owned;
}

/** Drops the instruments of branches outside a viewer's own list. */
export function keepBranches(owned: Owned, includes: (id: Id<'branches'>) => boolean) {
	owned.grants = owned.grants.filter(({ grant }) => includes(grant.branchId));
	owned.vouchers = owned.vouchers.filter(({ voucher }) => includes(voucher.branchId));
}

/**
 * What `ownedBenefits` found, filled in as it reads: a caller that owns it keeps the instruments of
 * the profiles read before the budget stopped it part way through a merge chain.
 */
export type Owned = { grants: OwnedGrant[]; vouchers: OwnedVoucher[]; liveCut: boolean; historyCut: boolean };
export const ownedList = (): Owned => ({ grants: [], vouchers: [], liveCut: false, historyCut: false });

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
 * units or money), when it ends (a paused one: where Resume would put its last day now), whether it ends within 30 days, and when it was last used. Whether
 * it can be spent is Checkout's own rule (benefitUse); a paused or held balance stays on its row.
 */
export async function ledgerRows(ctx: QueryCtx, owned: { grants: readonly OwnedGrant[]; vouchers: readonly OwnedVoucher[] }, read: BudgetedReads, now: number, rows: LedgerRow[]) {
	const budget = readBudget(ctx);
	// Once the budget is spent, each instrument already read still gets its row, without the reads for its
	// name, branch and last use; `true` says some rows were shown that way, or that rows past 8,000 were left off.
	let cut = false;
	const name = nameReader(ctx, read);
	const timing = (expiresAt: number | null, itemState: LedgerState) => ({
		validThrough: expiresAt === null ? null : lastUsableAt(expiresAt),
		expiringSoon: itemState === 'active' && expiresAt !== null && expiresAt - now <= EXPIRING_DAYS * DAY,
	});
	const items = owned.grants.map(({ grant, owner }) => async (): Promise<LedgerRow> => {
		const spent = budget.exhausted;
		if (spent) cut = true;
		const lastUse = spent ? null : await read.get(ctx.db.query('sessionUses').withIndex('by_grantId_and_kind_and_createdAt', q => q.eq('grantId', grant._id).eq('kind', 'use')).order('desc').first());
		const balance = grant.paidUnits + grant.goodwillUnits, expiresAt = endToday(grant.expiresAt, grant.pause, now);
		const itemState = ledgerState(grantUsable(grant, now), balance, { ended: grantEnded(grant, now), pendingReturnId: grant.pendingReturnId, pause: grant.pause });
		const [label, branch] = spent ? [null, null] : await Promise.all([name(grant.packageVersionId), name(grant.branchId)]);
		return {
			sourceId: grant._id, voucherId: null, grantId: grant._id, kind: 'package', label: label ?? 'Package', branch,
			balance, total: grant.total, state: itemState, expiresAt, ...timing(expiresAt, itemState),
			lastUsedAt: lastUse?.createdAt ?? null, from: owner.merged ? owner.name : null,
		};
	});
	// Credit with nothing left isn't listed (a merge can leave an emptied account); its history is in the timeline.
	const listed = owned.vouchers.filter(({ voucher }) => !isCredit(voucher) || voucher.paidBalance + voucher.goodwillBalance !== 0);
	items.push(...listed.map(({ voucher, owner }) => async (): Promise<LedgerRow> => {
		const spent = budget.exhausted;
		if (spent) cut = true;
		const lastSpend = spent ? null : await read.get(ctx.db.query('voucherEntries').withIndex('by_voucherId_and_kind', q => q.eq('voucherId', voucher._id).eq('kind', 'spend')).order('desc').first());
		const balance = voucher.paidBalance + voucher.goodwillBalance;
		const expiresAt = voucher.effectiveExpiresAt === null ? null : endToday(voucher.effectiveExpiresAt, voucher.pause, now);
		const itemState = ledgerState(voucherSpendable(voucher, now), balance, { ended: lastDayPassed(voucher, now), closed: voucher.status, pendingReturnId: voucher.pendingReturnId, pause: voucher.pause });
		const credit = isCredit(voucher);
		const [branch, label] = await Promise.all([
			spent ? null : name(voucher.branchId),
			// The masked code read refuses once the budget runs out mid-row: the row keeps its name instead.
			credit ? 'Credit' : spent ? voucher.name ?? 'Gift voucher' : voucherLabel(ctx, voucher).catch(error => { if (error instanceof ReadBudgetExceeded) return voucher.name ?? 'Gift voucher'; throw error; }),
		]);
		return {
			// Prepaid credit (Phase 4c) has no code or name: its row says Credit and names its branch.
			sourceId: voucher._id, voucherId: credit || !voucher.activeCodeId ? null : voucher._id, grantId: null, kind: credit ? 'credit' : 'voucher', branch, label,
			balance, total: voucher.faceValue, state: itemState, expiresAt, ...timing(expiresAt, itemState),
			lastUsedAt: lastSpend?.createdAt ?? null, from: owner.merged ? owner.name : null,
		};
	}));
	rows.push(...await inGroups(items.slice(0, LEDGER_ROWS), ROWS_AT_ONCE));
	return cut || items.length > LEDGER_ROWS;
}

/** A ledger row as read; `ledgerList` orders them and keys them for the screen. */
export type LedgerRow = {
	sourceId: Id<'sessionGrants'> | Id<'vouchers'>;
	/** A gift voucher with a code: the one a manager can open. */
	voucherId: Id<'vouchers'> | null;
	/** A sold package: a manager can open it too. */
	grantId: Id<'sessionGrants'> | null;
	kind: 'package' | 'voucher' | 'credit'; label: string; branch: string | null; balance: number; total: number; state: LedgerState;
	expiresAt: number | null; validThrough: number | null; expiringSoon: boolean; lastUsedAt: number | null; from: string | null;
};

export function orderedLedgerRows(rows: readonly LedgerRow[]) {
	const end = (item: { expiresAt: number | null }) => item.expiresAt ?? Number.MAX_SAFE_INTEGER;
	return [...rows].sort((a, b) => RANK[a.state] - RANK[b.state] || (RANK[a.state] < 2 ? end(a) - end(b) : end(b) - end(a)));
}

/**
 * Staff ledger keys follow display order. Checkout's spendable instrument ids stay on the server; only `canOpen` (a
 * manager or the owner, for a guest who lost their slip) gets a gift voucher's or a package's own.
 */
export function ledgerList(rows: readonly LedgerRow[], canOpen: boolean) {
	return orderedLedgerRows(rows).map((row, index) => ({
		id: `${row.kind}:${index}`, kind: row.kind, label: row.label, branch: row.branch, balance: row.balance,
		total: row.total, state: row.state, expiresAt: row.expiresAt, validThrough: row.validThrough,
		expiringSoon: row.expiringSoon, lastUsedAt: row.lastUsedAt, from: row.from,
		voucherId: canOpen ? row.voucherId : null, grantId: canOpen ? row.grantId : null,
	}));
}

export type LedgerItem = ReturnType<typeof ledgerList>[number];

/** The Money card's Balances line: what can be spent now (vouchers, credit and package sessions), and how many end within 30 days. */
export function ledgerSummary(items: readonly LedgerRow[]) {
	const open = items.filter(item => item.state === 'active');
	return {
		voucherBalance: open.filter(item => item.kind === 'voucher').reduce((sum, item) => sum + item.balance, 0),
		creditBalance: open.filter(item => item.kind === 'credit').reduce((sum, item) => sum + item.balance, 0),
		sessions: open.filter(item => item.kind === 'package').reduce((sum, item) => sum + item.balance, 0),
		instruments: open.length,
		expiringSoon: items.filter(item => item.expiringSoon).length,
	};
}
