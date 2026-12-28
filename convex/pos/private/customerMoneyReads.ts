import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { ReadBudgetExceeded } from '../../lib/readBudget';
import type { CustomerLens } from '../../shared/customerLens';
import { isCalendarDate } from '../../shared/dates';
import { roundMoney } from '../../shared/orderMath';
import { resortMidnight } from '../../shared/time';
import { canAccessCheckoutOrderBranch } from './checkoutAccess';
import { coversBranch } from './creditSpend';
import { hasOwnList } from './customerAccess';
import { creditUsable } from './customerCredit';
import { keepBranches, ledgerList, ledgerRows, ledgerSummary, ownedBenefits, ownedList, type LedgerRow, type Owner } from './customerLedger';
import { budgetedReads, mergedProfiles } from './customerReads';
import { parseCursor, readTimeline, type TimelineView } from './customerTimeline';
import { transactionMoney, transactionRowOf, trimTransaction, type TransactionRow } from './customerTransactions';
import { countsTowardUnpaid, readUnpaid, type BillState } from './openBills';

/**
 * The three reads behind a customer's money: the Transactions feed, the Balances ledger and what is still
 * to pay. The profile (pos/customerHistory) and the visit page's Money tab (pos/customerMoney) both
 * answer from here, so they never show different figures. Who may ask is each endpoint's to check.
 */

/** Which branches' sales and balances a person with their own list sees here; undefined = all, as before lists. */
export const branchScope = (staff: StaffActor) => hasOwnList(staff)
	? { order: (order: Doc<'orders'>) => canAccessCheckoutOrderBranch(staff, order), branch: (id: Id<'branches'>) => coversBranch(staff, id) } : undefined;

/** A receipt or bill of a branch outside the person's list is not there for them. */
export async function requireRowBranch(ctx: QueryCtx, staff: StaffActor, kind: 'stay' | 'visit' | 'receipt' | 'bill', rowId: string) {
	if (!hasOwnList(staff) || (kind !== 'receipt' && kind !== 'bill')) return;
	const id = ctx.db.normalizeId('orders', rowId);
	const order = id ? await ctx.db.get(id) : null;
	if (order && !canAccessCheckoutOrderBranch(staff, order)) throw new ConvexError('Order not found');
}

/** Start of the caller's resort day: instruments end at resort midnights, so this is exact and moves on at midnight with the caller's date. */
export function startOfDay(today: string) {
	if (!isCalendarDate(today)) throw new ConvexError('Invalid date');
	return resortMidnight(today);
}

export async function readTransactions(
	ctx: QueryCtx, customer: Doc<'customers'> | null, actor: StaffActor, lens: CustomerLens,
	args: { cursor: string | null; kind: NonNullable<TimelineView['kind']> | null; today: string },
) {
	const view = { only: 'transactions' as const, kind: args.kind };
	const cursor = parseCursor(args.cursor, view);
	if (!customer) return { rows: [] as TransactionRow[], next: null, partial: false };
	const money = transactionMoney(ctx, customer._id, actor, args.today);
	const page = await readTimeline(ctx, customer, cursor, { ...view, money: money.reader, scope: branchScope(actor) });
	const rows = page.events.flatMap(event => {
		const row = transactionRowOf(event, page.money.get(event.key), key => ctx.db.normalizeId('appointments', key));
		// Stays follow the lens's stays; Unpaid lists the bills Unpaid adds up (blocked and other-currency ones show under All and Bills).
		if (!row || (row.kind === 'stay' && !lens.stays) || (args.kind === 'unpaid' && row.kind === 'bill' && !row.inUnpaid)) return [];
		return [trimTransaction(row, lens)];
	});
	return { rows, next: page.next, partial: page.partial || money.incomplete() };
}

export async function readUnpaidSummary(ctx: QueryCtx, customerId: Id<'customers'>, actor: StaffActor, today: string) {
	const { bills: read, more } = await readUnpaid(ctx, customerId, actor, today, branchScope(actor)?.order);
	const bills = read.map(({ _id, title, due, currency, state, updatedAt }) => ({ _id, title, due, currency, state, updatedAt }));
	const priced = (bill: (typeof bills)[number]) => bill.state === 'due' || bill.state === 'paying';
	const counted = bills.filter(countsTowardUnpaid);
	const count = (state: BillState) => bills.filter(bill => bill.state === state).length;
	return {
		total: roundMoney(counted.reduce((sum, bill) => sum + bill.due, 0)),
		counted: counted.length,
		bills,
		moreBills: more,
		otherCurrency: bills.some(bill => bill.currency !== 'THB' && priced(bill)),
		checkPayment: count('checkPayment'),
		awaitingApproval: count('awaitingApproval'),
		couponReview: count('couponReview'),
		reviewRows: count('reviewRows'),
		unchecked: count('unchecked'),
	};
}

export async function readBalances(ctx: QueryCtx, customer: Doc<'customers'> | null, actor: StaffActor, now: number) {
	let partial = false;
	let balanceIncomplete = false;
	// Filled as rows are built, so a read the budget cuts off still shows what it read.
	const rows: LedgerRow[] = [];
	if (customer) {
		// A merge chain cut short may hide a profile's instruments, spendable ones too.
		const read = budgetedReads(ctx, () => { partial = balanceIncomplete = true; });
		// Filled as found, so instruments read before the budget stops (part way through a merge chain) still get rows.
		const aliases: Doc<'customers'>[] = [];
		const owned = ownedList();
		try {
			await mergedProfiles(ctx, customer._id, read, aliases);
		} catch (error) {
			if (!(error instanceof ReadBudgetExceeded)) throw error;
			partial = balanceIncomplete = true;
		}
		try {
			const owners: Owner[] = [{ _id: customer._id, name: customer.name, merged: false }, ...aliases.map(alias => ({ _id: alias._id, name: alias.name, merged: true }))];
			await ownedBenefits(ctx, owners, read, now, owned);
		} catch (error) {
			if (!(error instanceof ReadBudgetExceeded)) throw error;
			partial = balanceIncomplete = true;
		}
		const scope = branchScope(actor);
		if (scope) keepBranches(owned, scope.branch);
		if (owned.liveCut) balanceIncomplete = true;
		if (owned.liveCut || owned.historyCut) partial = true;
		if (await ledgerRows(ctx, owned, read, now, rows)) partial = true;
	}
	// `creditUsable`: Checkout takes credit now (the credit switch is on), so the profile can say it is available.
	return { items: ledgerList(rows, actor.role !== 'cashier'), summary: { ...ledgerSummary(rows), incomplete: balanceIncomplete, creditUsable: await creditUsable(ctx, actor) }, partial };
}
