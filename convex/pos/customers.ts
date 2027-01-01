import { paginationOptsValidator } from 'convex/server';
import { ConvexError, v, type Value } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { adminMutation, canCustomer, deskCustomerMutation, deskCustomerQuery, internalMutation, worksAtResort, type StaffAccess } from '../auth/model';
import { orderState } from './private/orderLinks';
import { orderTitle, roundMoney } from '../shared/orderMath';
import { orderRefundTotal } from './private/orderRefunds';
import { appendRecordHistory } from '../audit/model';
import { customerCard, maskedCustomerCard, customerInput, expectRevision, mergeCustomerRecords, mergeInput, moveMergeBatch, requireStayMergeAccess, SEARCH_LIMIT } from './private/customerModel';
import { orderNetPaid } from './private/orderNet';
import { createCustomerRecord, updateCustomerRecord } from './private/customerWrites';
import { scheduleCustomerPoints } from './private/loyaltyQueue';
import { markCustomerValueStale, valueRow } from './private/customerValueQueue';
import { mergeStoppedMessage } from '../shared/customerMerge';
import { assertCustomerCanLink, canSeeCustomerStays, canSeeCustomerTags, cappedPage, hasOwnList, openCustomerSection, pageSize, requireNoOwnList, staffCustomerLens, withoutContacts, withoutMergeDetails, withoutStayCounts, withoutTagNames } from './private/customerAccess';
import { erasingProfiles, onlyToday, openCustomer, refuseCustomer, requireReach, seesContacts, withinReach, withoutErasing } from './private/customerScope';
import { prepareCareMerge } from '../visits/model';
import { readCustomerLens } from './private/customerLensRead';
import { customerLensValidator } from '../shared/customerLens';
import { directoryFiltersValidator, hasFilters } from '../shared/customerFilters';
import { directoryRows, filteredDirectoryPage, todayPage } from './private/customerDirectory';
import { findCustomers, findToday } from './private/customerFind';
import { maskContact, phoneEndingQuery, phoneLookupDigits } from '../shared/phone';
import { resortTodayIso } from '../shared/time';
import { isCalendarDate } from '../shared/dates';
import { refuse } from '../shared/refuse';
import { canAccessCheckoutOrderBranch, canReadCheckoutOrder } from './private/checkoutAccess';
import { quickViewValidator, readQuickView } from './private/customerQuickView';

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
export const customerLens = deskCustomerQuery({
	capability: 'checkout',
	permission: 'any',
	args: {},
	returns: customerLensValidator,
	handler: async ctx => await readCustomerLens(ctx, ctx.staff),
});

/** Checkout's search shows phones and emails: with their own list also only what it opens of a customer now, which is nothing while the visit page is off. */
const showsContacts = async (ctx: QueryCtx, staff: StaffAccess) => (!hasOwnList(staff) || staffCustomerLens(staff).contact) && await seesContacts(ctx, staff);

/**
 * Exact contact search, phone-ending search or name search for Checkout, with full contact details.
 * A cashier's phone-ending search ("4821") matches everyone sharing those digits, so it shows them
 * with the contact masked, as the directory does; full numbers, emails and names keep full details.
 * Someone with their own list finds the customers it reaches (customerScope), masked without `book`;
 * someone who works only at another branch finds everyone, masked.
 */
export const browseCustomers = deskCustomerQuery({
  capability: 'checkout',
	permission: 'money',
	args: { query: v.string(), archived: v.boolean(), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		if (ctx.staff.role === 'cashier' && (args.archived || args.query.trim().length < 2)) return { page: [], isDone: true, continueCursor: '' };
		if (onlyToday(ctx.staff) && args.archived) return { page: [], isDone: true, continueCursor: '' };
		const result = onlyToday(ctx.staff) ? await todayPage(ctx, ctx.staff, args.query, args.paginationOpts) : await findCustomers(ctx, args.query, args.archived, args.paginationOpts);
		const masked = ctx.staff.role === 'cashier' && phoneEndingQuery(args.query) !== null || !await showsContacts(ctx, ctx.staff);
		return { ...result, page: (await withoutErasing(ctx, result.page, customer => customer._id)).map(customer => masked ? maskedCustomerCard(customer) : customerCard(customer)) };
	}
});

