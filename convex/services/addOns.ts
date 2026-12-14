import { v } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { adminMutation, adminQuery } from '../auth/model';
import { refuse } from '../shared/refuse';
import {
	MAX_ADD_ONS, addOnCategories, addOnMinutes, addOnName, addOnPrice, addOnServiceIds, assertAddOnFits, logAddOn, readAddOns,
} from './private/addOns';

// Spa add-ons (Hot stones, Aroma oil upgrade…). Owners and managers edit them under Staff bookings › Add-ons.

type AddOn = Doc<'serviceAddOns'>;
type AddOnPatch = Partial<Pick<AddOn, 'name' | 'price' | 'durationMin' | 'categories' | 'serviceIds' | 'status'>>;

export const listAddOns = adminQuery({
	args: { includeArchived: v.optional(v.boolean()) },
	handler: async (ctx, args) => {
		const rows = await readAddOns(ctx, args.includeArchived ?? false);
		return rows.sort((a, b) => a.name.localeCompare(b.name));
	},
});

export const createAddOn = adminMutation({
	args: {
		name: v.string(), price: v.number(), durationMin: v.number(),
		categories: v.array(v.string()), serviceIds: v.array(v.id('services')),
	},
	returns: v.id('serviceAddOns'),
	handler: async (ctx, args) => {
		if ((await ctx.db.query('serviceAddOns').take(MAX_ADD_ONS)).length >= MAX_ADD_ONS) {
			refuse('refused', `You can keep up to ${MAX_ADD_ONS} add-ons, archived ones included.`);
		}
		const now = Date.now();
		const id = await ctx.db.insert('serviceAddOns', {
			name: addOnName(args.name), price: addOnPrice(args.price), currency: 'THB', durationMin: addOnMinutes(args.durationMin),
			categories: addOnCategories(args.categories), serviceIds: await addOnServiceIds(ctx, args.serviceIds),
			status: 'active', revision: 0, createdAt: now, updatedAt: now,
		});
		const row = (await ctx.db.get(id))!;
		await assertAddOnFits(ctx, row);
		await logAddOn(ctx, null, row, ctx.admin.email, 'created');
		return id;
	},
});

async function saveAddOn(ctx: MutationCtx, actor: string, before: AddOn, patch: AddOnPatch, kind: string) {
	const changes = { ...patch, revision: (before.revision ?? 0) + 1, updatedAt: Date.now() };
	const next = { ...before, ...changes };
	if (next.status === 'active') await assertAddOnFits(ctx, next);
	await ctx.db.patch(before._id, changes);
	await logAddOn(ctx, before, next, actor, kind);
}

async function loadAddOn(ctx: MutationCtx, id: AddOn['_id']) {
	const row = await ctx.db.get(id);
	if (!row) refuse('not_found', 'Add-on not found');
	return row;
}

/** Saves one or more fields as the editor changes them; each save is its own history entry. */
export const updateAddOn = adminMutation({
	args: {
		addOnId: v.id('serviceAddOns'), name: v.optional(v.string()), price: v.optional(v.number()), durationMin: v.optional(v.number()),
		categories: v.optional(v.array(v.string())), serviceIds: v.optional(v.array(v.id('services'))),
	},
	returns: v.null(),
	handler: async (ctx, { addOnId, ...args }) => {
		const before = await loadAddOn(ctx, addOnId);
		const patch: AddOnPatch = {
			...(args.name !== undefined ? { name: addOnName(args.name) } : {}),
			...(args.price !== undefined ? { price: addOnPrice(args.price) } : {}),
			...(args.durationMin !== undefined ? { durationMin: addOnMinutes(args.durationMin) } : {}),
			...(args.categories !== undefined ? { categories: addOnCategories(args.categories) } : {}),
			...(args.serviceIds !== undefined ? { serviceIds: await addOnServiceIds(ctx, args.serviceIds) } : {}),
		};
		// Only what differs is saved: a save that changes nothing keeps the revision and adds no history.
		const changed = Object.fromEntries(Object.entries(patch)
			.filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key as keyof AddOnPatch]))) as AddOnPatch;
		if (Object.keys(changed).length) await saveAddOn(ctx, ctx.admin.email, before, changed, 'updated');
		return null;
	},
});

/** Archived add-ons are no longer offered; past bookings keep them as sold. Never deleted. */
export const archiveAddOn = adminMutation({
	args: { addOnId: v.id('serviceAddOns') },
	returns: v.null(),
	handler: async (ctx, args) => {
		const before = await loadAddOn(ctx, args.addOnId);
		if (before.status !== 'archived') await saveAddOn(ctx, ctx.admin.email, before, { status: 'archived' }, 'archived');
		return null;
	},
});

/** Restoring checks the one-day rule again: services may have grown while it was archived. */
export const restoreAddOn = adminMutation({
	args: { addOnId: v.id('serviceAddOns') },
	returns: v.null(),
	handler: async (ctx, args) => {
		const before = await loadAddOn(ctx, args.addOnId);
		if (before.status !== 'active') await saveAddOn(ctx, ctx.admin.email, before, { status: 'active' }, 'unarchived');
		return null;
	},
});
