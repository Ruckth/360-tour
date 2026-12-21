import { paginationOptsValidator } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import { adminMutation, adminQuery, internalMutation, requireStaff, staffMutation, staffQuery } from '../auth/model';
import { orderState } from './private/orderLinks';
import { orderTitle, roundMoney } from '../shared/orderMath';
import { orderRefundTotal } from './private/orderRefunds';
import { appendRecordHistory } from '../audit/model';
import { cleanCustomer, customerCard, maskedCustomerCard, customerInput, customerValues, expectRevision, findCustomers, mergeCustomerRecords, mergeInput, moveMergeBatch, requireStayMergeAccess, SEARCH_LIMIT } from './private/customerModel';
import { orderNetPaid } from './private/orderNet';
import { valueSummary } from './private/customerValue';
import { scheduleCustomerPoints } from './private/loyaltyQueue';
import { markCustomerValueStale, valueRow } from './private/customerValueQueue';
import { mergeStoppedMessage } from '../shared/customerMerge';
import { assertCustomerCanLink, canSeeCustomerStays, canSeeCustomerTags, cappedPage, pageSize, requireCustomerSection, staffCustomerLens, withoutStayCounts, withoutTagNames } from './private/customerAccess';
import { rowTags, tagReader } from './private/customerTagModel';
import { readCustomerLens } from './private/customerLensRead';
import { customerLensValidator } from '../shared/customerLens';
import { directoryFiltersValidator, hasFilters } from '../shared/customerFilters';
import { filteredDirectoryPage } from './private/customerDirectory';
import { looksLikePhone, maskContact, phoneEndingQuery, phoneLookupDigits } from '../shared/phone';
import { resortTodayIso } from '../shared/time';
import { isCalendarDate } from '../shared/dates';
import { refuse } from '../shared/refuse';
import { canAccessCheckoutOrderBranch, canReadCheckoutOrder } from './private/checkoutAccess';
import { quickViewDate, quickViewValidator, readQuickView } from './private/customerQuickView';

/**
 * Paid orders counted on a profile's Money card: the latest 100 by when the order was created (a
 * payment-time index isn't worth adding for this); older ones make the total partial.
 */
const MONEY_ORDER_LIMIT = 100;
/** Open bills counted on the Money card ("20+" beyond) and listed per chooser page. */
const OPEN_BILLS_LIMIT = 20;
/** The largest orders page (pageSize allows 1–50); an end cursor spanning more rows is split. */
const ORDERS_PAGE_MAX = 50;
/** Matches the New customer form lists for a typed phone or email. */
const CONTACT_MATCHES = 10;

/**
 * Which parts of a customer the signed-in staff member may see (shared/customerLens): flags only, no
 * customer data, so any desk role can read its own. The server checks the same lens on every read.
 */
export const customerLens = staffQuery({
	capability: 'checkout',
	args: {},
	returns: customerLensValidator,
	handler: async ctx => await readCustomerLens(ctx, ctx.staff),
});

/**
 * Exact contact search, phone-ending search or name search for Checkout, with full contact details.
 * A cashier's phone-ending search ("4821") matches everyone sharing those digits, so it shows them
 * with the contact masked, as the directory does; full numbers, emails and names keep full details.
 */
export const browseCustomers = staffQuery({
  capability: 'checkout',
	args: { query: v.string(), archived: v.boolean(), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		if (ctx.staff.role === 'cashier' && (args.archived || args.query.trim().length < 2)) return { page: [], isDone: true, continueCursor: '' };
		const result = await findCustomers(ctx, args.query, args.archived, args.paginationOpts);
		const masked = ctx.staff.role === 'cashier' && phoneEndingQuery(args.query) !== null;
		return { ...result, page: result.page.map(customer => masked ? maskedCustomerCard(customer) : customerCard(customer)) };
	}
});

/**
 * The Customers directory: the same search, with a masked contact instead of full contact details,
 * and each customer's value summary (tier, stay status, last stay, spend; one indexed read a row).
 * `filters` (Customers redesign PR 3): tags, tiers, has unpaid, birthday month and consent, combined
 * with All or Archived (pos/private/customerDirectory); the lens refuses filters this viewer may not use.
 */
