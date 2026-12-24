import { mergeGuestBinding } from './guestIdentity';
import type { PaginationOptions } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import { customerPhoneError, looksLikePhone, maskContact, phoneEndingQuery, phoneLast4, phoneLookupDigits } from '../../shared/phone';
import { stream } from 'convex-helpers/server/stream';
import schema from '../../schema';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import { type MutationCtx, type QueryCtx, requireAdmin, requireStaff } from '../../auth/model';
import { moveGuestLinks } from '../../bookings/model';
import { assertValidEmail } from '../../shared/validation';
import { canSeeCustomerStays, canSeeCustomerTags, pageSize } from './customerAccess';
import { markCustomerValueStale, mergeCustomerValue } from './customerValueQueue';
import { markChaseStale } from './customerChaseQueue';
import { scheduleCustomerPoints } from './loyaltyQueue';
import { moveFollowUps, removeChaseRow } from './followUpModel';
import { moveConsent } from './consentModel';
import { CREDIT_MERGE_BATCH, moveCredit } from './customerCredit';
import { MEMBERSHIP_MERGE_BATCH, moveMemberships } from './membershipModel';
import { moveTags } from './customerTagModel';
import { appendRecordHistory } from '../../audit/model';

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

/** Links a checked customer to an editable order as its payer, with the same revision bump and audit row as linkCustomer. */
export async function linkOrderCustomer(ctx: MutationCtx, order: Doc<'orders'>, customer: Doc<'customers'>, actor: string) {
	if (order.customerId === customer._id) return order;
	const now = Date.now();
	await ctx.db.patch(order._id, { customerId: customer._id, revision: order.revision + 1, updatedAt: now });
	await ctx.db.insert('orderAudit', { orderId: order._id, at: now, actor, kind: 'customer_linked', customerId: customer._id, note: customer.name });
	// The old payer was marked by editableOrder, which every caller passes through first: only the new one here.
	await markChaseStale(ctx, [customer._id]);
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
	const phoneDigits = phone?.replace(/\D/g, '') || undefined;
	return {
		name,
		phone,
		phoneDigits,
		// The only writer of phoneDigits, so the ending always matches it (Customers redesign PR 3).
		phoneLast4: phoneLast4(phoneDigits),
		email,
		emailNormalized: email?.toLowerCase(),
		notes: text(input.notes, 'Notes', NOTES_MAX)
	};
}

export function customerCard(customer: Doc<'customers'>) {
	return { _id: customer._id, name: customer.name, phone: customer.phone, email: customer.email,
		revision: customer.revision ?? 0, archivedAt: customer.archivedAt, mergedInto: customer.mergedInto };
}

/** A card with the contact masked as the directory shows it (shared/phone maskContact): no full phone or email. */
export function maskedCustomerCard(customer: Doc<'customers'>) {
	return { ...customerCard(customer), phone: undefined, email: undefined, contact: maskContact(customer.phone, customer.email) };
}

/** Rows a 5- or 6-digit ending may read past for one page (customers sharing the last 4 digits). */
export const ENDING_SCAN = 200;

/**
 * Customers whose phone ends in 4–6 typed digits: the last 4 are one index range (customers.phoneLast4);
 * a longer ending is then checked against the stored digits, within ENDING_SCAN rows a page.
 */
async function customersByEnding(ctx: QueryCtx, ending: string, archived: boolean, paginationOpts: PaginationOptions) {
	if (ending.length === 4) {
		return await ctx.db.query('customers').withIndex('by_phoneLast4_and_archivedAt', q => {
			const last4 = q.eq('phoneLast4', ending);
			return archived ? last4.gt('archivedAt', 0) : last4.eq('archivedAt', undefined);
		}).order('desc').paginate(paginationOpts);
	}
	const result = await stream(ctx.db, schema).query('customers').withIndex('by_phoneLast4_and_archivedAt', q => {
		const last4 = q.eq('phoneLast4', ending.slice(-4));
		return archived ? last4.gt('archivedAt', 0) : last4.eq('archivedAt', undefined);
	}).order('desc').filterWith(async customer => Boolean(customer.phoneDigits?.endsWith(ending)))
		// endCursor keeps a reactive page's range fixed (usePaginatedQuery); splitCursor and pageStatus let it split a page that hit the row limit.
		.paginate({ numItems: paginationOpts.numItems, cursor: paginationOpts.cursor, endCursor: paginationOpts.endCursor, maximumRowsRead: ENDING_SCAN });
	return { page: result.page, isDone: result.isDone, continueCursor: result.continueCursor, splitCursor: result.splitCursor, pageStatus: result.pageStatus };
}

