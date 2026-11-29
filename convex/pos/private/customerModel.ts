import type { PaginationOptions } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import { customerPhoneError, looksLikePhone, phoneLookupDigits } from '../../shared/phone';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import { type MutationCtx, type QueryCtx, requireAdmin, requireStaff } from '../../auth/model';
import { appendRecordHistory } from '../../settings/model';
import { moveGuestLinks } from '../../bookings/model';
import { assertValidEmail } from '../../shared/validation';
import { roundMoney } from '../../shared/money';
import { projectTender } from '../../shared/tenderProjection';
import { canSeeCustomerStays, pageSize } from './customerAccess';

/**
 * Reusable customer profiles for orders (admin only). An order links to a customer by id;
 * customers are never created, matched or merged from a name, so namesakes stay distinct and a
 * booking's guest is not assumed to be the payer.
 */

export const SEARCH_LIMIT = 20;

export const NAME_MAX = 120;

export const PHONE_MAX = 40;

export const EMAIL_MAX = 200;

export const NOTES_MAX = 1000;

// Checkout sends the revision captured when payment review opens; settlement validates it atomically.
export const CUSTOMER_POS_INTEGRATION_ENABLED = true;

/** Links a checked customer to an editable order as its payer, with the same revision bump and audit row as linkCustomer. */
export async function linkOrderCustomer(ctx: MutationCtx, order: Doc<'orders'>, customer: Doc<'customers'>, actor: string) {
	if (order.customerId === customer._id) return order;
	const now = Date.now();
	await ctx.db.patch(order._id, { customerId: customer._id, revision: order.revision + 1, updatedAt: now });
	await ctx.db.insert('orderAudit', { orderId: order._id, at: now, actor, kind: 'customer_linked', customerId: customer._id, note: customer.name });
	return { ...order, customerId: customer._id, revision: order.revision + 1, updatedAt: now };
}

/** Call in settleOrder after payment replay handling and before any writes; see delivery contract. */
export function assertCustomerReviewed(customer: Doc<'customers'> | null, expectedRevision: number | undefined) {
	if (!customer) throw new ConvexError('The linked customer no longer exists. Link another customer or remove the link.');
	if (customer.mergedInto) throw new ConvexError('The linked customer was merged. Reopen this order and review its customer.');
	if (expectedRevision !== (customer.revision ?? 0)) throw new ConvexError('The customer changed. Review the customer and pay again.');
}

export const customerInput = {
	name: v.string(),
	phone: v.optional(v.string()),
	email: v.optional(v.string()),
	notes: v.optional(v.string())
};

export function text(value: string | undefined, label: string, max: number) {
	const trimmed = value?.trim();
	if (trimmed && trimmed.length > max) throw new ConvexError(`${label} must be at most ${max} characters`);
	return trimmed || undefined;
}

/** Trims and validates a profile, with its exact-lookup fields. */
export function cleanCustomer(input: { name: string; phone?: string; email?: string; notes?: string }, previousPhone?: string) {
	const name = text(input.name, 'Name', NAME_MAX);
	if (!name) throw new ConvexError('Enter the customer name');
	const phone = text(input.phone, 'Phone', PHONE_MAX);
	// Unrelated edits must still work for profiles saved before phone validation existed.
	const phoneError = phone !== previousPhone?.trim() ? customerPhoneError(phone) : undefined;
	if (phoneError) throw new ConvexError(phoneError);
	const email = text(input.email, 'Email', EMAIL_MAX);
	if (email) assertValidEmail(email);
	return {
		name,
		phone,
		phoneDigits: phone?.replace(/\D/g, '') || undefined,
		email,
		emailNormalized: email?.toLowerCase(),
		notes: text(input.notes, 'Notes', NOTES_MAX)
	};
}

export function customerCard(customer: Doc<'customers'>) {
	return { _id: customer._id, name: customer.name, phone: customer.phone, email: customer.email,
		revision: customer.revision ?? 0, archivedAt: customer.archivedAt, mergedInto: customer.mergedInto };
}