export const listCustomers = staffQuery({
	capability: 'customers',
	// `today`: the resort date stay status and lifecycle are worked out for (the directory sends it).
	args: { query: v.string(), archived: v.boolean(), today: v.optional(v.string()), filters: v.optional(directoryFiltersValidator), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'directory');
		const today = args.today ?? resortTodayIso();
		if (!isCalendarDate(today)) throw new ConvexError('Invalid date');
		// Manual Previous/Next paging: an end cursor or row budget could stretch a page past 50 rows.
		const { numItems, cursor } = args.paginationOpts;
		const lens = staffCustomerLens(ctx.staff);
		if (hasFilters(args.filters)) {
			pageSize(numItems);
			return await filteredDirectoryPage(ctx, { scope: args.archived ? 'archived' : 'all', filters: args.filters, today, lens, vip: false, query: args.query, paginationOpts: { numItems, cursor } });
		}
		const result = await findCustomers(ctx, args.query, args.archived, { numItems, cursor });
		// Each row's active tags (≤ 20 links a row, each tag read once a page), when the lens shows tags.
		const tagsView = lens.tagsView;
		const readTag = tagReader(ctx);
		const page = await Promise.all(result.page.map(async customer => {
			// Merged profiles have no value row: their value moved to the kept customer.
			const row = customer.mergedInto ? null : await valueRow(ctx, customer._id);
			return {
				_id: customer._id, name: customer.name, contact: maskContact(customer.phone, customer.email),
				archived: Boolean(customer.archivedAt), mergedInto: customer.mergedInto ?? null, value: row ? { ...valueSummary(row, today), vip: null } : null,
				tags: tagsView ? await rowTags(ctx, customer._id, readTag) : []
			};
		}));
		return { ...result, page };
	}
});

/**
 * Money on a profile: POS spend (receipts net of refunds, by the report's rule) and how many open
 * bills there are. What the bills owe, priced as Checkout does, is customerHistory.customerUnpaid.
 *
 * Fixed read bounds, well inside Convex's per-transaction limits (4,096 ranges, 32,000 documents,
 * 16 MiB): 3 order ranges (≤ 101 paid + 101 void + 21 open bills) + 1 merge-job read, then for each
 * of at most 100 receipts ≤ 5 ranges of ≤ 21 rows. Stay payment rows and older stay refunds are
 * mutually exclusive (refunds are read only when an order has no stay payments), so at most 4 row
 * types return rows: ≤ 504 ranges and ≈ 8,624 business documents, plus the auth reads.
 * `partial` says when a cap hid anything.
 */
export const customerMoney = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers') },
	handler: async (ctx, { customerId }) => {
		requireCustomerSection(ctx.staff, 'money');
		const orders = (status: 'paid' | 'void' | 'draft', limit: number) => ctx.db.query('orders')
			.withIndex('by_customerId_and_status_and_hasItems', q => q.eq('customerId', customerId).eq('status', status).eq('hasItems', true)).order('desc').take(limit + 1);
		const [paid, voided, open, merging] = await Promise.all([
			orders('paid', MONEY_ORDER_LIMIT),
			orders('void', MONEY_ORDER_LIMIT),
			orders('draft', OPEN_BILLS_LIMIT),
			ctx.db.query('customerMergeJobs').withIndex('by_destinationId_and_status', q => q.eq('destinationId', customerId).eq('status', 'running')).first()
		]);
		// As the marketing report: a voided receipt still counts unless the void said no money was received.
		const receipts = [...paid, ...voided.filter(order => !order.voidUnreceived)].sort((a, b) => b._creationTime - a._creationTime);
		const counted = receipts.slice(0, MONEY_ORDER_LIMIT);
		const thb = counted.filter(order => order.currency === 'THB');
		const nets = await Promise.all(thb.map(order => orderNetPaid(ctx, order)));
		// "N paid orders · last <date>": both from paid orders, so the date is always one of the N.
		const paidTimes = counted.filter(order => order.status === 'paid').map(order => order.paymentEffectiveAt ?? order.paidAt).filter(at => at !== undefined);
		return {
			posSpend: roundMoney(nets.reduce((sum, net) => sum + net.amount, 0)),
			paidOrders: counted.filter(order => order.status === 'paid').length,
			lastPaidAt: paidTimes.length ? Math.max(...paidTimes) : null,
			receiptsCounted: counted.length,
			openBills: Math.min(open.length, OPEN_BILLS_LIMIT),
			moreOpenBills: open.length > OPEN_BILLS_LIMIT,
			partial: {
				// Either read hitting its cap can hide older receipts, even when the voids it read don't count.
				olderOrders: receipts.length > MONEY_ORDER_LIMIT || paid.length > MONEY_ORDER_LIMIT || voided.length > MONEY_ORDER_LIMIT,
				refundRecords: nets.some(net => !net.complete),
				otherCurrency: thb.length < counted.length,
				merging: merging !== null
			}
		};
	}
});

