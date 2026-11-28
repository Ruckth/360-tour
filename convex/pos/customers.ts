import { paginationOptsValidator } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import { adminMutation, adminQuery, canAccessCheckoutOrderBranch, canReadCheckoutOrder, internalMutation, requireStaff, staffMutation, staffQuery } from '../auth/model';
import { orderState } from './private/orderLinks';
import { orderTitle, roundMoney } from '../shared/orderMath';
import { orderRefundTotal } from './private/orderRefunds';
import { appendRecordHistory } from '../settings/model';
import { assertCustomerCanLink, cleanCustomer, CUSTOMER_POS_INTEGRATION_ENABLED, customerCard, customerInput, customerValues, expectRevision, findCustomers, mergeCustomerRecords, mergeInput, moveMergeBatch, orderNetPaid, pageSize, SEARCH_LIMIT } from './private/customerModel';
import { insertOrder } from './private/orderLinks';
import { maskContact } from '../shared/phone';

/**
 * Paid orders counted on a profile's Money card: the latest 100 by when the order was created (a
 * payment-time index isn't worth adding for this); older ones make the total partial.
 */
const MONEY_ORDER_LIMIT = 100;
/** Payable unpaid orders summed on the Money card. */
const UNPAID_LIMIT = 50;
/** Orders scanned when Open checkout looks for the order an attempt started, or an empty one to reuse. */
const START_SCAN = 20;

/**
 * Customers, orders and bookings carry no branch yet, so the standalone Customers pages are
 * company-wide data: only staff with company scope (owners today) may read them.
 */
function requireCompanyScope(staff: { companyScope: boolean }) {
	if (!staff.companyScope) throw new ConvexError('Customers is open to company-wide staff only until customers have branches.');
}

/** Exact contact search or name search for Checkout, with full contact details. */
export const browseCustomers = staffQuery({
  capability: 'checkout',
	args: { query: v.string(), archived: v.boolean(), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		if (ctx.staff.role === 'cashier' && (args.archived || args.query.trim().length < 2)) return { page: [], isDone: true, continueCursor: '' };
		const result = await findCustomers(ctx, args.query, args.archived, args.paginationOpts);
		return { ...result, page: result.page.map(customerCard) };
	}
});

/** The Customers directory: the same search, with a masked contact and the latest order's date instead of full contact details. */
export const listCustomers = staffQuery({
	capability: 'customers',
	args: { query: v.string(), archived: v.boolean(), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		requireCompanyScope(ctx.staff);
		// Manual Previous/Next paging: an end cursor or row budget could stretch a page past 50 rows.
		const { numItems, cursor } = args.paginationOpts;
		const result = await findCustomers(ctx, args.query, args.archived, { numItems, cursor });
		const page = await Promise.all(result.page.map(async customer => {
			// One indexed read per row: the newest order with items. Merged profiles moved theirs to the kept customer.
			const last = customer.mergedInto ? null : await ctx.db.query('orders').withIndex('by_customerId_and_hasItems', q => q.eq('customerId', customer._id).eq('hasItems', true)).order('desc').first();
			return {
				_id: customer._id, name: customer.name, contact: maskContact(customer.phone, customer.email),
				archived: Boolean(customer.archivedAt), mergedInto: customer.mergedInto ?? null, lastOrderAt: last?.createdAt ?? null
			};
		}));
		return { ...result, page };
	}
});

/**
 * Money on a profile: POS spend (paid orders net of refunds, by the report's rule) and what payable
 * unpaid bills still owe. Reads are bounded; `partial` says why a total may be incomplete.
 */
export const customerMoney = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers') },
	handler: async (ctx, { customerId }) => {
		requireCompanyScope(ctx.staff);
		const bills = (status: 'paid' | 'draft', limit: number) => ctx.db.query('orders')
			.withIndex('by_customerId_and_status_and_hasItems', q => q.eq('customerId', customerId).eq('status', status).eq('hasItems', true)).order('desc').take(limit + 1);
		const [paid, unpaid, merging] = await Promise.all([
			bills('paid', MONEY_ORDER_LIMIT),
			bills('draft', UNPAID_LIMIT),
			ctx.db.query('customerMergeJobs').withIndex('by_destinationId_and_status', q => q.eq('destinationId', customerId).eq('status', 'running')).first()
		]);
		const counted = paid.slice(0, MONEY_ORDER_LIMIT);
		const thb = counted.filter(order => order.currency === 'THB');
		const nets = await Promise.all(thb.map(order => orderNetPaid(ctx, order)));
		const paidTimes = counted.map(order => order.paymentEffectiveAt ?? order.paidAt).filter(at => at !== undefined);
		const owed = unpaid.slice(0, UNPAID_LIMIT);
		return {
			posSpend: roundMoney(nets.reduce((sum, net) => sum + net.amount, 0)),
			paidOrders: counted.length,
			lastPaidAt: paidTimes.length ? Math.max(...paidTimes) : null,
			unpaidTotal: roundMoney(owed.reduce((sum, order) => sum + order.due, 0)),
			unpaidBills: owed.length,
			partial: {
				olderOrders: paid.length > MONEY_ORDER_LIMIT,
				refundRecords: nets.some(net => !net.complete),
				otherCurrency: thb.length < counted.length,
				moreUnpaid: unpaid.length > UNPAID_LIMIT,
				merging: merging !== null
			}
		};
	}
});

