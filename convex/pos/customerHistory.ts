import { ConvexError, v } from 'convex/values';
import type { Id } from '../_generated/dataModel';
import { staffQuery } from '../auth/model';
import { cutoverStarted, readCommerceSettings } from '../commerce/model';
import { isCalendarDate } from '../shared/dates';
import { resortMidnight } from '../shared/time';
import { ReadBudgetExceeded } from '../lib/readBudget';
import { orderTitle, roundMoney } from '../shared/orderMath';
import { requireCompanyScope } from './private/customerAccess';
import { ledgerList, ledgerRows, ledgerSummary, ownedBenefits, type LedgerRow, type Owner } from './private/customerLedger';
import { budgetedReads, mergedProfiles } from './private/customerReads';
import { parseCursor, readTimeline } from './private/customerTimeline';
import { countedReads, openBillDue, type BillState } from './private/openBills';

/**
 * A profile's history and balances (Customers Phase 3b): the timeline, the packages & vouchers
 * ledger, and what open bills still owe. Company-wide staff with the customers capability, as the
 * rest of the Customers pages; nothing here is finance-only (no score, margin or VIP).
 */

/** Open bills priced on the Money card; more makes Unpaid partial ("20+ open bills"). */
const UNPAID_BILLS = 20;

/** One page of the timeline, newest first. `cursor`: the `next` of the page before (null for the latest). */
export const customerTimeline = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers'), cursor: v.union(v.string(), v.null()) },
	handler: async (ctx, args) => {
		requireCompanyScope(ctx.staff);
		const cursor = parseCursor(args.cursor);
		const customer = await ctx.db.get(args.customerId);
		if (!customer) return { events: [], next: null, partial: false };
		return await readTimeline(ctx, customer, cursor);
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
		requireCompanyScope(ctx.staff);
		const now = startOfDay(args.today);
		const customer = await ctx.db.get(args.customerId);
		let partial = false;
		let balanceIncomplete = false;
		// Filled as rows are built, so a read the budget cuts off still shows what it read.
		const rows: LedgerRow[] = [];
		if (customer) {
			// A merge chain cut short may hide a profile's instruments, spendable ones too.
			const read = budgetedReads(ctx, () => { partial = balanceIncomplete = true; });
			try {
				const owners: Owner[] = [{ _id: customer._id, name: customer.name, merged: false },
					...(await mergedProfiles(ctx, customer._id, read)).map(alias => ({ _id: alias._id, name: alias.name, merged: true }))];
				const owned = await ownedBenefits(ctx, owners, read, now);
				if (owned.liveCut) balanceIncomplete = true;
				if (owned.liveCut || owned.historyCut) partial = true;
				if (await ledgerRows(ctx, owned, read, now, rows)) partial = true;
			} catch (error) {
				if (!(error instanceof ReadBudgetExceeded)) throw error;
				partial = balanceIncomplete = true;
			}
		}
		return { items: ledgerList(rows), summary: { ...ledgerSummary(rows), incomplete: balanceIncomplete }, partial };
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
		requireCompanyScope(ctx.staff);
		startOfDay(args.today);
		const customerId = args.customerId;
		const open = await ctx.db.query('orders')
			.withIndex('by_customerId_and_status_and_hasItems', q => q.eq('customerId', customerId).eq('status', 'draft').eq('hasItems', true)).order('desc').take(UNPAID_BILLS + 1);
		const commerce = await readCommerceSettings(ctx);
		const settings = { commerce, cutover: cutoverStarted(commerce), attempts: commerce.paymentsMode === 'attempts', actor: ctx.staff, today: args.today };
		const reads = countedReads(ctx);
		const bills: { _id: Id<'orders'>; title: string; due: number; currency: string; state: BillState; updatedAt: number }[] = [];
		for (const order of open.slice(0, UNPAID_BILLS)) {
			const { due, state } = await openBillDue(ctx, order, reads, settings);
			bills.push({ _id: order._id, title: orderTitle(order.orderNumber), due, currency: order.currency, state, updatedAt: order.updatedAt });
		}
		const priced = (bill: (typeof bills)[number]) => bill.state === 'due' || bill.state === 'paying';
		const counted = bills.filter(bill => bill.currency === 'THB' && priced(bill));
		const count = (state: BillState) => bills.filter(bill => bill.state === state).length;
		return {
			total: roundMoney(counted.reduce((sum, bill) => sum + bill.due, 0)),
			counted: counted.length,
			bills,
			moreBills: open.length > UNPAID_BILLS,
			otherCurrency: bills.some(bill => bill.currency !== 'THB' && priced(bill)),
			checkPayment: count('checkPayment'),
			awaitingApproval: count('awaitingApproval'),
			couponReview: count('couponReview'),
			reviewRows: count('reviewRows'),
			unchecked: count('unchecked'),
		};
	}
});
