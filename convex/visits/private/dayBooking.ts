import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { customerFeatureOn, type CustomerActor } from '../../auth/model';
import { activeServiceStaff, bedsFor, openStarts, resolveServiceOption } from '../../services/model';
import { blockMinutes } from '../../shared/appointmentWindow';
import { addOnLink, hasRangedPrice } from '../../shared/serviceAddOns';
import { addDays } from '../../shared/dates';
import { refuse } from '../../shared/refuse';
import { resortLocalParts, resortTodayIso } from '../../shared/time';
import { hasCareRead } from './careReads';
import { healthOpen } from './gate';
import { latestReview } from './health';

/** Booking again: what is already booked, what to book, and when the chosen person is free. */

/** How far ahead free times are offered. */
const MAX_AHEAD_DAYS = 366;
/** Coming appointments of one customer offered for moving or cancelling. */
const COMING = 5;
const SERVICES = 100;

/** Active services someone can perform, with the lengths offered. */
export async function bookableServices(ctx: QueryCtx) {
  const rows = await ctx.db.query('services').withIndex('by_status', q => q.eq('status', 'active')).take(SERVICES);
  return rows.filter(row => row.staffIds.length).sort((a, b) => a.name.localeCompare(b.name));
}

/** This customer's appointments that have not begun, soonest first. Over every merged profile. */
export async function comingAppointments(ctx: QueryCtx, customerIds: readonly Id<'customers'>[]) {
  const pages = await Promise.all(customerIds.map(id => ctx.db.query('appointments')
    .withIndex('by_attendeeId_and_start', q => q.eq('attendeeId', id).gt('start', Date.now())).take(COMING * 3)));
  return pages.flat().filter(row => row.status === 'booked' || row.status === 'arrived').sort((a, b) => a.start - b.start).slice(0, COMING);
}

/** The newest appointment that happened or is happening: what "book next" repeats. */
export async function lastAppointment(ctx: QueryCtx, customerIds: readonly Id<'customers'>[]): Promise<Doc<'appointments'> | null> {
  const pages = await Promise.all(customerIds.map(id => ctx.db.query('appointments')
    .withIndex('by_attendeeId_and_start', q => q.eq('attendeeId', id).lte('start', Date.now())).order('desc').take(COMING * 4)));
  return pages.flat().filter(row => row.status !== 'cancelled' && row.status !== 'no_show').sort((a, b) => b.start - a.start)[0] ?? null;
}

/**
 * The doctor's "next check in N months", only for someone who may see health results and has opened this
 * customer's today, so the read is on record.
 */
export async function planMonths(ctx: QueryCtx, actor: CustomerActor, customerIds: readonly Id<'customers'>[]): Promise<number | null> {
  if (!actor.permissions.includes('healthSee') || !customerFeatureOn('health')) return null;
  if (!await healthOpen(ctx, customerIds) || !await hasCareRead(ctx, actor, customerIds, 'health')) return null;
  return (await latestReview(ctx, customerIds))?.nextCheckMonths ?? null;
}

/** The extras of `from` that can still be added to this service, at today's catalogue minutes and price. */
export async function extrasStillSold(ctx: QueryCtx, service: Doc<'services'>, from: Doc<'appointments'>) {
  if (hasRangedPrice(service)) return [];
  const rows = await Promise.all((from.addOns ?? []).map(addOn => ctx.db.get(addOn.addOnId)));
  return rows.flatMap(row => row && row.status === 'active' && row.currency === service.currency && addOnLink(row, service)
    ? [{ id: row._id, name: row.name, minutes: row.durationMin, price: row.price }] : []);
}

/**
 * Future starts on a resort day when this service fits someone's roster, breaks, time off and bookings
 * with its turnaround (the desk's own rule, openStarts). `preferStaffId` leads each time's people.
 */
export async function freeStarts(ctx: QueryCtx, args: { serviceId: Id<'services'>; durationMin?: number; date: string; preferStaffId?: Id<'staff'>; extraMin?: number }) {
  const today = resortTodayIso();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(args.date) || args.date < today || args.date > addDays(today, MAX_AHEAD_DAYS)) {
    refuse('invalid_input', 'Pick a day from today to a year ahead.');
  }
  const service = await ctx.db.get(args.serviceId);
  if (!service || service.status !== 'active') refuse('refused', 'Service unavailable');
  const option = resolveServiceOption(service, args.durationMin);
  const extraMin = args.extraMin ?? 0;
  if (!Number.isInteger(extraMin) || extraMin < 0 || extraMin > 1440) refuse('invalid_input', 'Choose the extras again.');
  const people = await activeServiceStaff(ctx, service);
  const slots = await openStarts(ctx, people, args.date, { occupyMs: blockMinutes(option.durationMin + extraMin, service.bufferMin) * 60_000, beds: await bedsFor(ctx, service) });
  const names = new Map(people.map(person => [person._id, person.name]));
  return slots.filter(slot => resortLocalParts(slot.start).date === args.date).map(slot => ({
    start: slot.start,
    staff: slot.staffIds.map(id => ({ id, name: names.get(id)! }))
      .sort((a, b) => Number(b.id === args.preferStaffId) - Number(a.id === args.preferStaffId) || a.name.localeCompare(b.name)),
  }));
}
