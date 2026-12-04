import { validate } from 'convex-helpers/validators';
import { ConvexError, v } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { commerceTermsOf, readCommerceSettings, type CommerceSettings, type AdjustmentWriter } from '../../commerce/model';
import { readBudget, reserveWrites } from '../../lib/readBudget';
import { isCredit } from '../../shared/commerce';
import { assertMoney } from '../../shared/money';

/**
 * Prepaid guest credit (Customers Phase 4c): a `vouchers` row with source `{ kind: 'credit' }`, one per
 * customer and selling branch. `paidBalance` is credit bought at Checkout (4c-b), `goodwillBalance`
 * credit added by a manager's adjustment; Checkout spends goodwill first, as for vouchers. It has no
 * code and no end, and it is never spent by id (paymentAttempt `checkFundingVouchers` refuses it).
 */

/** Credit accounts read for one customer and branch; a merge can leave more than one. */
export const CREDIT_ACCOUNTS = 4;
/** Credit accounts read for one customer across branches (the adjustment dialog). */
export const CREDIT_ACCOUNTS_ALL = 50;
/** Credit accounts a merge batch moves. */
export const CREDIT_MERGE_BATCH = 20;

type ReadCtx = QueryCtx | MutationCtx;

async function metered<T extends object>(ctx: ReadCtx, rows: Promise<T[]>) {
	const budget = readBudget(ctx);
	budget.range();
	budget.assert();
	const read = await rows;
	for (const row of read) budget.document(row);
	budget.assert();
	return read;
}

/**
 * The customer's credit at a branch, read on its own (one range of at most five accounts, oldest first).
 * `primary`: the oldest account, the one adjustments add to and remove from (a merge folds into it);
 * any other is an emptied one kept for refund history. `balance`: what every account there holds;
 * `removable`: the adjusted credit on the primary account, all an adjustment may remove; `partial`:
 * more than four accounts, so the balance may be low.
 */
export async function creditAt(ctx: ReadCtx, customerId: Id<'customers'>, branchId: Id<'branches'>) {
	const accounts = await metered(ctx, ctx.db.query('vouchers').withIndex('by_customerId_and_sourceKind_and_branchId', q =>
		q.eq('customerId', customerId).eq('source.kind', 'credit').eq('branchId', branchId)).take(CREDIT_ACCOUNTS + 1));
	const read = accounts.slice(0, CREDIT_ACCOUNTS);
	const primary = read[0] ?? null;
	return {
		primary, accounts: read, partial: accounts.length > CREDIT_ACCOUNTS,
		balance: read.reduce((sum, account) => sum + account.paidBalance + account.goodwillBalance, 0),
		removable: primary?.goodwillBalance ?? 0,
	};
}

/** Whether the `credit` sale switch lets this staff member use credit now (absent reads Off). */
export function creditAllowed(settings: Pick<CommerceSettings, 'saleSwitches'>, actor: Pick<StaffActor, 'role'>) {
	const flag = settings.saleSwitches.credit ?? 'off';
	return flag === 'everyone' || (flag === 'managers' && actor.role !== 'cashier');
}

/**
 * Whether Checkout takes credit now (Customers Phase 4c-b): the `credit` sale switch is on (for
 * everyone or managers) and tills are on the new payments. Until then the profile says credit is
 * recorded but can't be used at Checkout yet.
 */
export async function creditUsable(ctx: ReadCtx, actor: Pick<StaffActor, 'role'>) {
	const settings = await readCommerceSettings(ctx);
	return settings.paymentsMode === 'attempts' && !(settings.cutover && !settings.cutover.activatedAt) && creditAllowed(settings, actor);
}

/** How far a merge chain is followed to its kept customer. */
const MERGE_HOPS = 10;

/**
 * The account that holds a credit account's balance now: after merges, the kept customer's primary
 * account at that branch (a merge folds into it); otherwise the account itself. A top-up's refund or
 * void takes from here, so merging never makes unused credit unrefundable.
 */
export async function creditHolder(ctx: ReadCtx, accountId: Id<'vouchers'>) {
	const [account] = await metered(ctx, ctx.db.get(accountId).then(row => row ? [row] : []));
	if (!account || !isCredit(account) || !account.customerId) return account ?? null;
	let customerId = account.customerId;
	for (let hop = 0; hop < MERGE_HOPS; hop++) {
		const [customer] = await metered(ctx, ctx.db.get(customerId).then(row => row ? [row] : []));
		if (!customer?.mergedInto) break;
		customerId = customer.mergedInto;
	}
	return (await creditAt(ctx, customerId, account.branchId)).primary ?? account;
}

/**
 * One funded credit account per customer and branch (Customers Phase 4c): credit restored to any
 * other account (a return or void to an account a merge emptied, or a profile merged since) moves
 * at once to the account that holds the customer's credit there (`creditHolder`, found from the
 * account itself however many merges ago), with paired transfers as a merge writes. A holder held by
 * a return still takes it (spendable once the return finishes; cancelling it restores the held credit
 * by difference, keeping what moved in). An account held by a return itself stays as it is: the
 * return names it, and calls this again when it releases it. No scan: nothing is ever left behind
 * on an account that a later fold would have to find.
 */
