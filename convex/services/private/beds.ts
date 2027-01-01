import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { getEffectiveSettings } from '../../settings/model';
import { bedSteps, bedsClosed, bedsShort, bedsShortText, usesBed, type BedRule, type BedsShort, type BedUser } from '../../shared/beds';
import { refuse } from '../../shared/refuse';
import { blocksTime, type Range } from '../../shared/schedule';
import { appointmentHoldExpiresAt, isPendingServiceHold } from '../../shared/serviceRange';
import { DAY_MS } from '../../shared/time';

type ReadCtx = QueryCtx | MutationCtx;
type Appointment = Doc<'appointments'>;

export const APPOINTMENT_LOOKBACK = DAY_MS; // duration + buffer is capped at 24 hours

export const SLOT_CONFLICT = 'That time was just taken. Please choose another time.';

/** Whether a booking holds its therapist, and its bed: not once it is cancelled, a no-show or an unpaid hold that ran out. */
export function blocksStaffTime(appointment: Appointment, rangeEnd: number, now: number): boolean {
	return blocksTime(appointment) && (rangeEnd <= now || !isPendingServiceHold(appointment) || now < appointmentHoldExpiresAt(appointment));
}

/** Integrity scans fail explicitly on overflow; they never approve against a truncated prefix. */
export async function* boundedIntegrityRows<T>(rows: AsyncIterable<T>, limit = 2000): AsyncGenerator<T> {
	let count = 0;
	for await (const row of rows) {
		if (++count > limit) refuse('refused', 'Too many records to check safely. Narrow the range or contact support.');
		yield row;
	}
}

/** Everybody's appointments that can reach into [from, to), whatever their status. */
export async function appointmentsAround(ctx: ReadCtx, from: number, to: number): Promise<Appointment[]> {
	const rows: Appointment[] = [];
	for await (const row of boundedIntegrityRows(ctx.db.query('appointments').withIndex('by_start', q => q.gte('start', from - APPOINTMENT_LOOKBACK).lt('start', to)))) {
		rows.push(row);
	}
	return rows;
}

/** The bed rule for this service (Settings › Booking rules), or null when beds are not counted or it uses none. */
export async function bedsFor(ctx: ReadCtx, service: BedUser): Promise<BedRule | null> {
	if (!usesBed(service)) return null;
	const { beds, whenBedsFull } = (await getEffectiveSettings(ctx)).bookingRules;
	return beds ? { have: beds, whenFull: whenBedsFull } : null;
}

/** When these appointments hold a bed, one range each: from the start until the turnaround is over. */
export async function bedTimes(ctx: ReadCtx, appointments: readonly Appointment[], until: number, now = Date.now()): Promise<Range[]> {
	const holding = appointments.filter(row => blocksStaffTime(row, until, now));
	const ids = [...new Set(holding.map(row => row.serviceId))];
	const services = new Map((await Promise.all(ids.map(id => ctx.db.get(id)))).map((service, i) => [ids[i], service]));
	return holding.filter(row => usesBed(services.get(row.serviceId) ?? NO_SERVICE)).map((row): Range => [row.start, row.blockedUntil]);
}

/** A service that was removed used a bed, like any other. */
const NO_SERVICE: BedUser = {};

export type BedAsk = {
	/** `bedsFor` the service: null when no bed needs counting. */
	beds: BedRule | null;
	/** When a bed is needed, one range per massage. */
	wanted: readonly Range[];
	/** The bookings being changed: they hold their bed until then, and are not in their own way. */
	moving?: readonly Appointment[];
	/** A guest online or in a chat asks, not staff. */
	guest?: boolean;
};

/**
 * The beds missing for a save that "Don't allow" forbids, or null. Read inside the mutation that saves, so two
 * people saving at the same moment can't both get the last bed. With "warn" it stops nobody, and reads nothing.
 */
export async function bedsMissing(ctx: ReadCtx, { beds, wanted, moving = [], guest = false }: BedAsk): Promise<BedsShort | null> {
	if (!beds || !wanted.length || !bedsClosed(beds, guest)) return null;
	const from = Math.min(...wanted.map(range => range[0]));
	const to = Math.max(...wanted.map(range => range[1]));
	const ids = new Set(moving.map(row => row._id));
	const others = (await appointmentsAround(ctx, from, to)).filter(row => !ids.has(row._id));
	return bedsShort(beds.have, bedSteps(await bedTimes(ctx, others, to)), wanted, await bedTimes(ctx, moving, to));
}

/** The most beds in use at once during these times, by everybody. */
export async function mostBedsUsed(ctx: ReadCtx, times: readonly Range[]): Promise<number> {
	const to = Math.max(...times.map(range => range[1]));
	const steps = bedSteps(await bedTimes(ctx, await appointmentsAround(ctx, Math.min(...times.map(range => range[0])), to), to));
	return Math.max(0, ...steps.filter(step => times.some(([from, until]) => step.from < until && step.to > from)).map(step => step.count));
}

/** Why this can't be saved for want of a bed, or null. */
export async function bedProblem(ctx: ReadCtx, ask: BedAsk): Promise<string | null> {
	const short = await bedsMissing(ctx, ask);
	return short && bedsShortText(short);
}

/** Refuses a save that "Don't allow" forbids. A guest hears the one sentence their pages know. */
export async function assertBedsFree(ctx: ReadCtx, ask: BedAsk): Promise<void> {
	const problem = await bedProblem(ctx, ask);
	if (problem) refuse('refused', ask.guest ? SLOT_CONFLICT : problem);
}

type Changed = { start: number; blockedUntil: number; serviceId?: Id<'services'> };

/** Why an appointment, changed to `next`, would need a bed that isn't there, or null. A time already over records what happened. */
export async function bedProblemFor(ctx: ReadCtx, appointment: Appointment, next: Changed): Promise<string | null> {
	if (next.blockedUntil <= Date.now()) return null;
	const service: BedUser | null = await ctx.db.get(next.serviceId ?? appointment.serviceId);
	return await bedProblem(ctx, { beds: await bedsFor(ctx, service ?? NO_SERVICE), wanted: [[next.start, next.blockedUntil]], moving: [appointment] });
}

/** Refuses that change. */
export async function assertBedsFreeFor(ctx: ReadCtx, appointment: Appointment, next: Changed): Promise<void> {
	const problem = await bedProblemFor(ctx, appointment, next);
	if (problem) refuse('refused', problem);
}
