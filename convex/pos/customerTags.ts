import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { deskCustomerMutation, deskCustomerQuery, internalMutation, staffMutation, type MutationCtx } from '../auth/model';
import { appendRecordHistory } from '../audit/model';
import { tagColorValidator, tagName, tagNameKey, tagNameProblem, TAG_CAP_TOTAL, TAGS_PER_CUSTOMER, TAGS_TOTAL } from '../shared/customerTags';
import { refuse } from '../shared/refuse';
import { hasOwnList, openCustomerSection, requireCustomerSection, staffCustomerLens } from './private/customerAccess';
import { allErasing, erasingProfiles, openCustomer, reachReader } from './private/customerScope';
import { customerTagChips, customerTagLinks, linkTag, moveTagLinks, TAG_HISTORY, taggableCustomer, unlinkTag } from './private/customerTagModel';

/** How many ticked customers one tap may tag. */
const BULK = 100;

/**
 * Customer tags (Customers redesign PR 2). Every endpoint asks the customer lens: tagsView to read,
 * tagsEdit to add or remove a tag on a customer, tagsManage to create, rename, recolour, archive,
 * restore or merge tags (D1: front desk picks from the shared list; owners and managers shape it).
 * The Checkout capability is only the door: the lens decides, so PR 6 opens tagsEdit to branch staff
 * by changing the lens alone. Someone with their own list sees tags with any switch and adds or
 * removes them with `book`, on the customers they may open; the shared list stays with the owner.
 */

const tagFields = {
	_id: v.id('customerTags'), name: v.string(), color: tagColorValidator, archived: v.boolean(),
	/** How many customers carry it: for company-wide staff (the directory filter, the tag list), never front desk. */
	customers: v.optional(v.number()),
	/** The tag this one is being merged into, while its links move. */
	mergingInto: v.union(v.string(), v.null()),
};

/**
 * Active tags by name, for the picker; `archived`: the archived ones instead, for Manage tags (tagsManage).
 * Each tag's customer count goes to company-wide staff only (directory or tagsManage), never to front desk.
 */
export const listTags = deskCustomerQuery({
	capability: 'checkout',
	permission: 'any',
	args: { archived: v.optional(v.boolean()) },
	returns: v.array(v.object(tagFields)),
	handler: async (ctx, args) => {
		openCustomerSection(ctx.staff, args.archived ? 'tagsManage' : 'tagsView');
		const lens = staffCustomerLens(ctx.staff);
		// Front desk sees a tag list to pick from, not how many customers carry each tag.
		// The stored count still holds customers who are being erased; while more are than one read takes there is no count.
		const erasing = !hasOwnList(ctx.staff) && (lens.tagsManage || lens.directory) ? await allErasing(ctx) : null;
		const tags = await ctx.db.query('customerTags').withIndex('by_archivedAt_and_name', q => args.archived ? q.gt('archivedAt', 0) : q.eq('archivedAt', undefined)).take(TAGS_TOTAL);
		const names = new Map(tags.map(tag => [tag._id, tag.name]));
		const leaving = new Map<Id<'customerTags'>, number>();
		for (const id of erasing ?? []) for (const link of await customerTagLinks(ctx, id)) leaving.set(link.tagId, (leaving.get(link.tagId) ?? 0) + 1);
		const targets = await Promise.all(tags.map(async tag => tag.mergingInto ? names.get(tag.mergingInto) ?? (await ctx.db.get(tag.mergingInto))?.name ?? null : null));
		return tags
			.map((tag, i) => ({ _id: tag._id, name: tag.name, color: tag.color, ...(erasing ? { customers: Math.max(0, tag.customers - (leaving.get(tag._id) ?? 0)) } : {}), archived: tag.archivedAt !== undefined, mergingInto: targets[i] }))
			.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
	},
});