/** A customer's open bills (unpaid orders with items), newest first, with Checkout's bill total. */
export const customerOpenBills = staffQuery({
	capability: 'customers',
	args: { customerId: v.id('customers'), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'directory');
		pageSize(args.paginationOpts.numItems);
		const result = await ctx.db.query('orders')
			.withIndex('by_customerId_and_status_and_hasItems', q => q.eq('customerId', args.customerId).eq('status', 'draft').eq('hasItems', true))
			.order('desc').paginate(cappedPage(args.paginationOpts, OPEN_BILLS_LIMIT));
		return { ...result, page: result.page.map(order => ({ _id: order._id, title: orderTitle(order.orderNumber), total: order.total, currency: order.currency, updatedAt: order.updatedAt })) };
	}
});

/** Checkout's ?customer= payer before the sale's first item: their name, or why they can't be linked. */
export const payerPreview = staffQuery({
	capability: 'checkout',
	args: { customerId: v.string() },
	handler: async (ctx, args) => {
		const id = ctx.db.normalizeId('customers', args.customerId);
		try {
			const customer = assertCustomerCanLink(id ? await ctx.db.get(id) : null);
			return { customerId: customer._id, name: customer.name, problem: null };
		} catch (error) {
			return { customerId: null, name: null, problem: error instanceof ConvexError ? String(error.data) : 'Customer not found' };
		}
	}
});

/** Existing customers with this phone (any stored form) or email, active or archived, masked, for New customer. */
export const contactMatches = staffQuery({
	capability: 'customers',
	args: { phone: v.string(), email: v.string() },
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'directory');
		const email = args.email.trim().toLowerCase();
		const reads = [
			...phoneLookupDigits(args.phone).map(digits => ctx.db.query('customers').withIndex('by_phoneDigits_and_archivedAt', q => q.eq('phoneDigits', digits)).take(CONTACT_MATCHES)),
			...(/.+@.+/.test(email) ? [ctx.db.query('customers').withIndex('by_emailNormalized_and_archivedAt', q => q.eq('emailNormalized', email)).take(CONTACT_MATCHES)] : [])
		];
		const found = new Map<Id<'customers'>, Doc<'customers'>>();
		for (const customer of (await Promise.all(reads)).flat()) found.set(customer._id, customer);
		return await Promise.all([...found.values()].slice(0, CONTACT_MATCHES).map(async customer => ({
			_id: customer._id, name: customer.name, contact: maskContact(customer.phone, customer.email), archived: Boolean(customer.archivedAt), mergedInto: customer.mergedInto ?? null,
			// Whether a merged profile's kept customer is archived (linking it would be refused).
			keptArchived: customer.mergedInto ? Boolean((await ctx.db.get(customer.mergedInto))?.archivedAt) : false
		})));
	}
});

