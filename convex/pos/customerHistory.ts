import { ConvexError, v } from 'convex/values';
import { staffQuery } from '../auth/model';
import { isCalendarDate } from '../shared/dates';
import { resortMidnight } from '../shared/time';
import { ReadBudgetExceeded } from '../lib/readBudget';
import { roundMoney } from '../shared/orderMath';
import { canSeeCustomerTags, requireCustomerSection, staffCustomerLens } from './private/customerAccess';
import { ledgerList, ledgerRows, ledgerSummary, ownedBenefits, ownedList, type LedgerRow, type Owner } from './private/customerLedger';
import type { Doc } from '../_generated/dataModel';
import { budgetedReads, mergedProfiles } from './private/customerReads';
import { isTimelineEvent, parseCursor, readTimeline } from './private/customerTimeline';
import { paymentRow, readRowPayments, transactionKind, transactionMoney, transactionRow, transactionRowOf, trimTransaction } from './private/customerTransactions';
import { creditUsable } from './private/customerCredit';
import { countsTowardUnpaid, readUnpaid, type BillState } from './private/openBills';

/**
 * A profile's history and balances (Customers Phase 3b): the timeline, the packages & vouchers
 * ledger, and what open bills still owe. Company-wide staff with the customers capability, as the
 * rest of the Customers pages; nothing here is finance-only (no score, margin or VIP).
 */

/**
 * One page of the timeline, newest first. `cursor`: the `next` of the page before (null for the latest).
 * `only: 'activity'` (Customers redesign PR 4): profile changes, stay link changes and chats only;
 * the money rows are customerTransactions'.
 */
export const customerTimeline = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers'), cursor: v.union(v.string(), v.null()), only: v.optional(v.literal('activity')) },
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'directory');
		const view = { ...(args.only ? { only: args.only } : {}), tags: canSeeCustomerTags(ctx.staff) };
		const cursor = parseCursor(args.cursor, view);
		const customer = await ctx.db.get(args.customerId);
		if (!customer) return { events: [], next: null, partial: false };
		const { events, next, partial } = await readTimeline(ctx, customer, cursor, view);
		return { events: events.filter(isTimelineEvent), next, partial };
	}
});

/**
 * One page of the customer's transactions, newest first (upcoming stays and visits on top): stays,
 * open bills, receipts, visits, and package, voucher and credit changes, each with its amount, what was
 * paid and where it stands (private/customerTransactions has the money rule). `kind` narrows it to one
 * filter; `cursor` is the `next` of the page before, for the same `kind`. `today`: the caller's resort
 * date, which open bills are priced for. Amounts and Paid need the lens's `money`; without it they are
 * left out of each row (open bills keep `due` for viewers with the lens's `due`). Stay rows need `stays`.
 */
export const customerTransactions = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers'), cursor: v.union(v.string(), v.null()), kind: v.union(transactionKind, v.null()), today: v.string() },
	returns: v.object({ rows: v.array(transactionRow), next: v.union(v.string(), v.null()), partial: v.boolean() }),
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'directory');
		startOfDay(args.today);
		const view = { only: 'transactions' as const, kind: args.kind };
		const cursor = parseCursor(args.cursor, view);
		const customer = await ctx.db.get(args.customerId);
		if (!customer) return { rows: [], next: null, partial: false };
		const money = transactionMoney(ctx, customer._id, ctx.staff, args.today);
		const page = await readTimeline(ctx, customer, cursor, { ...view, money: money.reader });
		const lens = staffCustomerLens(ctx.staff);
		const rows = page.events.flatMap(event => {
			const row = transactionRowOf(event, page.money.get(event.key), key => ctx.db.normalizeId('appointments', key));
			// Stays follow the lens's stays; Unpaid lists the bills Unpaid adds up (blocked and other-currency ones show under All and Bills).
			if (!row || (row.kind === 'stay' && !lens.stays) || (args.kind === 'unpaid' && row.kind === 'bill' && !row.inUnpaid)) return [];
			return [trimTransaction(row, lens)];
		});
		return { rows, next: page.next, partial: page.partial || money.incomplete() };
	}
});

/**
 * The payments and refunds under one Transactions row, loaded when staff open it. Needs the lens's
 * `money`. The row must be this customer's or a merged-in profile's; otherwise it is refused before
 * any of its money is read. Voucher tenders name the method only.
 */
export const customerTransactionPayments = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers'), kind: v.union(v.literal('stay'), v.literal('visit'), v.literal('receipt'), v.literal('bill')), id: v.string() },
	returns: v.object({ payments: v.array(paymentRow), more: v.boolean() }),
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'money');
		const customer = await ctx.db.get(args.customerId);
		if (!customer) throw new ConvexError('Customer not found');
		return await readRowPayments(ctx, customer, args.kind, args.id);
	}
});

/** Start of the caller's resort day: instruments end at resort midnights, so this is exact and moves on at midnight with the caller's date. */
function startOfDay(today: string) {
	if (!isCalendarDate(today)) throw new ConvexError('Invalid date');
	return resortMidnight(today);
}

/**
 * Packages & vouchers the customer owns, with each one's balance, end date and last use, plus the
 * Money card's Balances line. Includes what profiles merged into it own (merge leaves them there).
 * `today`: the caller's resort date, which ends and the 30-day mark are worked out for (as 3a's views).
 * `balanceIncomplete`: a cap or the read budget hid instruments that could still be spent.
 */
export const customerBalances = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers'), today: v.string() },
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'directory');
		const now = startOfDay(args.today);
		const customer = await ctx.db.get(args.customerId);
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
			if (owned.liveCut) balanceIncomplete = true;
			if (owned.liveCut || owned.historyCut) partial = true;
			if (await ledgerRows(ctx, owned, read, now, rows)) partial = true;
		}
		// `creditUsable`: Checkout takes credit now (the credit switch is on), so the profile can say it is available.
		return { items: ledgerList(rows), summary: { ...ledgerSummary(rows), incomplete: balanceIncomplete, creditUsable: await creditUsable(ctx, ctx.staff) }, partial };
	}
});

/**
 * What the customer's open bills still owe, each priced as Checkout shows it (openBillDue): the
 * latest 20 open bills. Only bills Checkout would let staff take payment on as they stand are added
 * up; one with a payment to check, rows to review, not checked, or in another currency is listed with
 * why, and counted in the flags.
 * Reads: one range of at most 21 bills and the commerce settings, then per bill its rows (at most
 * 100), its payment (one get or one range of at most 16 panels) and its source rows' joins, within
 * the read budget (a bill past it is `unchecked`).
 */
export const customerUnpaid = staffQuery({
	capability: 'customers',
	// `today`: the caller's resort date, which a coupon's dates are checked for, so a coupon ending tonight is flagged at midnight.
	args: { customerId: v.id('customers'), today: v.string() },
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'directory');
		startOfDay(args.today);
		const { bills: read, more } = await readUnpaid(ctx, args.customerId, ctx.staff, args.today);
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
});