/** A customer's tags in the order they were added, archived ones marked; `full`: it has 20. */
export const customerTags = deskCustomerQuery({
	capability: 'checkout',
	permission: 'any',
	args: { customerId: v.id('customers') },
	returns: v.object({
		tags: v.array(v.object({ _id: v.id('customerTags'), name: v.string(), color: tagColorValidator, archived: v.boolean() })),
		full: v.boolean(),
	}),
	handler: async (ctx, { customerId }) => {
		await openCustomer(ctx, ctx.staff, 'tagsView', customerId);
		return await customerTagChips(ctx, customerId);
	},
});

/** A tag that may go on a customer now: it exists, isn't archived and isn't being merged away. */
async function usableTag(ctx: MutationCtx, tagId: Id<'customerTags'>) {
	const tag = await ctx.db.get(tagId);
	if (!tag) refuse('tag_not_found', 'This tag no longer exists. Pick another.');
	if (tag.mergingInto) refuse('tag_merging', 'This tag is being merged into another. Pick that one instead.');
	if (tag.archivedAt) refuse('tag_archived', `“${tag.name}” is archived. Restore it on Manage tags first.`);
	return tag;
}

/** Puts a tag from the shared list on a customer. Already there: nothing changes. */
export const addTag = deskCustomerMutation({
	capability: 'checkout',
	permission: 'book',
	args: { customerId: v.id('customers'), tagId: v.id('customerTags') },
	returns: v.null(),
	handler: async (ctx, args) => {
		await openCustomer(ctx, ctx.staff, 'tagsEdit', args.customerId);
		const customer = await taggableCustomer(ctx, args.customerId);
		await linkTag(ctx, customer, await usableTag(ctx, args.tagId), ctx.staff.email);
		return null;
	},
});

/** Takes a tag off a customer (archived or merging tags too). Not there: nothing changes. */
export const removeTag = deskCustomerMutation({
	capability: 'checkout',
	permission: 'book',
	args: { customerId: v.id('customers'), tagId: v.id('customerTags') },
	returns: v.null(),
	handler: async (ctx, args) => {
		await openCustomer(ctx, ctx.staff, 'tagsEdit', args.customerId);
		const customer = await taggableCustomer(ctx, args.customerId);
		await unlinkTag(ctx, customer, args.tagId, ctx.staff.email);
		return null;
	},
});

/** A ticked customer whose tags can't change now. `name` only where this person may open them. */
type Closed = { id: Id<'customers'>; name?: string; why: string };
/** How many of them a sentence names. */
const NAMED = 3;

/** "“Ben” is archived, “Lek” was merged into another profile, one is being erased". */
function closedText(closed: readonly Closed[]) {
	const named = closed.filter(one => one.name !== undefined), more = named.length - NAMED;
	const unnamed = [...new Set(closed.filter(one => one.name === undefined).map(one => one.why))].map(why => {
		const count = closed.filter(one => one.name === undefined && one.why === why).length;
		return count === 1 ? `one ${why}` : `${count} ${why.replace(/^is /, 'are ').replace(/^isn/, 'aren')}`;
	});
	return [...named.slice(0, NAMED).map(one => `“${one.name}” ${one.why}`), ...(more > 0 ? [`${more} more can’t change`] : []), ...unnamed].join(', ');
}