/** A customer's payable unpaid bills (orders with items), newest first, for Open checkout. */
export const customerOpenBills = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers'), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		requireCompanyScope(ctx.staff);
		pageSize(args.paginationOpts.numItems);
		const result = await ctx.db.query('orders')
			.withIndex('by_customerId_and_status_and_hasItems', q => q.eq('customerId', args.customerId).eq('status', 'draft').eq('hasItems', true))
			.order('desc').paginate(args.paginationOpts);
		return { ...result, page: result.page.map(order => ({ _id: order._id, title: orderTitle(order.orderNumber), due: order.due, updatedAt: order.updatedAt })) };
	}
});

/**
 * Opens Checkout for a customer, idempotently: the order this attempt already started, else the
 * customer's newest empty walk-in order with no payment in progress, else a new order linked to them.
 */
export const startCustomerBill = staffMutation({
	capability: 'checkout',
	args: { customerId: v.id('customers'), attemptKey: v.string() },
	handler: async (ctx, { customerId, attemptKey }) => {
		const staff = ctx.staff;
		if (attemptKey.length < 8 || attemptKey.length > 100) throw new ConvexError('Invalid checkout attempt');
		// Refuses missing, archived and merged-away profiles, with a message staff can act on.
		const customer = assertCustomerCanLink(await ctx.db.get(customerId));
		const recent = await ctx.db.query('orders').withIndex('by_customerId_and_updatedAt', q => q.eq('customerId', customer._id)).order('desc').take(START_SCAN);
		const started = recent.find(order => order.startKey === attemptKey);
		if (started) return { orderId: started._id };
		const empty = await ctx.db.query('orders')
			.withIndex('by_customerId_and_status_and_hasItems', q => q.eq('customerId', customer._id).eq('status', 'draft').eq('hasItems', false)).order('desc').take(START_SCAN);
		// Never reuse a booking's or appointment's order for a walk-in sale.
		const reusable = empty.find(order => !order.activeAttemptId && !order.bookingId && !order.appointmentId && !order.parentOrderId &&
			(!order.stockBranchId || staff.companyScope || staff.branchIds.includes(order.stockBranchId)));
		if (reusable) return { orderId: reusable._id };
		const order = await insertOrder(ctx, staff.email, { customerId: customer._id });
		await ctx.db.patch(order._id, { startKey: attemptKey });
		await ctx.db.insert('orderAudit', { orderId: order._id, at: order.createdAt, actor: staff.email, kind: 'customer_linked', customerId: customer._id, note: customer.name });
		return { orderId: order._id };
	}
});

/** By exact phone (digits) or email, and by name words. Same-name results are listed separately. */
export const searchCustomers = staffQuery({
  capability: 'checkout',
	args: { query: v.string() },
	handler: async (ctx, args) => {
		const raw = args.query.trim();
		if (raw.length < 2) return [];
		const digits = raw.replace(/\D/g, '');
		const email = raw.toLowerCase();
		const [byPhone, byEmail, byName] = await Promise.all([
			digits.length >= 4 ? ctx.db.query('customers').withIndex('by_phoneDigits_and_archivedAt', (q) => q.eq('phoneDigits', digits)).take(SEARCH_LIMIT) : [],
			email.includes('@') ? ctx.db.query('customers').withIndex('by_emailNormalized_and_archivedAt', (q) => q.eq('emailNormalized', email)).take(SEARCH_LIMIT) : [],
			ctx.db.query('customers').withSearchIndex('search_name', (q) => q.search('name', raw)).take(SEARCH_LIMIT)
		]);
		const found = new Map<Id<'customers'>, Doc<'customers'>>();
		for (const customer of [...byPhone, ...byEmail, ...byName]) found.set(customer._id, customer);

		return [...found.values()].filter(c => !c.archivedAt && !c.mergedInto).slice(0, SEARCH_LIMIT).map(customerCard);
	}
});

/** A profile, with its merge progress. Orders page separately (listCustomerOrders). */
export const getCustomer = adminQuery({
	args: { customerId: v.id('customers') },
	handler: async (ctx, args) => {
		const customer = await ctx.db.get(args.customerId);
		if (!customer) return null;
		return {
			...customerCard(customer),
			notes: customer.notes,
			mergeEnabled: CUSTOMER_POS_INTEGRATION_ENABLED,
			mergeProgress: await ctx.db.query('customerMergeJobs').withIndex('by_sourceId', q => q.eq('sourceId', customer._id)).unique()
		};
	}
});

