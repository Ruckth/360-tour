import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { appendRecordHistory } from '../../audit/model';
import { MAX_PRICE } from '../../shared/orderMath';
import { refuse } from '../../shared/refuse';
import { blockMinutes } from '../../shared/appointmentWindow';
import {
	ADD_ON_NAME_MAX, DAY_MINUTES, addOnLink, addOnMinutesProblem, addOnsAsReviewed, appointmentAddOnsMinutes, hasRangedPrice, oneDayProblem,
	type AppointmentAddOn, type ExpectedAddOns,
} from '../../shared/serviceAddOns';

/** The add-on list and the services it checks stay small enough to read whole. */
export const MAX_ADD_ONS = 200;
const MAX_SERVICES = 200;
const MAX_CATEGORIES = 50;

type AddOn = Doc<'serviceAddOns'>;

/** Every add-on, or only the active ones; refuses past the bound instead of hiding rows. */
export async function readAddOns(ctx: QueryCtx, includeArchived: boolean) {
	const rows = includeArchived
		? await ctx.db.query('serviceAddOns').take(MAX_ADD_ONS + 1)
		: await ctx.db.query('serviceAddOns').withIndex('by_status', q => q.eq('status', 'active')).take(MAX_ADD_ONS + 1);
	if (rows.length > MAX_ADD_ONS) {
		refuse('refused', `There are more than ${MAX_ADD_ONS} add-ons. ${includeArchived ? 'Contact support.' : 'Archive some before adding more.'}`);
	}
	return rows;
}

async function activeServices(ctx: QueryCtx) {
	const rows = await ctx.db.query('services').withIndex('by_status', q => q.eq('status', 'active')).take(MAX_SERVICES + 1);
	if (rows.length > MAX_SERVICES) refuse('refused', 'Too many services to check add-ons safely. Contact support.');
	return rows;
}

export function addOnName(value: string) {
	const name = value.trim();
	if (!name || name.length > ADD_ON_NAME_MAX) refuse('refused', `Enter a name of 1–${ADD_ON_NAME_MAX} characters`);
	return name;
}

export function addOnPrice(price: number) {
	if (!Number.isSafeInteger(price) || price < 0 || price > MAX_PRICE) {
		refuse('refused', `Price must be 0 or more and at most ${(MAX_PRICE / 100).toLocaleString('en-US')}, in satang`);
	}
	return price;
}

export function addOnMinutes(durationMin: number) {
	const problem = addOnMinutesProblem(durationMin);
	if (problem) refuse('refused', problem);
	return durationMin;
}

export function addOnCategories(values: readonly string[]) {
	const categories = [...new Set(values.map(value => value.trim()))];
	if (categories.some(category => !category || category.length > ADD_ON_NAME_MAX) || categories.length > MAX_CATEGORIES) {
		refuse('refused', `Choose up to ${MAX_CATEGORIES} categories by name`);
	}
	return categories;
}

/** Single services an add-on goes with; a range-priced one is refused (Checkout can't charge a range). */
export async function addOnServiceIds(ctx: QueryCtx, values: readonly Id<'services'>[]) {
	const serviceIds = [...new Set(values)];
	if (serviceIds.length > MAX_SERVICES) refuse('refused', `Choose up to ${MAX_SERVICES} services`);
	for (const id of serviceIds) {
		const service = await ctx.db.get(id);
		if (!service) refuse('not_found', 'Service not found');
		if (hasRangedPrice(service)) refuse('refused', `${service.name} can’t take add-ons: it has a price range, and Checkout can’t charge a range.`);
	}
	return serviceIds;
}

/** Refuses when `next` would leave an active service too long for one day with every add-on. */
export async function assertAddOnFits(ctx: QueryCtx, next: AddOn) {
	const others = (await readAddOns(ctx, false)).filter(row => row._id !== next._id);
	const problem = oneDayProblem([...others, next], await activeServices(ctx));
	if (problem) refuse('refused', problem);
}

/** Refuses a service edit that would make its longest booking with every add-on run past the day. */
export async function assertServiceFitsAddOns(ctx: QueryCtx, service: Doc<'services'>) {
	const problem = oneDayProblem(await readAddOns(ctx, false), [service]);
	if (problem) refuse('refused', problem);
}

/**
 * A service that now has a price range can't take add-ons, so it leaves every add-on that names it,
 * archived ones too. Otherwise each later save of that add-on would be refused for naming it.
 */