/**
 * Active or archived customers for a search, newest first: all of them for an empty search, exact
 * phone or email matches, phone endings (4–6 digits), or name matches. Archive state is part of each
 * index range, except for archived name matches: the search index filters only on equal values, so
 * that page is filtered after reading and can be empty while `isDone` is false.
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
	// "4821": the phone's last digits. Profiles saved before phoneLast4 are found once the fill job ran.
	const ending = phoneEndingQuery(raw);
	if (ending) return await customersByEnding(ctx, ending, archived, paginationOpts);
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

export function customerValues(customer: { name: string; phone?: string; email?: string; notes?: string }) {
	return { name: customer.name, phone: customer.phone, email: customer.email, notes: customer.notes };
}

export function expectRevision(customer: Doc<'customers'>, expectedRevision: number | undefined) {
	// Optional only for existing API callers. The production editor always sends its loaded revision.
	if (expectedRevision !== undefined && expectedRevision !== (customer.revision ?? 0)) throw new ConvexError('This customer changed. Go back and reopen the profile before saving.');
}

/** One refusal for every protected kind, so staff without access can't tell which the profile holds. */
const MERGE_ALIAS_ACCESS_LIMIT = 100;

export const MERGE_NEEDS_OWNER = 'This merge needs an owner.';

/**
 * Merging a profile that holds Customers data moves it,
 * so it needs the same access as reading it: company-wide staff with Customers. Their access is
 * checked first: they never look at which data the profile holds; anyone else gets one refusal
 * whatever kind is present. Checkout's other merges keep their owner/manager access.
 */
export async function requireStayMergeAccess(ctx: MutationCtx, sourceId: Id<'customers'>) {
    const staff = await requireStaff(ctx, 'operations');
    if (canSeeCustomerStays(staff)) return;
    // Tags move for whoever may see them (the lens's tagsView: every desk role since PR 6). Their
    // tags_not_moved history names tags, which such a viewer may read.
    const tagsMove = canSeeCustomerTags(staff);
    const [stay, service, points, consent, credit, source, membership, account, preferences, dataRequest, tag] = await Promise.all([
        ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', sourceId)).first(),
        ctx.db.query('appointments').withIndex('by_attendeeId_and_start', q => q.eq('attendeeId', sourceId)).first(),
        ctx.db.query('pointsHoldings').withIndex('by_customerId', q => q.eq('customerId', sourceId)).first(),
        ctx.db.query('customerConsents').withIndex('by_customerId_and_at', q => q.eq('customerId', sourceId)).first(),
        // A credit account, emptied or not, moves with the merge (Phase 4c): the same access as adjusting it.
        ctx.db.query('vouchers').withIndex('by_customerId_and_sourceKind_and_branchId', q => q.eq('customerId', sourceId).eq('source.kind', 'credit')).first(),
        ctx.db.get(sourceId),
        // A membership, current or past, moves with the merge (Phase 4d).
        ctx.db.query('customerMemberships').withIndex('by_customerId_and_endsOn', q => q.eq('customerId', sourceId)).first(),
        // Guest account sign-ins, stay preferences and deletion requests are company-wide Customers data.
        ctx.db.query('guestAccounts').withIndex('by_customerId', q => q.eq('customerId', sourceId)).first(),
        ctx.db.query('guestStayPreferences').withIndex('by_customerId', q => q.eq('customerId', sourceId)).first(),
        ctx.db.query('guestDataRequests').withIndex('by_customerId_and_requestedAt', q => q.eq('customerId', sourceId)).first(),
        // Tags need the same access as seeing them (the lens's tagsView): checked only for staff without it.
        tagsMove ? null : ctx.db.query('customerTagLinks').withIndex('by_customerId_and_tagId', q => q.eq('customerId', sourceId)).first(),
    ]);
    if (stay || service || points || consent || credit || membership || account || preferences || dataRequest || tag || source?.birthday || source?.anniversary) throw new ConvexError(MERGE_NEEDS_OWNER);
    // Appointment, preference and data-request ownership follow merged aliases without rewriting historical rows.
    // Check the same ownership chain before a branch-scoped merge can move it again.
    const owners = new Set([sourceId]);
    for (const owner of owners) {
        const limit = MERGE_ALIAS_ACCESS_LIMIT - owners.size;
        const aliases = await ctx.db.query('customers').withIndex('by_mergedInto', q => q.eq('mergedInto', owner)).take(limit + 1);
        if (aliases.length > limit) throw new ConvexError(MERGE_NEEDS_OWNER);
        for (const alias of aliases) {
            const [visit, holding, aliasPrefs, aliasRequest] = await Promise.all([
                ctx.db.query('appointments').withIndex('by_attendeeId_and_start', q => q.eq('attendeeId', alias._id)).first(),
                ctx.db.query('pointsHoldings').withIndex('by_customerId', q => q.eq('customerId', alias._id)).first(),
                ctx.db.query('guestStayPreferences').withIndex('by_customerId', q => q.eq('customerId', alias._id)).first(),
                ctx.db.query('guestDataRequests').withIndex('by_customerId_and_requestedAt', q => q.eq('customerId', alias._id)).first(),
            ]);
            if (visit || holding || aliasPrefs || aliasRequest) throw new ConvexError(MERGE_NEEDS_OWNER);
            owners.add(alias._id);
        }
    }
}

/** The shrinking source index is the durable work queue: no mutable-index cursor can skip a row. */
export const MERGE_BATCH = 100;

export const mergeInput = { sourceId: v.id('customers'), destinationId: v.id('customers'), sourceRevision: v.number(), destinationRevision: v.number(), reason: v.string(), idempotencyKey: v.string() };

