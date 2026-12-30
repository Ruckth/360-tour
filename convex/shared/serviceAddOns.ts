import type { Id } from '../_generated/dataModel';
import { TURNAROUND_STEP_MIN, blockMinutes } from './appointmentWindow';
import { serviceOptions, type ServiceOption } from './serviceOptions';

/**
 * Pure spa add-on rules shared by the Convex mutations and the admin editors. An add-on goes with
 * whole service categories and single services; its minutes keep the therapist booked before the
 * service's turnaround. Range-priced services never take add-ons: Checkout can't charge a range.
 */

/** A booking (longest length, every add-on, then the turnaround) must fit in one day, like turnaroundProblem. */
export const DAY_MINUTES = 1440;
export const ADD_ON_NAME_MAX = 120;

type Priced = ServiceOption & { options?: readonly ServiceOption[] };
/** `_id` is missing for a service not saved yet, which only categories can reach. */
type AddOnService = Priced & {
	_id?: Id<'services'>; name: string; category: string; bufferMin: number; status?: 'active' | 'archived';
};
type AddOnRule = {
	_id?: Id<'serviceAddOns'>; durationMin: number; status: 'active' | 'archived';
	categories: readonly string[]; serviceIds: readonly Id<'services'>[];
};

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/** One add-on on an appointment, as sold: its extra minutes and its price in integer satang. */
export type AppointmentAddOn = { addOnId: Id<'serviceAddOns'>; name: string; minutes: number; price: number };
type WithAddOns = { addOns?: readonly Pick<AppointmentAddOn, 'minutes' | 'price'>[] };

/** Extra minutes the appointment's add-ons keep the therapist booked, before the turnaround. */
export const appointmentAddOnsMinutes = (appointment: WithAddOns) => sum((appointment.addOns ?? []).map(addOn => addOn.minutes));

/** The add-ons' money as sold, in satang. */
export const appointmentAddOnsTotal = (appointment: WithAddOns) => sum((appointment.addOns ?? []).map(addOn => addOn.price));

type Costed = WithAddOns & { price: number; paymentStatus: 'unpaid' | 'paid' | 'refunded'; addOnsPaid?: number; addOnsBilled?: number };

/**
 * What a visit costs, its add-ons with it: the one answer for every screen, bill, paper, message and report.
 * Unpaid, that is the service price and its add-ons as sold. Once paid it is what was charged, so a visit paid
 * before add-ons were charged costs what it was paid and never owes them.
 */
export const visitCost = (visit: Costed) => visit.price + (visit.paymentStatus === 'unpaid' ? appointmentAddOnsTotal(visit) : (visit.addOnsPaid ?? 0) + (visit.addOnsBilled ?? 0));

/** Money taken for a visit and its add-ons, what of it went back, and what is left. */
export function visitReceived(visit: { amountPaid?: number; amountRefunded?: number; addOnsBilled?: number; addOnsRefunded?: number }) {
	const gross = (visit.amountPaid ?? 0) + (visit.addOnsBilled ?? 0), refunded = (visit.amountRefunded ?? 0) + (visit.addOnsRefunded ?? 0);
	return { gross, refunded, net: gross - refunded };
}

/** "Hot stones, Aroma oil upgrade", or null for none: how history and receipts name the add-ons. */
const addOnNames = (addOns: readonly AppointmentAddOn[]) => addOns.length ? addOns.map(addOn => addOn.name).join(', ') : null;

/** History rows for an add-on change: the names, the extra minutes and the money, before and after. */
export function addOnsChanges(before: readonly AppointmentAddOn[], after: readonly AppointmentAddOn[]) {
	const rows = [
		{ field: 'addOns', from: addOnNames(before), to: addOnNames(after) },
		{ field: 'addOnsMinutes', from: appointmentAddOnsMinutes({ addOns: before }), to: appointmentAddOnsMinutes({ addOns: after }) },
		{ field: 'addOnsPrice', from: appointmentAddOnsTotal({ addOns: before }), to: appointmentAddOnsTotal({ addOns: after }) },
	];
	return rows.filter(row => row.from !== row.to);
}

/** Whether two add-on lists name the same add-ons, in any order. */
export function sameAddOnIds(a: readonly string[], b: readonly string[]) {
	const left = new Set(a);
	const right = new Set(b);
	return left.size === right.size && [...left].every(id => right.has(id));
}