/**
 * The Customers directory: the same search, with a masked contact instead of full contact details,
 * and each customer's value summary (tier, stay status, last stay, spend; one indexed read a row).
 * `filters` (Customers redesign PR 3): tags, tiers, has unpaid, birthday month and consent, combined
 * with All or Archived (pos/private/customerDirectory); the lens refuses filters this viewer may not use.
 * Someone with their own list: the customers it reaches, with spend only with `money`. Filters read
 * everyone, so they need `openAll`.
 */
export const listCustomers = deskCustomerQuery({
	capability: 'customers',
	permission: 'any',
	// `today`: the resort date stay status and lifecycle are worked out for (the directory sends it).
	args: { query: v.string(), archived: v.boolean(), today: v.optional(v.string()), filters: v.optional(directoryFiltersValidator), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		openCustomerSection(ctx.staff, 'directory');
		// eslint-disable-next-line convex-queries/no-clock -- for a caller that sends no day; the directory sends it
		const today = args.today ?? resortTodayIso();
		if (!isCalendarDate(today)) throw new ConvexError('Invalid date');
		// Manual Previous/Next paging: an end cursor or row budget could stretch a page past 50 rows.
		const { numItems, cursor } = args.paginationOpts;
		const lens = staffCustomerLens(ctx.staff);
		const reach = onlyToday(ctx.staff);
		if (reach && (args.archived || hasFilters(args.filters))) return { page: [], isDone: true, continueCursor: '' };
		if (hasFilters(args.filters)) {
			pageSize(numItems);
			return await filteredDirectoryPage(ctx, { scope: args.archived ? 'archived' : 'all', filters: args.filters, today, lens, vip: false, query: args.query, paginationOpts: { numItems, cursor } });
		}
		const result = reach ? await todayPage(ctx, ctx.staff, args.query, { numItems, cursor }) : await findCustomers(ctx, args.query, args.archived, { numItems, cursor });
		const read = new Map(result.page.map(customer => [customer._id, customer]));
		const page = await directoryRows(ctx, [...read.keys()], today, lens, { vip: false, read: { customer: async id => read.get(id) ?? null, metrics: id => valueRow(ctx, id) } });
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
export const customerMoney = deskCustomerQuery({
	capability: 'customers',
	permission: 'money',
	args: { customerId: v.id('customers') },
	handler: async (ctx, { customerId }) => {
		await openCustomer(ctx, ctx.staff, 'money', customerId);
		const orders = (status: 'paid' | 'void' | 'draft', limit: number) => ctx.db.query('orders')
			.withIndex('by_customerId_and_status_and_hasItems', q => q.eq('customerId', customerId).eq('status', status).eq('hasItems', true)).order('desc').take(limit + 1);
		// A person's list never opens another branch's sales. Owners, who had this page before, work at every branch.
		const ofMyBranches = (rows: Doc<'orders'>[]) => rows.filter(order => canAccessCheckoutOrderBranch(ctx.staff, order));
		const [paid, voided, open, merging] = await Promise.all([
			orders('paid', MONEY_ORDER_LIMIT).then(ofMyBranches),
			orders('void', MONEY_ORDER_LIMIT).then(ofMyBranches),
			orders('draft', OPEN_BILLS_LIMIT).then(ofMyBranches),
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
export const customerOpenBills = deskCustomerQuery({
	capability: 'customers',
	permission: 'money',
	args: { customerId: v.id('customers'), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		await openCustomer(ctx, ctx.staff, 'due', args.customerId);
		pageSize(args.paginationOpts.numItems);
		const result = await ctx.db.query('orders')
			.withIndex('by_customerId_and_status_and_hasItems', q => q.eq('customerId', args.customerId).eq('status', 'draft').eq('hasItems', true))
			.order('desc').paginate(cappedPage(args.paginationOpts, OPEN_BILLS_LIMIT));
		return { ...result, page: result.page.filter(order => canAccessCheckoutOrderBranch(ctx.staff, order)).map(order => ({ _id: order._id, title: orderTitle(order.orderNumber), total: order.total, currency: order.currency, updatedAt: order.updatedAt })) };
	}
});

const refusalText = ({ data }: ConvexError<Value>) => data && typeof data === 'object' && 'message' in data ? String(data.message) : String(data);

/** Checkout's ?customer= payer before the sale's first item: their name, or why they can't be linked. */
export const payerPreview = deskCustomerQuery({
	capability: 'checkout',
	permission: 'money',
	args: { customerId: v.string() },
	handler: async (ctx, args) => {
		const id = ctx.db.normalizeId('customers', args.customerId);
		try {
			if (id) await requireReach(ctx, ctx.staff, id, { created: true });
			const customer = assertCustomerCanLink(id ? await ctx.db.get(id) : null);
			return { customerId: customer._id, name: customer.name, problem: null };
		} catch (error) {
			return { customerId: null, name: null, problem: error instanceof ConvexError ? refusalText(error) : 'Customer not found' };
		}
	}
});

/** Existing customers with this phone (any stored form) or email, active or archived, masked, for New customer. */
export const contactMatches = deskCustomerQuery({
	capability: 'customers',
	permission: 'book',
	args: { phone: v.string(), email: v.string() },
	handler: async (ctx, args) => {
		openCustomerSection(ctx.staff, 'edit');
		const email = args.email.trim().toLowerCase();
		const reads = [
			...phoneLookupDigits(args.phone).map(digits => ctx.db.query('customers').withIndex('by_phoneDigits_and_archivedAt', q => q.eq('phoneDigits', digits)).take(CONTACT_MATCHES)),
			...(/.+@.+/.test(email) ? [ctx.db.query('customers').withIndex('by_emailNormalized_and_archivedAt', q => q.eq('emailNormalized', email)).take(CONTACT_MATCHES)] : [])
		];
		const found = new Map<Id<'customers'>, Doc<'customers'>>();
		for (const customer of (await Promise.all(reads)).flat()) found.set(customer._id, customer);
		const shown = await withinReach(ctx, ctx.staff, [...found.values()], customer => customer.mergedInto ?? customer._id);
		return await Promise.all(shown.slice(0, CONTACT_MATCHES).map(async customer => ({
			_id: customer._id, name: customer.name, contact: maskContact(customer.phone, customer.email), archived: Boolean(customer.archivedAt), mergedInto: customer.mergedInto ?? null,
			// Whether a merged profile's kept customer is archived (linking it would be refused).
			keptArchived: customer.mergedInto ? Boolean((await ctx.db.get(customer.mergedInto))?.archivedAt) : false
		})));
	}
});

/**
 * The directory's search (findCustomers) for Checkout's and the attendee picker: a whole phone or email,
 * a phone's last 4–6 digits, or name words. Active profiles only; same-name results are listed separately.
 * Contacts are masked as in browseCustomers. One row past SEARCH_LIMIT means there are more.
 */
export const searchCustomers = deskCustomerQuery({
  capability: 'checkout',
	permission: 'money',
	args: { query: v.string() },
	handler: async (ctx, args) => {
		const raw = args.query.trim();
		if (raw.length < 2) return [];
		// A cashier's "4821" matches everyone sharing those digits, so it shows none of their contacts.
		const masked = ctx.staff.role === 'cashier' && phoneEndingQuery(raw) !== null || !await showsContacts(ctx, ctx.staff);
		// One shape either way: without this the masked card's `contact` drops out of the returned type.
		const card: (customer: Doc<'customers'>) => ReturnType<typeof customerCard> & { contact?: ReturnType<typeof maskContact> } = masked ? maskedCustomerCard : customerCard;
		const read = SEARCH_LIMIT + 1;
		if (onlyToday(ctx.staff)) return (await findToday(ctx, ctx.staff, raw)).customers.slice(0, read).map(card);
		const [hits, named] = await Promise.all([
			findCustomers(ctx, raw, false, { numItems: read, cursor: null }),
			// The name is always asked as well: a half-typed email or "Lee 2024" still finds the guest by name.
			ctx.db.query('customers').withSearchIndex('search_name', q => q.search('name', raw).eq('archivedAt', undefined)).take(read)
		]);
		const found = [...new Map([...hits.page, ...named].map(c => [c._id, c])).values()];
		return (await withoutErasing(ctx, found, c => c._id)).filter(c => !c.mergedInto).slice(0, read).map(card);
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
export const customerQuickView = deskCustomerQuery({
	capability: 'checkout',
	permission: 'money',
	// The client date refreshes the subscription at midnight. Only the server clock decides what is visible.
	args: { customerId: v.id('customers'), today: v.string() },
	returns: quickViewValidator,
	handler: async (ctx, args) => {
		openCustomerSection(ctx.staff, 'quickView');
		if (!isCalendarDate(args.today)) throw new ConvexError('Invalid date');
		await requireReach(ctx, ctx.staff, args.customerId, { created: true });
		const customer = await ctx.db.get(args.customerId);
		if (!customer) return null;
		// eslint-disable-next-line convex-queries/no-clock -- access: the server's day decides what may be shown; `today` only asks again
		const now = Date.now();
		return await readQuickView(ctx, customer, ctx.staff, staffCustomerLens(ctx.staff), resortTodayIso(now), now);
	}
});

/**
 * A profile, with its merge progress. Orders page separately (listCustomerOrders). For someone with
 * their own list: the contact only with `book`, the notes with `book` or `care`, and no merge record
 * (it holds the other profile's details). Someone who works only at another branch: no contact, no notes, with a list or without.
 */
export const getCustomer = deskCustomerQuery({
	capability: 'operations',
	permission: 'any',
	// A string, so a profile URL holding some other id reads as "not found" instead of failing validation.
	args: { customerId: v.string() },
	handler: async (ctx, args) => {
		const id = ctx.db.normalizeId('customers', args.customerId);
		const found = id ? await ctx.db.get(id) : null;
		// Someone being erased is gone for everyone; with their own list, "no such customer" and "not open to you" are one answer.
		const customer = found && (await erasingProfiles(ctx, [found._id])).size ? null : found;
		if (!customer) return hasOwnList(ctx.staff) ? refuseCustomer() : null;
		if (hasOwnList(ctx.staff)) {
			await requireReach(ctx, ctx.staff, customer._id);
			const { contact } = staffCustomerLens(ctx.staff);
			const card = contact ? customerCard(customer) : maskedCustomerCard(customer);
			return { ...card, notes: contact || canCustomer(ctx.staff, 'care') && await worksAtResort(ctx, ctx.staff) ? customer.notes : undefined, mergeProgress: null };
		}
		if (!await seesContacts(ctx, ctx.staff)) return { ...maskedCustomerCard(customer), notes: undefined, mergeProgress: null };
		const job = await ctx.db.query('customerMergeJobs').withIndex('by_sourceId', q => q.eq('sourceId', customer._id)).unique();
		return {
			...customerCard(customer),
			notes: customer.notes,
			// Stays are Customers data: staff without company scope don't see how many moved.
			mergeProgress: canSeeCustomerStays(ctx.staff) ? job : withoutStayCounts(job)
		};
	}
});

export const listCustomerOrders = deskCustomerQuery({
	capability: 'operations',
	permission: 'money',
	args: { customerId: v.id('customers'), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		pageSize(args.paginationOpts.numItems);
		const actor = ctx.staff;
		if (hasOwnList(actor)) await openCustomer(ctx, actor, 'money', args.customerId);
		const result = await ctx.db.query('orders').withIndex('by_customerId_and_updatedAt', q => q.eq('customerId', args.customerId)).order('desc').paginate(cappedPage(args.paginationOpts, ORDERS_PAGE_MAX));
		const page = [];
		for (const order of result.page) {
			if (hasOwnList(actor) && !canAccessCheckoutOrderBranch(actor, order)) continue;
			// Checkout's orders-list amounts; the Money card is the one net-spend figure.
			const refundedAmountSatang = await orderRefundTotal(ctx, order._id);
			const refundAmounts: { refundedAmountSatang?: number } = { refundedAmountSatang };
			page.push({ _id: order._id, canOpen: canAccessCheckoutOrderBranch(actor, order) && canReadCheckoutOrder(actor, order), title: orderTitle(order.orderNumber), state: orderState(order), empty: order.status === 'draft' && !order.hasItems, total: Math.max(0, roundMoney(order.total - refundedAmountSatang)), ...refundAmounts, currency: order.currency });
		}
		return { ...result, page };
	}
});

/** Dedicated reader avoids depending on regenerated shared api types. Only customer business history. */
export const customerHistory = deskCustomerQuery({
	capability: 'operations',
	permission: 'book',
	args: { customerId: v.id('customers'), paginationOpts: paginationOptsValidator },
	handler: async (ctx, args) => {
		pageSize(args.paginationOpts.numItems);
		if (hasOwnList(ctx.staff)) openCustomerSection(ctx.staff, 'edit');
		await requireReach(ctx, ctx.staff, args.customerId);
		const result = await ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'customer').eq('entityId', args.customerId)).order('desc').paginate(args.paginationOpts);
		if (hasOwnList(ctx.staff)) return { ...result, page: result.page.map(withoutMergeDetails) };
		const contacts = await seesContacts(ctx, ctx.staff);
		const stays = canSeeCustomerStays(ctx.staff);
		// Tags are Customers data too: a manager without company scope sees that a tag changed, not which.
		const tags = canSeeCustomerTags(ctx.staff);
		if (stays && tags) return result;
		return { ...result, page: result.page.map(row => {
			const seen = contacts ? row : withoutContacts(row);
			const shown = tags ? seen : withoutTagNames(seen);
			return stays ? shown : { ...shown, before: withoutStayCounts(shown.before), after: withoutStayCounts(shown.after) };
		}) };
	}
});

/** New customer, at the till or from the customers list. The profile's notes need the right to edit it. */
export const createCustomer = deskCustomerMutation({
  capability: 'checkout',
	permission: ['book', 'money'],
	args: customerInput,
	handler: async (ctx, args) => {
		const admin = ctx.staff;
		if ((hasOwnList(admin) ? !staffCustomerLens(admin).edit : admin.role === 'cashier') && args.notes?.trim()) refuse('not_authorized', 'Not authorized');
		return await createCustomerRecord(ctx, args, admin.email);
	}
});

/**
 * Edits the profile. Paid receipts keep the details they were issued with (orders.customerSnapshot).
 * The customer revision changes without traversing orders. Settlement checks the exact revision
 * reviewed by the cashier, so unseen profile edits require renewed review.
 */
export const updateCustomer = deskCustomerMutation({
	capability: 'operations',
	permission: 'book',
	args: { customerId: v.id('customers'), expectedRevision: v.optional(v.number()), ...customerInput },
	handler: async (ctx, { customerId, expectedRevision, ...input }) => {
		// The sign-in's own spelling, as this history has always named its actor.
		const admin = { email: (await ctx.auth.getUserIdentity())?.email ?? ctx.staff.email };
		if (hasOwnList(ctx.staff)) await openCustomer(ctx, ctx.staff, 'edit', customerId);
		// They see no phone or email to keep, so saving would wipe both.
		else if (!await seesContacts(ctx, ctx.staff)) refuse('not_authorized', 'Only the resort can change this customer. Ask someone who works there.');
		const customer = await ctx.db.get(customerId);
		if (!customer) throw new ConvexError('Customer not found');
		await updateCustomerRecord(ctx, customer, expectedRevision, input, admin.email);
	}
});

export const setCustomerArchived = adminMutation({
	args: { customerId: v.id('customers'), archived: v.boolean(), expectedRevision: v.number() },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		if (hasOwnList(ctx.operationsAccess)) await openCustomer(ctx, ctx.operationsAccess, 'edit', args.customerId);
		const customer = await ctx.db.get(args.customerId);
		if (!customer) throw new ConvexError('Customer not found');
		if (customer.mergedInto) throw new ConvexError('Merged profiles cannot be restored. Open the kept customer.');
		if (customer.erasedAt !== undefined) throw new ConvexError('An erased customer can’t be restored.');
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
        requireNoOwnList(ctx.operationsAccess);
        const job = await ctx.db.query('customerMergeJobs').withIndex('by_sourceId', q => q.eq('sourceId', sourceId)).unique();
        if (!job) throw new ConvexError('No merge to resume');
        await requireStayMergeAccess(ctx, sourceId);
        await prepareCareMerge(ctx, sourceId, job.destinationId);
        await moveMergeBatch(ctx, job._id);
        const after = await ctx.db.get(job._id);
        return { stopped: after?.stopped ? mergeStoppedMessage(after.stopped) : null };
    }
});

export const mergeCustomers = adminMutation({
    args: mergeInput,
    handler: async (ctx, args) => {
        await prepareCareMerge(ctx, args.sourceId, args.destinationId);
        return await mergeCustomerRecords(ctx, args);
    }
});