type MergeJob = Doc<'customerMergeJobs'>;
type MergeStage = NonNullable<MergeJob['stage']>;

async function moveOrders(ctx: MutationCtx, job: MergeJob, limit: number) {
    const orders = await ctx.db.query('orders').withIndex('by_customerId_and_updatedAt', q => q.eq('customerId', job.sourceId)).take(limit + 1);
    for (const order of orders.slice(0, limit)) {
        await ctx.db.patch(order._id, { customerId: job.destinationId, ...(order.status === 'draft' ? { revision: order.revision + 1 } : {}) });
        await appendRecordHistory(ctx, { entityType: 'order', entityId: order._id, actor: job.actor, kind: 'customer_merged', reason: job.reason, before: { customerId: job.sourceId }, after: { customerId: job.destinationId } });
    }
    // The kept customer's value now includes these receipts (moved stays queue it through writeLink).
    if (orders.length) await markCustomerValueStale(ctx, [job.destinationId]);
    return { moved: Math.min(orders.length, limit), done: orders.length <= limit };
}

// A stage can resume against its shrinking source index. Short stages finish in one
// transaction; only a full batch needs another scheduled invocation.
const mergeStages = {
    orders: moveOrders,
    stays: moveGuestLinks,
    followUps: moveFollowUps,
    consent: moveConsent,
    credit: (ctx, job, remaining) => moveCredit(ctx, job, Math.min(remaining, CREDIT_MERGE_BATCH)),
    memberships: (ctx, job, remaining) => moveMemberships(ctx, job, Math.min(remaining, MEMBERSHIP_MERGE_BATCH)),
    // Customer tags (Customers redesign PR 2): joined to the kept customer's within its 20 cap.
    tags: moveTags,
} satisfies Record<MergeStage, (ctx: MutationCtx, job: MergeJob, remaining: number) => Promise<{ moved: number; done: boolean }>>;
const stageOrder = Object.keys(mergeStages) as MergeStage[];

/**
 * All stages share one transaction budget. Credit and memberships also retain their tighter
 * limits. At the exact boundary a zero-budget stage checks for one remaining source row,
 * so the job either finishes immediately or checkpoints the next nonempty stage.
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
    let movedOrders = job.movedOrders;
    let movedBookings = job.movedBookings ?? 0;
    let remaining = MERGE_BATCH;
    let cursor = stageOrder.indexOf(job.stage ?? 'orders');
    for (; cursor < stageOrder.length; cursor++) {
        const stage = stageOrder[cursor];
        const batch = await mergeStages[stage](ctx, job, remaining);
        remaining -= batch.moved;
        if (stage === 'orders') movedOrders += batch.moved;
        if (stage === 'stays') movedBookings += batch.moved;
        if (!batch.done) break;
    }
    const stage = stageOrder[cursor];
    const completed = cursor === stageOrder.length;
    await ctx.db.patch(jobId, { stage, movedOrders, movedBookings, stopped: undefined, status: completed ? 'completed' : 'running', updatedAt: Date.now(), ...(completed ? { completedAt: Date.now() } : {}) });
    if (completed) {
        // Outreach was held while records moved: work it out again against the final consent and stays.
        await markChaseStale(ctx, [job.destinationId]);
        // Points the merged profile holds, or its stays and visits still owe, move to the kept customer.
        await scheduleCustomerPoints(ctx, [job.sourceId, job.destinationId]);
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
    await mergeGuestBinding(ctx, source, destination);
    await ctx.db.patch(source._id, { mergedInto: destination._id, mergedAt: now, mergeKey: args.idempotencyKey, mergeReason: reason, archivedAt: source.archivedAt ?? now, revision: (source.revision ?? 0) + 1, updatedAt: now });
    // Occasions the kept customer doesn't have yet come from the merged profile (Phase 4b).
    const occasions = { ...(!destination.birthday && source.birthday ? { birthday: source.birthday } : {}), ...(!destination.anniversary && source.anniversary ? { anniversary: source.anniversary } : {}) };
    if (Object.keys(occasions).length) Object.assign(occasions, { occasionsRevision: (destination.occasionsRevision ?? 0) + 1 });
    await ctx.db.patch(destination._id, { ...occasions, revision: (destination.revision ?? 0) + 1, updatedAt: now });
    const jobId = await ctx.db.insert('customerMergeJobs', { sourceId: source._id, destinationId: destination._id, reason, actor: admin.email, status: 'running', stage: 'orders', movedOrders: 0, movedBookings: 0, before, createdAt: now, updatedAt: now });
    for (const entityId of [source._id, destination._id]) await appendRecordHistory(ctx, { entityType: 'customer', entityId, actor: admin.email, kind: 'merge_started', reason, before, after: { sourceId: source._id, destinationId: destination._id } });
    // The merged profile leaves the value views now; its earned tier passes to the kept customer.
    await mergeCustomerValue(ctx, source._id, destination._id);
    // Its To chase row goes too: its bills and follow-ups move to the kept customer, whose row is queued.
    await removeChaseRow(ctx, source._id);
    await moveMergeBatch(ctx, jobId);
    return { replayed: false, destinationId: destination._id };
}