export const listCustomerOrders = adminQuery({
	args: { customerId: v.id('customers'), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		pageSize(args.paginationOpts.numItems);
		const actor = await requireStaff(ctx, 'operations');
		const result = await ctx.db.query('orders').withIndex('by_customerId_and_updatedAt', q => q.eq('customerId', args.customerId)).order('desc').paginate(args.paginationOpts);
		const page = [];
		for (const order of result.page) {
			const refundedAmountSatang = await orderRefundTotal(ctx, order._id);
			const refundAmounts: { refundedAmountSatang?: number } = { refundedAmountSatang };
			const canOpen = canAccessCheckoutOrderBranch(actor, order) && canReadCheckoutOrder(actor, order);
			const open = order.status === 'draft';
			// What an unpaid bill still owes is shown only to staff who may open that bill.
			const due = open && order.hasItems && (actor.companyScope || canOpen) ? order.due : null;
			page.push({ _id: order._id, canOpen, title: orderTitle(order.orderNumber), state: orderState(order), empty: open && !order.hasItems, total: Math.max(0, roundMoney(order.total - refundedAmountSatang)), ...refundAmounts, due, currency: order.currency });
		}
		return { ...result, page };
	}
});

/** Dedicated reader avoids depending on regenerated shared api types. Only customer business history. */
export const customerHistory = adminQuery({
	args: { customerId: v.id('customers'), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		pageSize(args.paginationOpts.numItems);
		return await ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'customer').eq('entityId', args.customerId)).order('desc').paginate(args.paginationOpts);
	}
});

export const createCustomer = staffMutation({
  capability: 'checkout',
	args: customerInput,
	handler: async (ctx, args) => {
		const admin = ctx.staff;
		if (admin.role === 'cashier' && args.notes?.trim()) throw new Error('Not authorized');
		const now = Date.now();
		const profile = cleanCustomer(args);
		const id = await ctx.db.insert('customers', { ...profile, revision: 0, createdBy: admin.email, createdAt: now, updatedAt: now });
		await appendRecordHistory(ctx, { entityType: 'customer', entityId: id, actor: admin.email, kind: 'created', after: profile });
		return id;
	}
});

/**
 * Edits the profile. Paid receipts keep the details they were issued with (orders.customerSnapshot).
 * The customer revision changes without traversing orders. Settlement checks the exact revision
 * reviewed by the cashier, so unseen profile edits require renewed review.
 */
export const updateCustomer = adminMutation({
	args: { customerId: v.id('customers'), expectedRevision: v.optional(v.number()), ...customerInput },
	handler: async (ctx, { customerId, expectedRevision, ...input }) => {
		const admin = ctx.admin;
		const customer = await ctx.db.get(customerId);
		if (!customer) throw new ConvexError('Customer not found');
		if (customer.mergedInto) throw new ConvexError('This profile was merged. Open the kept customer to edit it.');
		expectRevision(customer, expectedRevision);
		const next = cleanCustomer(input, customer.phone);
		if (JSON.stringify(customerValues(next)) === JSON.stringify(customerValues(customer))) return;
		const now = Date.now();
		await ctx.db.patch(customerId, { ...next, revision: (customer.revision ?? 0) + 1, updatedAt: now });
		await appendRecordHistory(ctx, { entityType: 'customer', entityId: customerId, actor: admin.email, kind: 'edited', before: customerValues(customer), after: customerValues(next) });
	}
});

export const setCustomerArchived = adminMutation({
	args: { customerId: v.id('customers'), archived: v.boolean(), expectedRevision: v.number() },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const customer = await ctx.db.get(args.customerId);
		if (!customer) throw new ConvexError('Customer not found');
		if (customer.mergedInto) throw new ConvexError('Merged profiles cannot be restored. Open the kept customer.');
		expectRevision(customer, args.expectedRevision);
		if (Boolean(customer.archivedAt) === args.archived) return;
		const archivedAt = args.archived ? Date.now() : undefined;
		await ctx.db.patch(customer._id, { archivedAt, revision: (customer.revision ?? 0) + 1, updatedAt: Date.now() });
		await appendRecordHistory(ctx, { entityType: 'customer', entityId: customer._id, actor: admin.email, kind: args.archived ? 'archived' : 'restored', before: { archived: Boolean(customer.archivedAt) }, after: { archived: args.archived } });
	}
});

/** Only the scheduler can invoke continuation; the job retains the authenticated initiating actor. */
export const continueMerge = internalMutation({
    args: { jobId: v.id('customerMergeJobs') },
    handler: async (ctx, { jobId }) => { await moveMergeBatch(ctx, jobId); return null; }
});

/** Admin recovery also advances one bounded batch, safely racing an already scheduled invocation. */
export const resumeCustomerMerge = adminMutation({
    args: { sourceId: v.id('customers') },
    handler: async (ctx, { sourceId }) => {
        const job = await ctx.db.query('customerMergeJobs').withIndex('by_sourceId', q => q.eq('sourceId', sourceId)).unique();
        if (!job) throw new ConvexError('No merge to resume');
        await moveMergeBatch(ctx, job._id);
        return null;
    }
});

export const mergeCustomers = adminMutation({ args: mergeInput, handler: mergeCustomerRecords });
