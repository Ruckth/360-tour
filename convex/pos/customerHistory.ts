import { ConvexError, v } from 'convex/values';
import { deskCustomerQuery } from '../auth/model';
import { canSeeCustomerTags, hasOwnList, staffCustomerLens } from './private/customerAccess';
import { openCustomer } from './private/customerScope';
import { branchScope, readBalances, readTransactions, readUnpaidSummary, requireRowBranch, startOfDay } from './private/customerMoneyReads';
import { readUnbilled } from './private/customerToPay';
import { roundMoney } from '../shared/orderMath';
import { isTimelineEvent, parseCursor, readTimeline } from './private/customerTimeline';
import { paymentRow, readRowPayments, transactionKind, transactionRow } from './private/customerTransactions';

/**
 * A profile's history and balances (Customers Phase 3b): the timeline, the packages & vouchers
 * ledger, and what open bills still owe. Company-wide staff with the customers capability, as the
 * rest of the Customers pages; nothing here is finance-only (no score, margin or VIP). Someone with
 * their own list reads the money here with `money`, for the customers and branches the list reaches.
 */

/**
 * One page of the timeline, newest first. `cursor`: the `next` of the page before (null for the latest).
 * `only: 'activity'` (Customers redesign PR 4): profile changes, stay link changes and chats only;
 * the money rows are customerTransactions'. With their own list a person gets the activity without
 * chats, and the money rows only with `money`.
 */
export const customerTimeline = deskCustomerQuery({
	capability: 'customers',
	permission: 'book',
	args: { customerId: v.id('customers'), cursor: v.union(v.string(), v.null()), only: v.optional(v.literal('activity')) },
	handler: async (ctx, args) => {
		await openCustomer(ctx, ctx.staff, 'directory', args.customerId);
		const own = hasOwnList(ctx.staff);
		const only = own && !staffCustomerLens(ctx.staff).money ? 'activity' as const : args.only;
		const view = { ...(only ? { only } : {}), tags: canSeeCustomerTags(ctx.staff), ...(own ? { chats: false, scope: branchScope(ctx.staff) } : {}) };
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
export const customerTransactions = deskCustomerQuery({
	capability: 'customers',
	permission: 'money',
	args: { customerId: v.id('customers'), cursor: v.union(v.string(), v.null()), kind: v.union(transactionKind, v.null()), today: v.string() },
	returns: v.object({ rows: v.array(transactionRow), next: v.union(v.string(), v.null()), partial: v.boolean() }),
	handler: async (ctx, args) => {
		await openCustomer(ctx, ctx.staff, 'directory', args.customerId);
		startOfDay(args.today);
		return await readTransactions(ctx, await ctx.db.get(args.customerId), ctx.staff, staffCustomerLens(ctx.staff), args);
	}
});

/**
 * The payments and refunds under one Transactions row, loaded when staff open it. Needs the lens's
 * `money`. The row must be this customer's or a merged-in profile's; otherwise it is refused before
 * any of its money is read. Voucher tenders name the method only.
 */
export const customerTransactionPayments = deskCustomerQuery({
	capability: 'customers',
	permission: 'money',
	args: { customerId: v.id('customers'), kind: v.union(v.literal('stay'), v.literal('visit'), v.literal('receipt'), v.literal('bill')), id: v.string() },
	returns: v.object({ payments: v.array(paymentRow), more: v.boolean() }),
	handler: async (ctx, args) => {
		await openCustomer(ctx, ctx.staff, 'money', args.customerId);
		const customer = await ctx.db.get(args.customerId);
		if (!customer) throw new ConvexError('Customer not found');
		await requireRowBranch(ctx, ctx.staff, args.kind, args.id);
		return await readRowPayments(ctx, customer, args.kind, args.id);
	}
});

/**
 * Packages & vouchers the customer owns, with each one's balance, end date and last use, plus the
 * Money card's Balances line. Includes what profiles merged into it own (merge leaves them there).
 * `today`: the caller's resort date, which ends and the 30-day mark are worked out for (as 3a's views).
 * `balanceIncomplete`: a cap or the read budget hid instruments that could still be spent.
 */
export const customerBalances = deskCustomerQuery({
	capability: 'customers',
	permission: 'money',
	args: { customerId: v.id('customers'), today: v.string() },
	handler: async (ctx, args) => {
		await openCustomer(ctx, ctx.staff, 'money', args.customerId);
		const now = startOfDay(args.today);
		return await readBalances(ctx, await ctx.db.get(args.customerId), ctx.staff, now);
	}
});

/**
 * What the customer still owes: their stays and visits on no bill yet, by name (readUnbilled), and
 * their open bills, each priced as Checkout shows it (openBillDue): the latest 20 open bills. Only bills Checkout would let staff take payment on as they stand are added
 * up; one with a payment to check, rows to review, not checked, or in another currency is listed with
 * why, and counted in the flags.
 * Reads: one range of at most 21 bills and the commerce settings, then per bill its rows (at most
 * 100), its payment (one get or one range of at most 16 panels) and its source rows' joins, within
 * the read budget (a bill past it is `unchecked`).
 */
export const customerUnpaid = deskCustomerQuery({
	capability: 'customers',
	permission: 'money',
	// `today`: the caller's resort date, which a coupon's dates are checked for, so a coupon ending tonight is flagged at midnight.
	args: { customerId: v.id('customers'), today: v.string() },
	handler: async (ctx, args) => {
		await openCustomer(ctx, ctx.staff, 'due', args.customerId);
		startOfDay(args.today);
		const [summary, unbilled] = await Promise.all([readUnpaidSummary(ctx, args.customerId, ctx.staff, args.today), readUnbilled(ctx, args.customerId)]);
		const baht = unbilled.items.filter(item => item.currency === 'THB');
		return {
			// The bills' own figures, as on the Money tab; `owed` is all of it in baht, bills, stays and visits.
			...summary, unbilled: unbilled.items, moreUnbilled: unbilled.more, owed: roundMoney(baht.reduce((sum, item) => sum + item.owed, summary.total)),
		};
	}
});