/** By exact phone (digits) or email, and by name words. Same-name results are listed separately. */
export const searchCustomers = staffQuery({
  capability: 'checkout',
	args: { query: v.string() },
	handler: async (ctx, args) => {
		const raw = args.query.trim();
		if (raw.length < 2) return [];
		const email = raw.toLowerCase();
		const [byPhone, byEmail, byName] = await Promise.all([
			Promise.all((looksLikePhone(raw) ? phoneLookupDigits(raw) : []).map(form => ctx.db.query('customers').withIndex('by_phoneDigits_and_archivedAt', (q) => q.eq('phoneDigits', form)).take(SEARCH_LIMIT))).then(rows => rows.flat()),
			email.includes('@') ? ctx.db.query('customers').withIndex('by_emailNormalized_and_archivedAt', (q) => q.eq('emailNormalized', email)).take(SEARCH_LIMIT) : [],
			ctx.db.query('customers').withSearchIndex('search_name', (q) => q.search('name', raw)).take(SEARCH_LIMIT)
		]);
		const found = new Map<Id<'customers'>, Doc<'customers'>>();
		for (const customer of [...byPhone, ...byEmail, ...byName]) found.set(customer._id, customer);

		return [...found.values()].filter(c => !c.archivedAt && !c.mergedInto).slice(0, SEARCH_LIMIT).map(customerCard);
	}
});

/**
 * Checkout's quick view of a customer for the front desk (Customers redesign PR 6, D2): name, tier,
 * tags, the contact Checkout search already gives this role, current and upcoming stays and visits,
 * open bills with what is due, and the credit and package sessions this till could use. The lens's
 * quickView opens it and each section asks its own flag; `returns:` is the full list of fields a
 * viewer can get, so nothing else (spend, notes, consent, chats, merge, history) can reach them.
 * Merged and archived profiles give their name only (a merged one names the kept live profile).
 * getCustomer stays the owner and manager profile.
 */
export const customerQuickView = staffQuery({
	capability: 'checkout',
	// `today`: the caller's resort date, which stays, visits and bills are read for. It only keys the
	// subscription so the view moves on at resort midnight: it is held within a day of the server's date
	// (a till's clock may be a little off), so an old date can't page through past stays or packages.
	args: { customerId: v.id('customers'), today: v.string() },
	returns: quickViewValidator,
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'quickView');
		if (!isCalendarDate(args.today)) throw new ConvexError('Invalid date');
		const customer = await ctx.db.get(args.customerId);
		if (!customer) return null;
		const now = Date.now();
		return await readQuickView(ctx, customer, ctx.staff, staffCustomerLens(ctx.staff), quickViewDate(args.today, now), now);
	}
});

/** A profile, with its merge progress. Orders page separately (listCustomerOrders). */
export const getCustomer = adminQuery({
	// A string, so a profile URL holding some other id reads as "not found" instead of failing validation.
	args: { customerId: v.string() },
	handler: async (ctx, args) => {
		const id = ctx.db.normalizeId('customers', args.customerId);
		const customer = id ? await ctx.db.get(id) : null;
		if (!customer) return null;
		const job = await ctx.db.query('customerMergeJobs').withIndex('by_sourceId', q => q.eq('sourceId', customer._id)).unique();
		return {
			...customerCard(customer),
			notes: customer.notes,
			// Stays are Customers data: staff without company scope don't see how many moved.
			mergeProgress: canSeeCustomerStays(ctx.operationsAccess) ? job : withoutStayCounts(job)
		};
	}
});

export const listCustomerOrders = adminQuery({
	args: { customerId: v.id('customers'), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		pageSize(args.paginationOpts.numItems);
		const actor = await requireStaff(ctx, 'operations');
		const result = await ctx.db.query('orders').withIndex('by_customerId_and_updatedAt', q => q.eq('customerId', args.customerId)).order('desc').paginate(cappedPage(args.paginationOpts, ORDERS_PAGE_MAX));
		const page = [];
		for (const order of result.page) {
			// Checkout's orders-list amounts; the Money card is the one net-spend figure.
			const refundedAmountSatang = await orderRefundTotal(ctx, order._id);
			const refundAmounts: { refundedAmountSatang?: number } = { refundedAmountSatang };
			page.push({ _id: order._id, canOpen: canAccessCheckoutOrderBranch(actor, order) && canReadCheckoutOrder(actor, order), title: orderTitle(order.orderNumber), state: orderState(order), empty: order.status === 'draft' && !order.hasItems, total: Math.max(0, roundMoney(order.total - refundedAmountSatang)), ...refundAmounts, currency: order.currency });
		}
		return { ...result, page };
	}
});