/** The ticked customers, each asked as for one: those whose tags can change, and those whose can't, with why. */
async function tickedCustomers(ctx: MutationCtx & { staff: Parameters<typeof openCustomer>[1] }, customerIds: Id<'customers'>[]) {
	openCustomerSection(ctx.staff, 'tagsEdit');
	const ids = [...new Set(customerIds)];
	if (!ids.length || ids.length > BULK) refuse('tag_bulk_size', `Tick 1 to ${BULK} customers.`);
	const erasing = await erasingProfiles(ctx, ids), reach = reachReader(ctx, ctx.staff);
	const open: Doc<'customers'>[] = [], closed: Closed[] = [];
	for (const id of ids) {
		const row = await ctx.db.get(id);
		// One answer for "no such customer" and "not yours today", as when one is opened.
		if (!row || !await reach.customer(id) || (hasOwnList(ctx.staff) && erasing.has(id))) closed.push({ id, why: 'isn’t open to you now' });
		else if (erasing.has(id)) closed.push({ id, why: 'is being erased' });
		else if (row.erasedAt !== undefined) closed.push({ id, why: 'is erased' });
		else if (row.mergedInto) closed.push({ id, name: row.name, why: 'was merged into another profile' });
		else if (row.archivedAt) closed.push({ id, name: row.name, why: 'is archived' });
		else open.push(row);
	}
	return { open, closed };
}

/**
 * {@link addTag} for ticked customers. Returns the ones it was added to: what Undo takes back. One whose tags can't
 * change refuses the whole tap, so nobody is skipped in silence; `customers` are those to leave out.
 */
export const addTagToCustomers = deskCustomerMutation({
	capability: 'checkout',
	permission: 'book',
	args: { customerIds: v.array(v.id('customers')), tagId: v.id('customerTags') },
	returns: v.array(v.id('customers')),
	handler: async (ctx, args) => {
		const { open, closed } = await tickedCustomers(ctx, args.customerIds);
		const tag = await usableTag(ctx, args.tagId);
		for (const customer of open) {
			const links = await customerTagLinks(ctx, customer._id);
			if (links.length >= TAGS_PER_CUSTOMER && !links.some(link => link.tagId === tag._id)) closed.push({ id: customer._id, name: customer.name, why: `already has ${TAGS_PER_CUSTOMER} tags, the most allowed` });
		}
		if (closed.length) refuse('tag_bulk_closed', `Nobody was tagged: ${closedText(closed)}.`, { customers: closed.map(one => one.id) });
		const added: Id<'customers'>[] = [];
		for (const customer of open) if (await linkTag(ctx, customer, tag, ctx.staff.email)) added.push(customer._id);
		return added;
	},
});

/**
 * Undo of {@link addTagToCustomers}: takes the tag off the customers that tap added it to. Whoever was archived, merged
 * or taken out of reach meanwhile keeps it, and is in the sentence this returns; null when it went from everyone.
 */
export const removeTagFromCustomers = deskCustomerMutation({
	capability: 'checkout',
	permission: 'book',
	args: { customerIds: v.array(v.id('customers')), tagId: v.id('customerTags') },
	returns: v.union(v.string(), v.null()),
	handler: async (ctx, args) => {
		const { open, closed } = await tickedCustomers(ctx, args.customerIds);
		if (!open.length) refuse('tag_bulk_closed', `The tag stays: ${closedText(closed)}.`);
		for (const customer of open) await unlinkTag(ctx, customer, args.tagId, ctx.staff.email);
		return closed.length ? `Taken off ${open.length === 1 ? '1 customer' : `${open.length} customers`}. It stays on the rest: ${closedText(closed)}.` : null;
	},
});

/** A name no other tag has, tidied; refuses with what to do instead. */
async function freeName(ctx: MutationCtx, raw: string, self?: Id<'customerTags'>) {
	const problem = tagNameProblem(raw);
	if (problem) refuse('tag_name', problem);
	const name = tagName(raw);
	const nameKey = tagNameKey(raw);
	const same = await ctx.db.query('customerTags').withIndex('by_nameKey', q => q.eq('nameKey', nameKey)).first();
	if (same && same._id !== self) {
		refuse('tag_exists', same.archivedAt ? `“${same.name}” already exists and is archived. Restore it on Manage tags.` : `“${same.name}” already exists. Pick it from the list.`);
	}
	return { name, nameKey };
}

/**
 * A new tag on the shared list, optionally put on a customer at once (the picker's Create). The 300
 * cap counts every tag, archived ones too, read in this transaction: creates racing it run one after
 * the other. Two creates of one name race the same way, so `nameKey` stays unique.
 */
