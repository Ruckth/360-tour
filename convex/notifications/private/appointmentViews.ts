import type { PaginationOptions } from 'convex/server';
import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { GuestPolicy } from '../../shared/guestPolicy';
import { hasContact, isBooked, wasVisited } from '../../shared/notifications/appointment';
import { fromResortClock } from '../../shared/notifications/clock';
import type { NotificationConfig } from '../../shared/notifications/types';
import { DAY_MS, resortTodayIso } from '../../shared/time';
import { appointmentCustomer, appointmentBlocker } from '../model';
import { appointmentDates, appointmentsBetween, dayHadTurn, dayJobs, dayLedBy, dayRows } from './appointments';
import { safely } from './safely';

/** What staff see of the messages still to come about appointments. */
type Given = { config: NotificationConfig; policy: GuestPolicy; since?: number };

/**
 * The reminders and thank-you of one appointment that are still to come. `together`: another appointment of
 * that day carries the message.
 */
export async function appointmentComing(ctx: QueryCtx, appointment: Doc<'appointments'>, given: Given, now: number, until: number) {
	const at = (clock: number | null | undefined) => typeof clock === 'number' ? fromResortClock(clock) : null;
	const rows = [];
	for (const message of ['remind', 'thanks'] as const) {
		if (!given.config.messages[message].on || !hasContact(appointment) || !(message === 'remind' ? isBooked(appointment) : appointment.status !== 'cancelled' && appointment.status !== 'no_show')) continue;
		// Before the visit there is nothing to check but the booking itself.
		if (message === 'thanks' && !wasVisited(appointment) && appointment.end <= now) continue;
		const probe = message === 'thanks' && !wasVisited(appointment) ? { ...appointment, status: 'completed' as const } : appointment;
		if (await appointmentBlocker(ctx, message, probe.start, probe, now)) continue;
		const led = await dayLedBy(ctx, message, probe, now);
		for (const row of await dayRows(ctx, message, led ?? { lead: probe, list: [probe] }, given, now)) {
			const due = at(row.due), planned = at(row.planned) ?? due;
			if (!row.m.on || planned === null || planned <= now || planned > until || led && dayHadTurn(await dayJobs(ctx, message, led), led, row.time, due)) continue;
			rows.push({ message, at: led ? due : null, planned, note: led ? row.note ?? null : 'together' as const, instead: row.by ?? null });
		}
	}
	return rows;
}

/** One key per guest for the screen to count them by: the customer, else the booking. Never a phone or email. */
export async function guestKey(ctx: QueryCtx, appointment: Doc<'appointments'>) {
	const stay = appointment.bookingId ? await ctx.db.get(appointment.bookingId) : null;
	return String(appointmentCustomer(appointment, stay) ?? appointment.bookingId ?? appointment._id);
}

/** Who gets what about appointments before `until`, a page of appointments at a time. */
export async function upcomingAppointments(ctx: QueryCtx, given: Given, paginationOpts: PaginationOptions, now: number, until: number) {
	const dates = appointmentDates(given.config, resortTodayIso(now), Math.ceil((until - now) / DAY_MS));
	if (!dates) return { page: [], isDone: true, continueCursor: '' };
	const page = await appointmentsBetween(ctx, dates).paginate(paginationOpts);
	const rows = await Promise.all(page.page.map(async (appointment) => ({
		appointmentId: appointment._id, person: await guestKey(ctx, appointment), guestName: appointment.guestName, service: appointment.serviceNameSnapshot, start: appointment.start,
		/** null: something on it is broken, and its timed messages don't go either. */
		messages: await safely('notification_appointment_failed', appointment._id, () => appointmentComing(ctx, appointment, given, now, until)),
	})));
	return { ...page, page: rows.filter(({ messages }) => messages === null || messages.length > 0) };
}