export async function foldIntoHolder(ctx: MutationCtx, accountId: Id<'vouchers'>, sourceKey: string, actor: string, now: number) {
	const account = await ctx.db.get(accountId);
	if (!account || !isCredit(account) || account.pendingReturnId || account.paidBalance + account.goodwillBalance === 0) return;
	const holder = await creditHolder(ctx, accountId);
	if (!holder || holder._id === account._id || !isCredit(holder)) return;
	await transferCredit(ctx, account, holder, sourceKey, actor, now);
}

/** Moves all of `from`'s credit to `into` (a transfer out and a transfer in); returns `into` as written. */
async function transferCredit(ctx: MutationCtx, from: Doc<'vouchers'>, into: Doc<'vouchers'>, sourceKey: string, actor: string, now: number) {
	const moved = { paid: from.paidBalance, goodwill: from.goodwillBalance };
	const before = { paid: into.paidBalance, goodwill: into.goodwillBalance };
	const after = { paid: before.paid + moved.paid, goodwill: before.goodwill + moved.goodwill };
	reserveWrites(ctx, 4);
	await ctx.db.patch(from._id, { paidBalance: 0, goodwillBalance: 0, revision: from.revision + 1 });
	await ctx.db.insert('voucherEntries', {
		voucherId: from._id, kind: 'transfer', sourceKey: `${sourceKey}:out`, before: moved, after: { paid: 0, goodwill: 0 },
		guestFact: { key: 'transferredOut' }, actor, createdAt: now,
	});
	const written = { paidBalance: after.paid, goodwillBalance: after.goodwill, faceValue: into.faceValue + moved.paid, revision: into.revision + 1 };
	await ctx.db.patch(into._id, written);
	await ctx.db.insert('voucherEntries', {
		voucherId: into._id, kind: 'transfer', sourceKey: `${sourceKey}:in`, before, after,
		guestFact: { key: 'transferredIn' }, actor, createdAt: now,
	});
	return { ...into, ...written };
}

/** The customer's credit accounts at every branch (at most 51: more marks the list cut). */
export function creditAccounts(ctx: ReadCtx, customerId: Id<'customers'>) {
	return metered(ctx, ctx.db.query('vouchers').withIndex('by_customerId_and_sourceKind_and_branchId', q =>
		q.eq('customerId', customerId).eq('source.kind', 'credit')).take(CREDIT_ACCOUNTS_ALL + 1));
}

/** A new, empty credit account for the customer at the branch, under the current commerce terms. */
export async function openCreditAccount(ctx: MutationCtx, customerId: Id<'customers'>, branchId: Id<'branches'>) {
	const settings = await readCommerceSettings(ctx);
	reserveWrites(ctx, 1);
	const id = await ctx.db.insert('vouchers', {
		faceValue: 0, paidBalance: 0, goodwillBalance: 0, issuedExpiresAt: null, effectiveExpiresAt: null,
		status: 'active', branchId, customerId, source: { kind: 'credit' }, revision: 0,
		settingsRevision: settings.revision, terms: commerceTermsOf(settings),
	});
	return (await ctx.db.get(id))!;
}

function refuse(code: string, message: string): never {
	throw new ConvexError({ code, message });
}

const amountInput = v.object({ amount: v.number() });

/**
 * The adjustment writer for a credit account (commerce `adjust`): add or remove adjusted credit with a
 * reason. Only adjusted (goodwill) credit can be removed; bought credit leaves through a Checkout refund.
 * Every other edit (voucher-only: transfer, reissue, extend, rename, disable) is refused.
 */
export const creditWriter: AdjustmentWriter = {
	assertScope: async (ctx, actor, { target, kind }) => {
		if (!actor.companyScope || !actor.capabilities.approve) refuse('ADJUSTMENT_FORBIDDEN', 'Adjusting credit needs a manager with company-wide access.');
		if (target.targetType !== 'voucher' || (kind !== 'addGoodwill' && kind !== 'removeGoodwill')) {
			refuse('ADJUSTMENT_UNSUPPORTED', 'This edit is unavailable for credit.');
		}
		const [account] = await metered(ctx, ctx.db.get(target.targetId).then(row => row ? [row] : []));
		if (!account || !isCredit(account)) refuse('ADJUSTMENT_UNSUPPORTED', 'This edit is unavailable for the selected target.');
	},
	prepare: async (ctx, actor, { target, kind, input }) => {
		if (target.targetType !== 'voucher' || !validate(amountInput, input)) refuse('INVALID_ADJUSTMENT_INPUT', 'Enter an amount.');
		const [account] = await metered(ctx, ctx.db.get(target.targetId).then(row => row ? [row] : []));
		if (!account || !isCredit(account)) refuse('ADJUSTMENT_UNSUPPORTED', 'This edit is unavailable for the selected target.');
		assertMoney(input.amount, 'Amount');
		const sign = kind === 'addGoodwill' ? 1 : -1;
		if (sign < 0 && input.amount > account.goodwillBalance) {
			refuse('CREDIT_REMOVE_TOO_MUCH', 'Only credit added by an adjustment can be removed.');
		}
		const before = { paid: account.paidBalance, goodwill: account.goodwillBalance };
		const after = { paid: before.paid, goodwill: before.goodwill + sign * input.amount };
		assertMoney(after.goodwill, 'Credit balance', { allowZero: true });
		return {
			before: { goodwill: before.goodwill }, after: { goodwill: after.goodwill },
			goodwillFaceValueDelta: sign * input.amount,
			apply: async ({ revisionAfter, recordedAt, sourceKey, reasonCode, reasonText }) => {
				reserveWrites(ctx, 2);
				await ctx.db.patch(account._id, { goodwillBalance: after.goodwill, revision: revisionAfter });
				const id = await ctx.db.insert('voucherEntries', {
					voucherId: account._id, kind: 'edit', sourceKey, before, after, actor: actor.email, createdAt: recordedAt,
					guestFact: { key: sign > 0 ? 'goodwillAdded' : 'goodwillRemoved' }, reasonCode, reasonText,
				});
				return [{ kind: 'voucherEntry' as const, id }];
			},
		};
	},
};

