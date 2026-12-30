import { v } from 'convex/values';
import { replaceSupplies, supplyList } from '../private/serviceSupplies';
import { adminMutation } from '../../auth/model';
import { serviceOptionArgs } from '../validators';
import { attachServiceImage, logService, required, validateService, validateStaffIds } from '../private/administration';
import { refuse } from '../../shared/refuse';
import { assertServiceFitsAddOns } from '../private/addOns';
import { scheduleServicePagesInvalidation } from '../../catalog/model';

export const createService = adminMutation({
	args: { supplies: v.optional(supplyList), slug: v.string(), name: v.string(), description: v.string(), category: v.string(), ...serviceOptionArgs, bufferMin: v.number(), usesBed: v.optional(v.boolean()), currency: v.string(), staffIds: v.array(v.id('staff')), imageStorageId: v.optional(v.id('_storage')) },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const slug = required(args.slug, 'Slug').toLowerCase();
		if (await ctx.db.query('services').withIndex('by_slug', (q) => q.eq('slug', slug)).first()) refuse('refused', 'Service slug already exists');
		const { supplies, options, defaultDurationMin, durationMin, price, rangedPrice, ...fields } = args;
		const terms = validateService({ options, defaultDurationMin, durationMin, price, rangedPrice, bufferMin: args.bufferMin });
		await validateStaffIds(ctx, args.staffIds);
		const now = Date.now();
		const id = await ctx.db.insert('services', {
			...fields, ...terms, slug, name: required(args.name, 'Name'), description: args.description.trim(),
			category: required(args.category, 'Category'), currency: required(args.currency, 'Currency'),
			...(args.imageStorageId ? await attachServiceImage(ctx, args.imageStorageId) : {}),
			status: 'active', createdAt: now, updatedAt: now
		});
		const created = (await ctx.db.get(id))!;
		// A new service in a category with add-ons takes them on, so it must fit in one day with them.
		await assertServiceFitsAddOns(ctx, created);
		await logService(ctx, null, created, admin.email, 'created');
		await scheduleServicePagesInvalidation(ctx);
		if (supplies) await replaceSupplies(ctx, id, supplies, admin.email);
		return id;
	}
});