/** The add-ons' minutes and money staff reviewed, refused on save when they changed since. */
export type ExpectedAddOns = { minutes: number; price: number };

/** Whether the add-ons still match what staff reviewed (nothing reviewed always matches). */
export const addOnsAsReviewed = (addOns: readonly Pick<AppointmentAddOn, 'minutes' | 'price'>[], expected: ExpectedAddOns | undefined) =>
	!expected || (expected.minutes === appointmentAddOnsMinutes({ addOns }) && expected.price === appointmentAddOnsTotal({ addOns }));

/** The refusal when the service alone would fit but its add-on minutes don't. */
export const notFreeForExtra = (staffName: string, extraMin: number) => `${staffName} isn’t free for the extra ${extraMin} minutes`;

/** Whether any length of the service has a price range. */
export function hasRangedPrice(service: Priced): boolean {
	return Boolean(service.rangedPrice) || Boolean(service.options?.some(option => option.rangedPrice));
}

/** How an active add-on reaches this service: directly, through its category, or not at all. */
export function addOnLink(addOn: AddOnRule, service: AddOnService): 'service' | 'category' | null {
	if (addOn.status !== 'active' || hasRangedPrice(service)) return null;
	if (service._id !== undefined && addOn.serviceIds.includes(service._id)) return 'service';
	return addOn.categories.includes(service.category) ? 'category' : null;
}

/** The active add-ons a guest can add to this service. */
export function addOnsForService<A extends AddOnRule>(addOns: readonly A[], service: AddOnService): A[] {
	return addOns.filter(addOn => addOnLink(addOn, service) !== null);
}

/** The service's longest length in minutes. */
export function longestServiceMinutes(service: Priced): number {
	return Math.max(...serviceOptions(service).map(option => option.durationMin));
}

/** The plain refusal for a service whose longest booking with every add-on runs past the day. */
export function tooLongForOneDay(service: Pick<AddOnService, 'name' | 'bufferMin'> & Priced): string {
	return `Too long for one day. ${service.name} ${longestServiceMinutes(service)} min with every add-on, plus ${service.bufferMin} min turnaround, would run past the day’s end (${DAY_MINUTES.toLocaleString('en-US')} min).`;
}

/** The first active service whose longest length, every add-on and its turnaround pass one day, or null. */
export function oneDayProblem(addOns: readonly AddOnRule[], services: readonly AddOnService[]): string | null {
	for (const service of services) {
		if (service.status === 'archived') continue;
		const extra = sum(addOnsForService(addOns, service).map(addOn => addOn.durationMin));
		if (extra > 0 && blockMinutes(longestServiceMinutes(service) + extra, service.bufferMin) > DAY_MINUTES) {
			return tooLongForOneDay(service);
		}
	}
	return null;
}

/** The most extra minutes this add-on can have with what it goes with, in whole 5-minute steps. */
export function maxAddOnMinutes(addOn: Omit<AddOnRule, 'durationMin' | 'status'>, addOns: readonly AddOnRule[], services: readonly AddOnService[]): number {
	const others = addOns.filter(other => addOn._id === undefined || other._id !== addOn._id);
	let room = DAY_MINUTES;
	for (const service of services) {
		if (service.status === 'archived' || !addOnLink({ ...addOn, durationMin: 0, status: 'active' }, service)) continue;
		const taken = sum(addOnsForService(others, service).map(other => other.durationMin));
		room = Math.min(room, DAY_MINUTES - blockMinutes(longestServiceMinutes(service) + taken, service.bufferMin));
	}
	return Math.max(0, Math.floor(room / TURNAROUND_STEP_MIN) * TURNAROUND_STEP_MIN);
}

/** Why these extra minutes can't be used, or null. 0 means it adds no time, like an oil upgrade. */
export function addOnMinutesProblem(durationMin: number): string | null {
	return Number.isInteger(durationMin) && durationMin >= 0 && durationMin <= DAY_MINUTES && durationMin % TURNAROUND_STEP_MIN === 0
		? null
		: `Extra time must be 0 or more, in ${TURNAROUND_STEP_MIN}-minute steps`;
}