export async function dropRangedService(ctx: MutationCtx, serviceId: Id<'services'>, actor: string) {
	for (const before of await readAddOns(ctx, true)) {
		if (!before.serviceIds.includes(serviceId)) continue;
		const changes = { serviceIds: before.serviceIds.filter(id => id !== serviceId), revision: (before.revision ?? 0) + 1, updatedAt: Date.now() };
		await ctx.db.patch(before._id, changes);
		await logAddOn(ctx, before, { ...before, ...changes }, actor, 'updated');
	}
}

async function addOnSnapshot(ctx: QueryCtx, row: AddOn) {
	const services = await Promise.all(row.serviceIds.map(id => ctx.db.get(id)));
	return {
		name: row.name, price: row.price, currency: row.currency, extraMin: row.durationMin, categories: row.categories,
		services: services.map(service => service?.name ?? 'Removed service'), status: row.status,
	};
}

export async function logAddOn(ctx: MutationCtx, before: AddOn | null, after: AddOn, actor: string, kind: string) {
	const previous = before ? await addOnSnapshot(ctx, before) : null;
	const next = await addOnSnapshot(ctx, after);
	if (JSON.stringify(previous) !== JSON.stringify(next)) {
		await appendRecordHistory(ctx, { entityType: 'serviceAddOn', entityId: after._id, actor, kind, before: previous, after: next });
	}
}

/** One of each add-on per booking (C4), and few enough to show on one line. */
const MAX_APPOINTMENT_ADD_ONS = 10;

/**
 * The add-ons for a booking of `service`, as sold, in the order given (duplicates dropped), or why they
 * can't be used. `kept` are snapshots already on the appointment: an add-on that stays keeps its price,
 * minutes and name as sold, even when it has since been archived or edited (or the service since got a price
 * range). Only new ones must be active and go with the service. The whole booking must still fit in one day.
 */
export async function appointmentAddOns(
	ctx: QueryCtx,
	service: Doc<'services'>,
	addOnIds: readonly Id<'serviceAddOns'>[],
	window: { serviceMin: number; turnaroundMin: number },
	kept: readonly AppointmentAddOn[] = [],
): Promise<{ addOns: AppointmentAddOn[]; problem: string | null }> {
	const ids = [...new Set(addOnIds)];
	const fail = (problem: string) => ({ addOns: [], problem });
	if (!ids.length) return { addOns: [], problem: null };
	if (ids.length > MAX_APPOINTMENT_ADD_ONS) return fail(`Choose at most ${MAX_APPOINTMENT_ADD_ONS} add-ons`);
	const addOns: AppointmentAddOn[] = [];
	for (const id of ids) {
		const sold = kept.find(addOn => addOn.addOnId === id);
		if (sold) {
			addOns.push(sold);
			continue;
		}
		// A service priced as a range since these were sold keeps them, so staff can still trim them.
		if (hasRangedPrice(service)) return fail(`${service.name} can’t take add-ons: it has a price range.`);
		const row = await ctx.db.get(id);
		if (!row) return fail('Add-on not found. Choose from the current add-ons.');
		if (row.status !== 'active') return fail(`${row.name} is archived. Choose another add-on.`);
		if (!addOnLink(row, service)) return fail(`${row.name} doesn’t go with ${service.name}.`);
		if (row.currency !== service.currency) return fail(`${row.name} is priced in ${row.currency}, not ${service.currency}.`);
		addOns.push({ addOnId: row._id, name: row.name, minutes: row.durationMin, price: row.price });
	}
	if (blockMinutes(window.serviceMin + appointmentAddOnsMinutes({ addOns }), window.turnaroundMin) > DAY_MINUTES) {
		return fail(`Too long for one day: ${service.name} with these add-ons and the turnaround would pass ${DAY_MINUTES.toLocaleString('en-US')} minutes.`);
	}
	return { addOns, problem: null };
}

/**
 * appointmentAddOns for a write: refuses instead of returning the problem, and when the minutes or money
 * differ from what staff reviewed (`expected`).
 */
export async function requireAppointmentAddOns(expected: ExpectedAddOns | undefined, ...args: Parameters<typeof appointmentAddOns>) {
	const { addOns, problem } = await appointmentAddOns(...args);
	if (problem) refuse('refused', problem);
	if (!addOnsAsReviewed(addOns, expected)) refuse('refused', 'The add-ons changed since you reviewed them. Review the latest add-ons and try again.');
	return addOns;
}
