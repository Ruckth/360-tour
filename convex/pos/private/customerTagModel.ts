import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { appendRecordHistory } from '../../audit/model';
import { TAG_CAP_CUSTOMER, TAGS_PER_CUSTOMER } from '../../shared/customerTags';
import { refuse } from '../../shared/refuse';
import { assertNotErased } from './customerAccess';

/**
 * Customer tags: reading a customer's tags, writing links with the tag's customer count, and the
 * customer merge's tags stage. Endpoints live in pos/customerTags.
 */

type ReadCtx = QueryCtx | MutationCtx;

/** A tag as a profile or a directory row shows it. */
type TagChip = { _id: Id<'customerTags'>; name: string; color: Doc<'customerTags'>['color']; archived: boolean };

/** The entity type of a tag's own history rows (created, edited, archived, restored, merged). */
export const TAG_HISTORY = 'customerTag';

/**
 * A customer's links, at most one more than the cap (the cap holds, so a full read is ≤ 20 rows; the
 * extra row only shows if something ever broke it). Oldest first by when each tag was added.
 */
export async function customerTagLinks(ctx: ReadCtx, customerId: Id<'customers'>) {
	const links = await ctx.db.query('customerTagLinks').withIndex('by_customerId_and_tagId', q => q.eq('customerId', customerId)).take(TAGS_PER_CUSTOMER + 1);
	return links.sort((a, b) => a.addedAt - b.addedAt || a._creationTime - b._creationTime);
}

/** Reads each tag once per call site, so a page of rows sharing tags reads every tag at most once. */
export function tagReader(ctx: ReadCtx) {
	const cache = new Map<Id<'customerTags'>, Promise<Doc<'customerTags'> | null>>();
	return (id: Id<'customerTags'>) => {
		let tag = cache.get(id);
		if (!tag) {
			tag = ctx.db.get(id);
			cache.set(id, tag);
		}
		return tag;
	};
}

const chip = (tag: Doc<'customerTags'>): TagChip => ({ _id: tag._id, name: tag.name, color: tag.color, archived: tag.archivedAt !== undefined });

/** A customer's tags in the order they were added; archived ones too, so staff can see and remove them. */
export async function customerTagChips(ctx: ReadCtx, customerId: Id<'customers'>, read = tagReader(ctx)) {
	const links = await customerTagLinks(ctx, customerId);
	const tags = await Promise.all(links.slice(0, TAGS_PER_CUSTOMER).map(link => read(link.tagId)));
	return { tags: tags.filter(tag => tag !== null).map(chip), full: links.length >= TAGS_PER_CUSTOMER };
}

/** A directory row's tags: active ones only, oldest first (the row shows two and "+N"). */
export async function rowTags(ctx: ReadCtx, customerId: Id<'customers'>, read: ReturnType<typeof tagReader>) {
	const { tags } = await customerTagChips(ctx, customerId, read);
	return tags.filter(tag => !tag.archived).map(({ _id, name, color }) => ({ _id, name, color }));
}

/** The customer whose tags change: refused, in today's words, when merged or archived. */
export async function taggableCustomer(ctx: MutationCtx, customerId: Id<'customers'>) {
	const customer = await ctx.db.get(customerId);
	if (!customer) refuse('not_found', 'Customer not found');
	if (customer.mergedInto) refuse('customer_merged', 'This profile was merged. Open the kept customer to change its tags.');
	assertNotErased(customer);
	if (customer.archivedAt) refuse('customer_archived', 'Restore this customer before changing its tags.');
	return customer;
}

/** Adds the tag's count change in one patch (a merge batch moves many links of one tag). */
async function countCustomers(ctx: MutationCtx, tagId: Id<'customerTags'>, change: number) {
	if (!change) return;
	const tag = await ctx.db.get(tagId);
	if (tag) await ctx.db.patch(tag._id, { customers: Math.max(0, tag.customers + change) });
}

/**
 * Puts a tag on a customer. Already there: nothing happens (a double tap is safe). Otherwise the 20 cap
 * is checked against the customer's links read in this transaction, so two adds racing the cap
 * conflict and Convex runs one after the other: the second sees 20 and is refused.
 */