/**
 * Active or archived customers for a search, newest first: all of them for an empty search, exact
 * phone or email matches, or name matches. Archive state is part of each index range, except for
 * archived name matches: the search index filters only on equal values, so that page is filtered
 * after reading and can be empty while `isDone` is false.
 */
export async function findCustomers(ctx: QueryCtx, query: string, archived: boolean, paginationOpts: PaginationOptions) {
	pageSize(paginationOpts.numItems);
	const raw = query.trim();
	if (raw.length > 200) throw new ConvexError('Search must be at most 200 characters');
	const customers = ctx.db.query('customers');
	if (raw.length < 2) {
		return await customers.withIndex('by_archivedAt', q => archived ? q.gt('archivedAt', 0) : q.eq('archivedAt', undefined)).order('desc').paginate(paginationOpts);
	}
	const digits = raw.replace(/\D/g, '');
	if (raw.includes('@')) {
		return await customers.withIndex('by_emailNormalized_and_archivedAt', q => {
			const email = q.eq('emailNormalized', raw.toLowerCase());
			return archived ? email.gt('archivedAt', 0) : email.eq('archivedAt', undefined);
		}).order('desc').paginate(paginationOpts);
	}
	if (looksLikePhone(raw) && digits.length >= 4) {
		// A phone can be stored in more than one digit form, so this is one bounded page of exact matches.
		const forms = await Promise.all(phoneLookupDigits(raw).map(form => customers.withIndex('by_phoneDigits_and_archivedAt', q => {
			const phone = q.eq('phoneDigits', form);
			return archived ? phone.gt('archivedAt', 0) : phone.eq('archivedAt', undefined);
		}).order('desc').take(paginationOpts.numItems)));
		const matches = [...new Map(forms.flat().map(customer => [customer._id, customer])).values()].sort((a, b) => b._creationTime - a._creationTime);
		return { page: matches.slice(0, paginationOpts.numItems), isDone: true, continueCursor: '' };
	}
	if (!archived) return await customers.withSearchIndex('search_name', q => q.search('name', raw).eq('archivedAt', undefined)).paginate(paginationOpts);
	const result = await customers.withSearchIndex('search_name', q => q.search('name', raw)).paginate(paginationOpts);
	return { ...result, page: result.page.filter(customer => customer.archivedAt !== undefined) };
}

/** Rows read per record type for one order's money; more marks the total partial. */
const NET_ROWS = 20;

/**
 * One paid order's money in, minus money out, by the marketing report's rule for orders
 * (marketing/reportRead.ts `order`, shared projectTender): voucher tenders and the stay share the
 * booking ledger owns are not counted, and mirrored refund rows count once.
 */
export async function orderNetPaid(ctx: QueryCtx, order: Doc<'orders'>) {
	let complete = true;
	// Any capped read that hits its cap (payments, stay payments or a refund record type) marks the net partial.
	const capped = async <T>(rows: Promise<T[]>) => {
		const read = await rows;
		if (read.length > NET_ROWS) complete = false;
		return read.slice(0, NET_ROWS);
	};
	const [tenders, stayRows, receiptRefunds, posRefunds] = await Promise.all([
		order.amendedTenders ? Promise.resolve([]) : capped(ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(NET_ROWS + 1)),
		capped(ctx.db.query('bookingPayments').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(NET_ROWS + 1)),
		capped(ctx.db.query('appointmentRefunds').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(NET_ROWS + 1)),
		capped(ctx.db.query('orderRefunds').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(NET_ROWS + 1)),
	]);
	// An old order that kept its stay money (no stay payment row) also takes the refunds of that money.
	const stayRefunds = stayRows.length ? [] : (await capped(ctx.db.query('bookingRefunds').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(NET_ROWS + 1))).filter(row => !row.paymentId);
	const { collected, refunded } = projectTender({
		payments: (order.amendedTenders ?? tenders).map(payment => ({ ...payment, date: 0 })),
		stayPayments: stayRows.filter(payment => payment.status === 'recorded' && payment.origin === 'pos').map(payment => ({ ...payment, date: 0 })),
		refunds: [...receiptRefunds, ...stayRefunds, ...posRefunds].map(refund => ({ ...refund, date: 0 })),
		recordedPayoutTotal: order.returnedTotal,
	});
	return { amount: roundMoney(collected - refunded), complete };
}