/** Dedicated reader avoids depending on regenerated shared api types. Only customer business history. */
export const customerHistory = adminQuery({
	args: { customerId: v.id('customers'), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		pageSize(args.paginationOpts.numItems);
		const result = await ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'customer').eq('entityId', args.customerId)).order('desc').paginate(args.paginationOpts);
		const stays = canSeeCustomerStays(ctx.operationsAccess);
		// Tags are Customers data too: a manager without company scope sees that a tag changed, not which.
		const tags = canSeeCustomerTags(ctx.operationsAccess);
		if (stays && tags) return result;
		return { ...result, page: result.page.map(row => {
			const shown = tags ? row : withoutTagNames(row);
			return stays ? shown : { ...shown, before: withoutStayCounts(shown.before), after: withoutStayCounts(shown.after) };
		}) };
	}
});

export const createCustomer = staffMutation({
  capability: 'checkout',
	args: customerInput,
	handler: async (ctx, args) => {
		const admin = ctx.staff;
		if (admin.role === 'cashier' && args.notes?.trim()) refuse('not_authorized', 'Not authorized');
		const now = Date.now();
		const profile = cleanCustomer(args);
		const id = await ctx.db.insert('customers', { ...profile, revision: 0, createdBy: admin.email, createdAt: now, updatedAt: now });
		await appendRecordHistory(ctx, { entityType: 'customer', entityId: id, actor: admin.email, kind: 'created', after: profile });
		// Its value row, so the directory's sorted views list the new customer too.
		await markCustomerValueStale(ctx, [id]);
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
		if (next.name !== customer.name || next.emailNormalized !== customer.emailNormalized) await scheduleCustomerPoints(ctx, [customerId]);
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
		// Orders and stays are still moving onto this profile; archiving it now would strand them.
		if (args.archived && await ctx.db.query('customerMergeJobs').withIndex('by_destinationId_and_status', q => q.eq('destinationId', customer._id).eq('status', 'running')).first()) {
			throw new ConvexError('Finish the merge into this customer first.');
		}
		const archivedAt = args.archived ? Date.now() : undefined;
		await ctx.db.patch(customer._id, { archivedAt, revision: (customer.revision ?? 0) + 1, updatedAt: Date.now() });
		await appendRecordHistory(ctx, { entityType: 'customer', entityId: customer._id, actor: admin.email, kind: args.archived ? 'archived' : 'restored', before: { archived: Boolean(customer.archivedAt) }, after: { archived: args.archived } });
		// Leaves or rejoins the directory's value views now, not after the recompute.
		await markCustomerValueStale(ctx, [customer._id]);
		await scheduleCustomerPoints(ctx, [customer._id]);
		const row = await valueRow(ctx, customer._id);
		if (row) await ctx.db.patch(row._id, { active: !args.archived });
	}
});

/** Only the scheduler can invoke continuation; the job retains the authenticated initiating actor. */
export const continueMerge = internalMutation({
    args: { jobId: v.id('customerMergeJobs') },
    handler: async (ctx, { jobId }) => { await moveMergeBatch(ctx, jobId); return null; }
});

/**
 * Admin recovery also advances one bounded batch, safely racing an already scheduled invocation.
 * A batch that can't run records why on the job and returns that message (`stopped`), rather than
 * throwing, so the reason commits and the caller shows it.
 */
export const resumeCustomerMerge = adminMutation({
    args: { sourceId: v.id('customers') },
    handler: async (ctx, { sourceId }) => {
        const job = await ctx.db.query('customerMergeJobs').withIndex('by_sourceId', q => q.eq('sourceId', sourceId)).unique();
        if (!job) throw new ConvexError('No merge to resume');
        await requireStayMergeAccess(ctx, sourceId);
        await moveMergeBatch(ctx, job._id);
        const after = await ctx.db.get(job._id);
        return { stopped: after?.stopped ? mergeStoppedMessage(after.stopped) : null };
    }
});

export const mergeCustomers = adminMutation({ args: mergeInput, handler: mergeCustomerRecords });