/**
 * One merge batch's credit: each account on the merged profile moves to the kept customer. When the
 * kept customer already has an account at that branch, both balances end on the older of the two
 * (a transfer out of one, a transfer in to the other), so the primary account (the oldest, see
 * `creditAt`) holds the credit; the emptied account stays only for refund history. The primary takes
 * the credit even while a return holds it (see `foldIntoHolder`); a newer account held by a return
 * moves without folding and folds when the return releases it. The source index shrinks as accounts
 * move, so it is the work queue.
 */
export async function moveCredit(ctx: MutationCtx, job: Pick<Doc<'customerMergeJobs'>, '_id' | 'sourceId' | 'destinationId' | 'actor'>, limit = CREDIT_MERGE_BATCH) {
	const accounts = await ctx.db.query('vouchers').withIndex('by_customerId_and_sourceKind_and_branchId', q =>
		q.eq('customerId', job.sourceId).eq('source.kind', 'credit')).take(limit + 1);
	const now = Date.now();
	const balanceOf = (account: Doc<'vouchers'>) => ({ paid: account.paidBalance, goodwill: account.goodwillBalance });
	for (const account of accounts.slice(0, limit)) {
		const [kept] = await ctx.db.query('vouchers').withIndex('by_customerId_and_sourceKind_and_branchId', q =>
			q.eq('customerId', job.destinationId).eq('source.kind', 'credit').eq('branchId', account.branchId)).take(1);
		const moved = { customerId: job.destinationId };
		// The older account stays primary and takes both balances, unless the newer one is held by a return.
		let movingIsPrimary = kept && account._creationTime < kept._creationTime;
		if (kept && kept._creationTime === account._creationTime) {
			// On a tie, let the same index Checkout reads choose the primary after both accounts are present.
			await ctx.db.patch(account._id, moved);
			const first = await ctx.db.query('vouchers').withIndex('by_customerId_and_sourceKind_and_branchId', q =>
				q.eq('customerId', job.destinationId).eq('source.kind', 'credit').eq('branchId', account.branchId)).first();
			movingIsPrimary = first?._id === account._id;
		}
		const [primary, emptied] = kept && movingIsPrimary ? [account, kept] : [kept, account];
		if (!primary || emptied.pendingReturnId) {
			await ctx.db.patch(account._id, { ...moved, revision: account.revision + 1 });
			await ctx.db.insert('voucherEntries', {
				voucherId: account._id, kind: 'transfer', sourceKey: `merge:${job._id}:${account._id}`, before: balanceOf(account), after: balanceOf(account),
				guestFact: { key: 'transferredOut' }, actor: job.actor, createdAt: now,
			});
			continue;
		}
		const from = balanceOf(emptied);
		const before = balanceOf(primary);
		const total = { paid: before.paid + from.paid, goodwill: before.goodwill + from.goodwill };
		await ctx.db.patch(emptied._id, { ...moved, paidBalance: 0, goodwillBalance: 0, revision: emptied.revision + 1 });
		await ctx.db.insert('voucherEntries', {
			voucherId: emptied._id, kind: 'transfer', sourceKey: `merge:${job._id}:${account._id}:out`, before: from, after: { paid: 0, goodwill: 0 },
			guestFact: { key: 'transferredOut' }, actor: job.actor, createdAt: now,
		});
		await ctx.db.patch(primary._id, {
			...moved, paidBalance: total.paid, goodwillBalance: total.goodwill, faceValue: primary.faceValue + from.paid, revision: primary.revision + 1,
		});
		await ctx.db.insert('voucherEntries', {
			voucherId: primary._id, kind: 'transfer', sourceKey: `merge:${job._id}:${account._id}:in`, before, after: total,
			guestFact: { key: 'transferredIn' }, actor: job.actor, createdAt: now,
		});
	}
	return { moved: Math.min(accounts.length, limit), done: accounts.length <= limit };
}
