/** What is true about a staff message right now, read from the records. */
import type { Doc, Id } from '../../../_generated/dataModel';
import type { QueryCtx } from '../../../_generated/server';
import { isBooked } from '../../../shared/notifications/appointment';
import type { StaffAbout } from '../../../shared/notifications/staff';
import { effectivePlan, localDayRange, planWorking } from '../../../shared/schedule';

type Read = Pick<QueryCtx, 'db'>;
type Appointment = Doc<'appointments'>;

/** More than the resort has in a day. */
const DAY_ROWS = 300;

/** Whether this appointment is on this therapist's work list. */
export const isTheirs = (appointment: Appointment | null, staffId: Id<'staff'>) =>
	appointment !== null && appointment.staffId === staffId && (isBooked(appointment) || appointment.status === 'completed');

export type Change = 'new' | 'moved' | 'cancelled' | 'removed';

/** What the therapist has to hear, against what they knew; null when nothing. */
export function staffChange(known: NonNullable<StaffAbout['known']>, appointment: Appointment | null, staffId: Id<'staff'>): Change | null {
	const mine = isTheirs(appointment, staffId);
	if (mine) return !known.mine ? 'new' : appointment!.start !== known.start ? 'moved' : null;
	if (!known.mine) return null;
	return !appointment || appointment.status === 'cancelled' || appointment.status === 'no_show' || appointment.staffId === staffId ? 'cancelled' : 'removed';
}

/** A therapist's appointments on a resort day, earliest first; none on a day off. */
export async function workOn(ctx: Read, staffId: Id<'staff'>, day: string): Promise<Appointment[]> {
	const staff = await ctx.db.get(staffId);
	if (staff?.status !== 'active') return [];
	const override = await ctx.db.query('staffDays').withIndex('by_staff_date', (q) => q.eq('staffId', staffId).eq('date', day)).first();
	const working = planWorking(day, effectivePlan(staff, day, override));
	const [from, to] = localDayRange(day);
	const off = await ctx.db.query('staffTimeOff').withIndex('by_staff_start', (q) => q.eq('staffId', staffId).lt('start', to)).order('desc').take(100);
	// Off: no shift, or time off over every one of them.
	if (working.every(([start, end]) => off.some((row) => row.start <= start && row.end >= end))) return [];
	const rows = await ctx.db.query('appointments').withIndex('by_start', (q) => q.gte('start', from).lt('start', to)).take(DAY_ROWS);
	return rows.filter((row) => row.staffId === staffId && isBooked(row));
}