export function customerValues(customer: { name: string; phone?: string; email?: string; notes?: string }) {
	return { name: customer.name, phone: customer.phone, email: customer.email, notes: customer.notes };
}

export function expectRevision(customer: Doc<'customers'>, expectedRevision: number | undefined) {
	// Optional only for existing API callers. The production editor always sends its loaded revision.
	if (expectedRevision !== undefined && expectedRevision !== (customer.revision ?? 0)) throw new ConvexError('This customer changed. Go back and reopen the profile before saving.');
}

/**
 * Starting or resuming a merge whose source still has linked stays moves Customers data (staff
 * links included), so it needs company-wide staff with the customers capability; Checkout's other
 * merges keep their owner/manager access.
 */
export async function requireStayMergeAccess(ctx: MutationCtx, sourceId: Id<'customers'>) {
    const stay = await ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', sourceId)).first();
    if (!stay) return;
    if (!canSeeCustomerStays(await requireStaff(ctx, 'customers'))) throw new ConvexError('This profile has linked stays. Only company-wide staff can merge it until stays carry a branch.');
}

/** The shrinking source index is the durable work queue: no mutable-index cursor can skip a row. */
export const MERGE_BATCH = 100;

export const mergeInput = { sourceId: v.id('customers'), destinationId: v.id('customers'), sourceRevision: v.number(), destinationRevision: v.number(), reason: v.string(), idempotencyKey: v.string() };

/**
 * One bounded merge batch: up to 100 orders, then (once no orders are left) up to 100 stays
 * (bookings.customerId). Each order and stay is on exactly one customer at any moment, so totals and
 * stay lists never count one twice or lose it while the merge runs.
 */
export async function moveMergeBatch(ctx: MutationCtx, jobId: Id<'customerMergeJobs'>) {
    const job = await ctx.db.get(jobId);
    if (!job || job.status === 'completed') return;
    const source = await ctx.db.get(job.sourceId);
    const destination = await ctx.db.get(job.destinationId);
    // Archiving a merge's kept customer is refused while it runs (setCustomerArchived); these guards
    // only stop a batch if one somehow is, or the profiles changed, rather than moving anything.
    // The reason is kept on the job, so its progress says so and Resume can try again.
    const stopped = !source || source.mergedInto !== job.destinationId || !destination || destination.mergedInto ? 'identities_changed' as const
        : destination.archivedAt ? 'kept_archived' as const : undefined;
    if (stopped) {
        if (job.stopped !== stopped) await ctx.db.patch(jobId, { stopped, updatedAt: Date.now() });
        return;
    }
    const orders = await ctx.db.query('orders').withIndex('by_customerId_and_updatedAt', q => q.eq('customerId', job.sourceId)).take(MERGE_BATCH + 1);
    for (const order of orders.slice(0, MERGE_BATCH)) {
        await ctx.db.patch(order._id, { customerId: job.destinationId, ...(order.status === 'draft' ? { revision: order.revision + 1 } : {}) });
        await appendRecordHistory(ctx, { entityType: 'order', entityId: order._id, actor: job.actor, kind: 'customer_merged', reason: job.reason, before: { customerId: job.sourceId }, after: { customerId: job.destinationId } });
    }
    const movedOrders = job.movedOrders + Math.min(orders.length, MERGE_BATCH);
    const ordersDone = orders.length <= MERGE_BATCH;
    const stays = ordersDone ? await moveGuestLinks(ctx, job, MERGE_BATCH) : { moved: 0, done: false };
    const movedBookings = (job.movedBookings ?? 0) + stays.moved;
    const completed = ordersDone && stays.done;
    await ctx.db.patch(jobId, { movedOrders, movedBookings, stopped: undefined, status: completed ? 'completed' : 'running', updatedAt: Date.now(), ...(completed ? { completedAt: Date.now() } : {}) });
    if (completed) {
        for (const entityId of [job.sourceId, job.destinationId]) await appendRecordHistory(ctx, { entityType: 'customer', entityId, actor: job.actor, kind: 'merged', reason: job.reason, before: job.before, after: { sourceId: job.sourceId, destinationId: job.destinationId, movedOrders, movedBookings } });
    } else {
        await ctx.scheduler.runAfter(0, internal.pos.customers.continueMerge, { jobId });
    }
}