export async function linkTag(ctx: MutationCtx, customer: Doc<'customers'>, tag: Doc<'customerTags'>, actor: string) {
	const links = await customerTagLinks(ctx, customer._id);
	if (links.some(link => link.tagId === tag._id)) return false;
	if (links.length >= TAGS_PER_CUSTOMER) refuse('tag_cap_customer', TAG_CAP_CUSTOMER);
	await ctx.db.insert('customerTagLinks', { customerId: customer._id, tagId: tag._id, addedBy: actor, addedAt: Date.now() });
	await countCustomers(ctx, tag._id, 1);
	await appendRecordHistory(ctx, { entityType: 'customer', entityId: customer._id, actor, kind: 'tag_added', after: { tagId: tag._id, tag: tag.name } });
	return true;
}

/** Takes a tag off a customer; not there: nothing happens. */
export async function unlinkTag(ctx: MutationCtx, customer: Doc<'customers'>, tagId: Id<'customerTags'>, actor: string) {
	const link = await ctx.db.query('customerTagLinks').withIndex('by_customerId_and_tagId', q => q.eq('customerId', customer._id).eq('tagId', tagId)).first();
	if (!link) return false;
	await ctx.db.delete(link._id);
	await countCustomers(ctx, tagId, -1);
	const tag = await ctx.db.get(tagId);
	await appendRecordHistory(ctx, { entityType: 'customer', entityId: customer._id, actor, kind: 'tag_removed', before: { tagId, tag: tag?.name ?? null } });
	return true;
}

/** Tag links one tag-merge batch moves. */
const TAG_MERGE_BATCH = 100;

/**
 * One batch of merging tag `from` into `into`: up to 100 of `from`'s links move to `into`, or go when
 * the customer already has `into` (so no customer gets more tags). `from`'s shrinking index is the
 * queue, as in the customer merge. Returns whether every link has moved.
 */
export async function moveTagLinks(ctx: MutationCtx, from: Doc<'customerTags'>, into: Doc<'customerTags'>) {
	const links = await ctx.db.query('customerTagLinks').withIndex('by_tagId_and_addedAt', q => q.eq('tagId', from._id)).take(TAG_MERGE_BATCH + 1);
	let moved = 0;
	for (const link of links.slice(0, TAG_MERGE_BATCH)) {
		const has = await ctx.db.query('customerTagLinks').withIndex('by_customerId_and_tagId', q => q.eq('customerId', link.customerId).eq('tagId', into._id)).first();
		if (has) await ctx.db.delete(link._id);
		else {
			await ctx.db.patch(link._id, { tagId: into._id });
			moved++;
		}
	}
	await countCustomers(ctx, from._id, -Math.min(links.length, TAG_MERGE_BATCH));
	await countCustomers(ctx, into._id, moved);
	return { done: links.length <= TAG_MERGE_BATCH };
}

/**
 * The customer merge's tags stage: the merged profile's tags join the kept customer's, without
 * duplicates and within the 20 cap. A tag that doesn't fit is named in a `tags_not_moved` history
 * row on the kept customer, never dropped silently. Every source link is moved or removed, so the
 * source's index shrinks and a resumed batch starts where this one stopped.
 */
export async function moveTags(ctx: MutationCtx, job: Pick<Doc<'customerMergeJobs'>, 'sourceId' | 'destinationId' | 'actor' | 'reason'>, limit: number) {
	const links = await ctx.db.query('customerTagLinks').withIndex('by_customerId_and_tagId', q => q.eq('customerId', job.sourceId)).take(limit + 1);
	const batch = links.slice(0, limit);
	if (!batch.length) return { moved: 0, done: links.length === 0 };
	const kept = await customerTagLinks(ctx, job.destinationId);
	const has = new Set<Id<'customerTags'>>(kept.map(link => link.tagId));
	let count = kept.length;
	const notMoved: { tagId: Id<'customerTags'>; name: string }[] = [];
	for (const link of batch) {
		if (has.has(link.tagId)) {
			await ctx.db.delete(link._id);
			await countCustomers(ctx, link.tagId, -1);
		} else if (count < TAGS_PER_CUSTOMER) {
			await ctx.db.patch(link._id, { customerId: job.destinationId });
			has.add(link.tagId);
			count++;
		} else {
			const tag = await ctx.db.get(link.tagId);
			await ctx.db.delete(link._id);
			await countCustomers(ctx, link.tagId, -1);
			notMoved.push({ tagId: link.tagId, name: tag?.name ?? 'Tag' });
		}
	}
	if (notMoved.length) {
		await appendRecordHistory(ctx, {
			entityType: 'customer', entityId: job.destinationId, actor: job.actor, kind: 'tags_not_moved', reason: job.reason,
			after: { sourceId: job.sourceId, destinationId: job.destinationId, tags: notMoved },
		});
	}
	return { moved: batch.length, done: links.length <= limit };
}
