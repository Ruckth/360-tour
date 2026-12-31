import { v } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import { adminMutation } from '../../auth/model';
import { catalogueRevision, recordCatalogueEdit } from '../../commerce/model';
import { validateService } from '../private/administration';
import { readAddOns } from '../private/addOns';
import { servicePriceText } from '../private/serviceCatalog';
import { prepareServiceEdit } from '../private/serviceEdits';
import { oneDayProblem } from '../../shared/serviceAddOns';
import { serviceOptions } from '../../shared/serviceOptions';
import { refuse } from '../../shared/refuse';

/**
 * Saves several prices together, all of them or none. Each names the price staff saw, so one a colleague changed
 * since is refused with theirs; the rest of the service may have changed. Bookings already made keep their price.
 */
export const setServicePrices = adminMutation({
	args: { prices: v.array(v.object({ serviceId: v.id('services'), durationMin: v.number(), price: v.number(), expected: v.number() })) },
	handler: async (ctx, args) => {
		// 200 services of 6 lengths, the most the list holds.
		if (args.prices.length > 1200) refuse('refused', 'Save at most 1200 prices at once');
		if (new Set(args.prices.map((row) => `${row.serviceId}:${row.durationMin}`)).size !== args.prices.length) refuse('refused', 'Each length can appear only once');
		const rows = new Map<Id<'services'>, typeof args.prices>();
		for (const row of args.prices) rows.set(row.serviceId, [...(rows.get(row.serviceId) ?? []), row]);
		const edits: Array<{ service: Doc<'services'>; terms: ReturnType<typeof validateService> }> = [];
		const theirs: string[] = [];
		for (const [serviceId, changes] of rows) {
			const service = await ctx.db.get(serviceId);
			if (!service) refuse('not_found', 'Service not found. Nothing was saved.');
			const saved = serviceOptions(service);
			const next = new Map<number, number>();
			for (const { durationMin, price, expected } of changes) {
				const option = saved.find((entry) => entry.durationMin === durationMin);
				if (!option) refuse('refused', `${service.name} no longer has a ${durationMin} min length. Nothing was saved.`);
				if (option.rangedPrice) refuse('refused', `${service.name} ${durationMin} min now has a price range. Edit it in the service. Nothing was saved.`);
				// A price already stored as asked (a lost answer sent again) is not refused for its age.
				if (option.price === price) continue;
				if (option.price !== expected) theirs.push(`${service.name} ${durationMin} min is now ${servicePriceText(option.price, service.currency)}`);
				next.set(durationMin, price);
			}
			if (!next.size) continue;
			const options = service.options?.map((option) => ({ ...option, price: next.get(option.durationMin) ?? option.price }));
			edits.push({ service, terms: validateService({ ...service, price: next.get(service.durationMin) ?? service.price, options }) });
		}
		if (theirs.length) refuse('refused', `Someone else changed a price: ${theirs.join(', ')}. Nothing was saved.`);
		// The same one-day check the service editor runs on every save.
		const problem = oneDayProblem(await readAddOns(ctx, false), edits.map((edit) => edit.service));
		if (problem) refuse('refused', problem);
		for (const { service, terms } of edits) {
			const target = { targetType: 'service', targetId: service._id } as const;
			const edit = await prepareServiceEdit(ctx, service, terms, ctx.admin.email);
			await recordCatalogueEdit(ctx, ctx.admin.email, target, catalogueRevision(target, service), edit);
		}
		return { updated: edits.length };
	},
});