export async function mergeCustomerRecords(ctx: MutationCtx, args: {
    sourceId: Id<'customers'>; destinationId: Id<'customers'>; sourceRevision: number; destinationRevision: number; reason: string; idempotencyKey: string;
}) {
    const admin = await requireAdmin(ctx);
    if (args.sourceId === args.destinationId) throw new ConvexError('Choose two different customers');
    const reason = args.reason.trim();
    if (!reason || reason.length > 1000) throw new ConvexError('Enter a merge reason (at most 1000 characters)');
    if (args.idempotencyKey.length < 8 || args.idempotencyKey.length > 100) throw new ConvexError('Invalid merge attempt');
    const source = await ctx.db.get(args.sourceId);
    const destination = await ctx.db.get(args.destinationId);
    if (!source || !destination) throw new ConvexError('Customer not found');
    if (source.mergedInto === destination._id && source.mergeKey === args.idempotencyKey) {
        if (source.mergeReason !== reason) throw new ConvexError('This merge attempt was already used with a different reason');
        // Replay never writes another start/completion event. Explicit resume can recover a failed scheduled run.
        return { replayed: true, destinationId: destination._id };
    }
    if (source.mergedInto || destination.mergedInto) throw new ConvexError('A selected customer has already been merged. Reopen both profiles.');
    if (destination.archivedAt) throw new ConvexError('Restore the kept customer before merging');
    expectRevision(source, args.sourceRevision);
    expectRevision(destination, args.destinationRevision);
    await requireStayMergeAccess(ctx, source._id);
    // A destination may accept concurrent merges, but cannot itself move until all inbound work ends.
    const incoming = await ctx.db.query('customerMergeJobs').withIndex('by_destinationId_and_status', q => q.eq('destinationId', source._id).eq('status', 'running')).first();
    if (incoming) throw new ConvexError('Finish the in-progress merge into this customer before moving it into another profile.');
    const now = Date.now();
    const before = { sourceId: source._id, destinationId: destination._id, source: customerValues(source), destination: customerValues(destination) };
    // Freeze before moving any references. Concurrent links/payment must observe this revision or conflict.
    await ctx.db.patch(source._id, { mergedInto: destination._id, mergedAt: now, mergeKey: args.idempotencyKey, mergeReason: reason, archivedAt: source.archivedAt ?? now, revision: (source.revision ?? 0) + 1, updatedAt: now });
    await ctx.db.patch(destination._id, { revision: (destination.revision ?? 0) + 1, updatedAt: now });
    const jobId = await ctx.db.insert('customerMergeJobs', { sourceId: source._id, destinationId: destination._id, reason, actor: admin.email, status: 'running', movedOrders: 0, movedBookings: 0, before, createdAt: now, updatedAt: now });
    for (const entityId of [source._id, destination._id]) await appendRecordHistory(ctx, { entityType: 'customer', entityId, actor: admin.email, kind: 'merge_started', reason, before, after: { sourceId: source._id, destinationId: destination._id } });
    await moveMergeBatch(ctx, jobId);
    return { replayed: false, destinationId: destination._id };
}
