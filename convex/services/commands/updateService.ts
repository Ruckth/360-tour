import { v } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import { replaceSupplies, supplyList } from '../private/serviceSupplies';
import { adminMutation } from '../../auth/model';
import { catalogueRevision, recordCatalogueEdit } from '../../commerce/model';
import { deleteUnreferencedPhoto } from '../private/photos';
import { attachServiceImage, required, serviceStatus, validateService, validateStaffIds } from '../private/administration';
import { prepareServiceEdit } from '../private/serviceEdits';
import { assertServiceFitsAddOns, dropRangedService } from '../private/addOns';
import { hasRangedPrice } from '../../shared/serviceAddOns';
import { serviceOptionArgs } from '../validators';
import { refuse } from '../../shared/refuse';

export const updateService = adminMutation({
	args: { supplies: v.optional(supplyList), serviceId: v.id('services'), slug: v.optional(v.string()), name: v.optional(v.string()), description: v.optional(v.string()), category: v.optional(v.string()), ...serviceOptionArgs, bufferMin: v.optional(v.number()), usesBed: v.optional(v.boolean()), currency: v.optional(v.string()), staffIds: v.optional(v.array(v.id('staff'))), status: v.optional(serviceStatus),
		// An uploaded photo to attach, or null to remove the photo. Omitted keeps the current one.
		imageStorageId: v.optional(v.union(v.id('_storage'), v.null())), expectedRevision: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const service = await ctx.db.get(args.serviceId);
		if (!service) refuse('not_found', 'Service not found');
		const { supplies, serviceId, imageStorageId, expectedRevision, options, defaultDurationMin, durationMin, price, rangedPrice, ...changes } = args;
		const target = { targetType: 'service', targetId: serviceId } as const;
		if (supplies && expectedRevision === undefined) refuse('refused', 'Review the latest supplies before saving.');
		const revision = catalogueRevision(target, service, expectedRevision);
		const slug = changes.slug !== undefined ? required(changes.slug, 'Slug').toLowerCase() : service.slug;
		const duplicate = await ctx.db.query('services').withIndex('by_slug', (q) => q.eq('slug', slug)).first();
		if (duplicate && duplicate._id !== serviceId) refuse('refused', 'Service slug already exists');
		const defaultTermsChanged = durationMin !== undefined || price !== undefined || rangedPrice !== undefined;
		const termsChanged = options !== undefined || defaultDurationMin !== undefined || defaultTermsChanged;
		const nextDefaultRange = rangedPrice === null ? undefined : rangedPrice !== undefined ? rangedPrice : (price !== undefined ? undefined : service.rangedPrice);
		const currentOptions = defaultTermsChanged ? service.options?.map(option => option.durationMin === service.durationMin
			? { durationMin: durationMin ?? option.durationMin, price: price ?? option.price, ...(nextDefaultRange ? { rangedPrice: nextDefaultRange } : {}) }
			: option) : service.options;
		const terms = validateService({
			durationMin: durationMin ?? service.durationMin, price: price ?? service.price,
			rangedPrice: nextDefaultRange,
			bufferMin: changes.bufferMin ?? service.bufferMin, defaultDurationMin,
			options: options ?? currentOptions
		});
		if (changes.staffIds) await validateStaffIds(ctx, changes.staffIds);
		if (changes.status === 'active' && service.status !== 'active') {
			const staff = await Promise.all((changes.staffIds ?? service.staffIds).map((id) => ctx.db.get(id)));
			if (!staff.some((person) => person?.status === 'active')) refuse('refused', 'Assign at least one active staff member before restoring this service');
		}
		let photo: { imageUrl?: string; imageStorageId?: Id<'_storage'> } | null = null;
		if (imageStorageId === null) photo = { imageUrl: undefined, imageStorageId: undefined };
		else if (imageStorageId !== undefined && imageStorageId !== service.imageStorageId) photo = await attachServiceImage(ctx, imageStorageId);
		const patch = {
			...changes, ...(termsChanged ? terms : {}), slug, ...photo,
			...(changes.name !== undefined ? { name: required(changes.name, 'Name') } : {}),
			...(changes.category !== undefined ? { category: required(changes.category, 'Category') } : {}),
			...(changes.currency !== undefined ? { currency: required(changes.currency, 'Currency') } : {}),
			...(changes.description !== undefined ? { description: changes.description.trim() } : {}),
		};
		// New lengths, turnaround, category or a restore must still fit in one day with every add-on.
		const next = { ...service, ...patch };
		await assertServiceFitsAddOns(ctx, next);
		if (hasRangedPrice(next)) await dropRangedService(ctx, serviceId, admin.email);
		if (supplies) await replaceSupplies(ctx, serviceId, supplies, admin.email);
		const edit = await prepareServiceEdit(ctx, service, patch, admin.email);
		await recordCatalogueEdit(ctx, admin.email, target, revision, edit);
		// Last, and in this transaction: a failed save rolls the delete back and keeps the old photo.
		if (photo && service.imageStorageId) await deleteUnreferencedPhoto(ctx, service.imageStorageId, service.imageUrl);
	}
});