export const createTag = staffMutation({
	capability: 'checkout',
	args: { name: v.string(), color: tagColorValidator, customerId: v.optional(v.id('customers')) },
	returns: v.id('customerTags'),
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'tagsManage');
		const customer = args.customerId ? await taggableCustomer(ctx, args.customerId) : null;
		const { name, nameKey } = await freeName(ctx, args.name);
		if ((await ctx.db.query('customerTags').take(TAGS_TOTAL)).length >= TAGS_TOTAL) refuse('tag_cap_total', TAG_CAP_TOTAL);
		const now = Date.now();
		const tagId = await ctx.db.insert('customerTags', { name, nameKey, color: args.color, customers: 0, createdBy: ctx.staff.email, createdAt: now });
		await appendRecordHistory(ctx, { entityType: TAG_HISTORY, entityId: tagId, actor: ctx.staff.email, kind: 'created', after: { name, color: args.color } });
		const tag = await ctx.db.get(tagId);
		if (customer && tag) await linkTag(ctx, customer, tag, ctx.staff.email);
		return tagId;
	},
});

/** A tag Manage tags may change now: it exists and isn't being merged away. */
async function managedTag(ctx: MutationCtx, tagId: Id<'customerTags'>) {
	const tag = await ctx.db.get(tagId);
	if (!tag) refuse('tag_not_found', 'This tag no longer exists.');
	if (tag.mergingInto) refuse('tag_merging', 'This tag is being merged into another. Wait for it to finish.');
	return tag;
}

/** Renames or recolours a tag; every customer carrying it shows the change. */
export const updateTag = staffMutation({
	capability: 'checkout',
	args: { tagId: v.id('customerTags'), name: v.optional(v.string()), color: v.optional(tagColorValidator) },
	returns: v.null(),
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'tagsManage');
		const tag = await managedTag(ctx, args.tagId);
		const next = args.name === undefined ? { name: tag.name, nameKey: tag.nameKey } : await freeName(ctx, args.name, tag._id);
		const color = args.color ?? tag.color;
		if (next.name === tag.name && color === tag.color) return null;
		await ctx.db.patch(tag._id, { ...next, color, updatedAt: Date.now() });
		await appendRecordHistory(ctx, { entityType: TAG_HISTORY, entityId: tag._id, actor: ctx.staff.email, kind: 'edited', before: { name: tag.name, color: tag.color }, after: { name: next.name, color } });
		return null;
	},
});

/** Archives or restores a tag: archived tags leave the picker and the directory but keep their customers. */
async function setArchived(ctx: MutationCtx & { staff: { email: string } }, tagId: Id<'customerTags'>, archived: boolean) {
	const tag = await managedTag(ctx, tagId);
	if ((tag.archivedAt !== undefined) === archived) return null;
	// Links are still moving onto it: archiving now would hide the customers the merge just tagged.
	if (archived && await ctx.db.query('customerTags').withIndex('by_mergingInto', q => q.eq('mergingInto', tag._id)).first()) {
		refuse('tag_merging', `Another tag is being merged into “${tag.name}”. Wait for it to finish.`);
	}
	await ctx.db.patch(tag._id, { archivedAt: archived ? Date.now() : undefined, updatedAt: Date.now() });
	await appendRecordHistory(ctx, { entityType: TAG_HISTORY, entityId: tag._id, actor: ctx.staff.email, kind: archived ? 'archived' : 'restored', before: { archived: !archived }, after: { archived } });
	return null;
}

export const archiveTag = staffMutation({
	capability: 'checkout',
	args: { tagId: v.id('customerTags') },
	returns: v.null(),
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'tagsManage');
		return await setArchived(ctx, args.tagId, true);
	},
});

export const restoreTag = staffMutation({
	capability: 'checkout',
	args: { tagId: v.id('customerTags') },
	returns: v.null(),
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'tagsManage');
		return await setArchived(ctx, args.tagId, false);
	},
});

/**
 * One batch of a tag merge; schedules the next until every link has moved, then deletes the merged
 * tag (freeing its place under the 300 cap) and writes the history row.
 */
async function tagMergeBatch(ctx: MutationCtx, tagId: Id<'customerTags'>) {
	const from = await ctx.db.get(tagId);
	if (!from?.mergingInto) return;
	const into = await ctx.db.get(from.mergingInto);
	if (!into) throw new Error('Tag merge target is missing'); // invariant-only: mergeTags never lets a merge target be merged away
	const { done } = await moveTagLinks(ctx, from, into);
	if (!done) {
		const mergeBatch = await ctx.scheduler.runAfter(0, internal.pos.customerTags.continueTagMerge, { tagId });
		await ctx.db.patch(from._id, { mergeBatch });
		return;
	}
	await ctx.db.delete(from._id);
	const record = { before: { tagId: from._id, name: from.name, color: from.color }, after: { tagId: into._id, name: into.name } };
	const actor = from.mergeActor ?? 'system';
	for (const entityId of [from._id, into._id]) await appendRecordHistory(ctx, { entityType: TAG_HISTORY, entityId, actor, kind: 'merged', ...record });
}

/** Only the scheduler continues a tag merge. */
export const continueTagMerge = internalMutation({
	args: { tagId: v.id('customerTags') },
	returns: v.null(),
	handler: async (ctx, { tagId }) => { await tagMergeBatch(ctx, tagId); return null; },
});

/**
 * Merges tag `fromId` into `intoId`: every customer with `fromId` ends up with `intoId` (once), then
 * `fromId` is deleted. Links move 100 at a time through a scheduled batch, as the customer merge does.
 * Asking again for the same merge resumes it. `intoId` must be active and not merging itself.
 */
export const mergeTags = staffMutation({
	capability: 'checkout',
	args: { fromId: v.id('customerTags'), intoId: v.id('customerTags') },
	returns: v.null(),
	handler: async (ctx, args) => {
		requireCustomerSection(ctx.staff, 'tagsManage');
		if (args.fromId === args.intoId) refuse('tag_merge_same', 'Choose two different tags.');
		const from = await ctx.db.get(args.fromId);
		const into = await ctx.db.get(args.intoId);
		if (!from || !into) refuse('tag_not_found', 'One of these tags no longer exists.');
		if (from.mergingInto === into._id) {
			// Asking again resumes a merge whose batches stopped; one still scheduled or running carries on alone.
			const next = from.mergeBatch ? await ctx.db.system.get(from.mergeBatch) : null;
			if (next && (next.state.kind === 'pending' || next.state.kind === 'inProgress')) return null;
			await tagMergeBatch(ctx, from._id);
			return null;
		}
		if (from.mergingInto) refuse('tag_merging', `“${from.name}” is already being merged into another tag.`);
		if (into.mergingInto) refuse('tag_merging', `“${into.name}” is being merged into another tag. Pick that one instead.`);
		if (into.archivedAt) refuse('tag_archived', `Restore “${into.name}” before merging into it.`);
		if (await ctx.db.query('customerTags').withIndex('by_mergingInto', q => q.eq('mergingInto', from._id)).first()) {
			refuse('tag_merging', `Another tag is being merged into “${from.name}”. Wait for it to finish.`);
		}
		await ctx.db.patch(from._id, { mergingInto: into._id, mergeActor: ctx.staff.email, updatedAt: Date.now() });
		await appendRecordHistory(ctx, { entityType: TAG_HISTORY, entityId: from._id, actor: ctx.staff.email, kind: 'merge_started', before: { name: from.name }, after: { tagId: into._id, name: into.name } });
		await tagMergeBatch(ctx, from._id);
		return null;
	},
});
