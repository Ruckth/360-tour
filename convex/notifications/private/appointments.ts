import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { maintenancePaused } from '../../lib/maintenance';
import { getGuestPolicy } from '../../settings/model';
import { addDaysIso } from '../../shared/dates';
import type { GuestPolicy } from '../../shared/guestPolicy';
import { GATHER_MAX_MS, GATHER_MS, hasContact, isBooked, resortDayOf, sameGuest, wasVisited } from '../../shared/notifications/appointment';
import { fromResortClock, resortClock, zoneAhead } from '../../shared/notifications/clock';
import { schedule, type Happening, type Row } from '../../shared/notifications/rules';
import { messageRules, timingRules, type NotificationConfig } from '../../shared/notifications/types';
import { phoneZone } from '../../shared/notifications/zones';
import { DAY_MS, resortDateTime, resortMidnight, resortTodayIso } from '../../shared/time';
import { appointmentBlocker, appointmentCustomer, appointmentLanguage, appointmentStay, coveredNow, isAppointmentMessage, isUntouched, jobByKey, jobKey, personOf, scheduleStep, subjectJobs } from '../model';
import type { Person } from './people';
import { stayTimes } from './subjects';

/**
 * Messages about appointments. Several of one person on one resort day are one message: the job that goes first
 * takes the others along (`covers`), and theirs end as `together`, so none is told twice.
 */
type Appointment = Doc<'appointments'>;
type Stay = Doc<'bookings'>;
type Job = Doc<'notificationJobs'>;
type Timed = 'remind' | 'thanks';

/** More appointments than the resort has in a day. */
const DAY_ROWS = 300;
/** Changes of one appointment looked at for when it moved. */
const CHANGES = 20;
const CHANGES_MS = 3 * DAY_MS;
/** As for stays: a message is still made this long after its time, and a thank-you is odd after this. */
const OVERDUE_MS = DAY_MS;
const THANKS_MS = 7 * DAY_MS;
const PAGE = 100;
const APART_MS = 250;

/** This guest's appointments on the resort day of `appointment`, earliest first. */
async function daysAppointments(ctx: QueryCtx, appointment: Appointment): Promise<Appointment[]> {
	const from = resortMidnight(resortDayOf(appointment.start));
	const rows = await ctx.db.query('appointments').withIndex('by_start', (q) => q.gte('start', from).lt('start', from + DAY_MS)).take(DAY_ROWS);
	return rows.filter((row) => row._id === appointment._id || sameGuest(row, appointment));
}

export async function appointmentPerson(ctx: QueryCtx, appointment: Appointment, stay: Stay | null): Promise<Person> {
	return {
		name: appointment.guestName.trim(), phone: appointment.guestPhone.trim() || undefined, email: appointment.guestEmail?.trim() || undefined,
		customerId: appointmentCustomer(appointment, stay), locale: await appointmentLanguage(ctx, appointment, stay),
		zone: appointment.guestTimeZone ?? stay?.guestTimeZone ?? phoneZone(appointment.guestPhone),
		own: appointment.source === 'whatsapp' || appointment.source === 'line' ? appointment.source : undefined,
	};
}

/** The stay's arrival and check-out, on the resort's clock: between them only that clock counts. */
async function stayDays(ctx: QueryCtx, stay: Stay | null, policy?: GuestPolicy): Promise<Pick<Happening, 'from' | 'to'>> {
	if (!stay || stay.status === 'cancelled') return {};
	const times = stayTimes(stay, policy ?? await getGuestPolicy(ctx));
	return { from: resortClock(resortDateTime(stay.checkIn, times.checkInLocal)), to: resortClock(resortDateTime(stay.checkOut, times.checkOutLocal)) };
}

export async function appointmentHappening(ctx: QueryCtx, appointment: Appointment, stay: Stay | null): Promise<Happening> {
	return { booked: resortClock(appointment.createdAt), start: resortClock(appointment.start), end: resortClock(appointment.end), ...await stayDays(ctx, stay) };
}

const isTimed = (message: Job['message']): message is Timed => message === 'remind' || message === 'thanks';
type Time = Row<Timed>['i'];
/** Which of the message's times a job is for, as its key has it. */
const timeOf = (job: Pick<Job, 'key'>): Time => Number(job.key.split(':')[3]);

/** The jobs of the same message that others of this day have waiting, unsent. */
async function waitingSiblings(ctx: QueryCtx, job: Job, appointment: Appointment) {
	const others = (await daysAppointments(ctx, appointment)).filter((row) => row._id !== appointment._id);
	const found = await Promise.all(others.map(async (row) => ({
		appointment: row, job: (await subjectJobs(ctx, 'appointment', row._id)).find((other) => other.message === job.message && isUntouched(other)),
	})));
	return found.filter((item): item is { appointment: Appointment; job: Job } => item.job !== undefined);
}

/**
 * Until when a message that goes right away waits for more of the same day: a few minutes after the newest,
 * and never past the first start. Null when it may go.
 */
export async function gatherUntil(ctx: QueryCtx, job: Job, appointment: Appointment, now: number): Promise<number | null> {
	if (job.tries.length || job.covers || isTimed(job.message)) return null;
	const siblings = await waitingSiblings(ctx, job, appointment);
	const newest = Math.max(job.createdAt, ...siblings.map((item) => item.job.createdAt));
	const starts = [appointment, ...siblings.map((item) => item.appointment)].map((row) => row.start).filter((start) => start > now);
	const until = Math.min(newest + GATHER_MS, job.createdAt + GATHER_MAX_MS, ...starts.map((start) => start - 60_000));
	return until > now ? until : null;
}

/**
 * Settles what this message lists, just before it is first written, and again before a new try: what has changed
 * since drops out, and the first time the others of the day come along. A reminder lists the whole day.
 */
export async function gather(ctx: MutationCtx, job: Job, appointment: Appointment, now: number): Promise<Job> {
	const message = job.message;
	if (!isAppointmentMessage(message)) return job;
	const covers = (await coveredNow(ctx, job, now)).map(({ id, at }) => ({ id, at }));
	if (!job.covers) {
		if (isTimed(message)) {
			for (const row of await daysAppointments(ctx, appointment)) {
				if (row._id === appointment._id || !hasContact(row) || !(message === 'remind' ? isBooked(row) : wasVisited(row)) || await appointmentBlocker(ctx, message, row.start, row, now)) continue;
				covers.push({ id: row._id, at: row.start });
				await takeAlong(ctx, job, row, now);
			}
		} else {
			for (const { appointment: row, job: theirs } of await waitingSiblings(ctx, job, appointment)) {
				if (await appointmentBlocker(ctx, message, Number(theirs.version), row, now)) continue;
				covers.push({ id: row._id, at: Number(theirs.version) });
				await ctx.db.patch(theirs._id, { state: 'skipped', reason: 'together', nextAt: now });
			}
		}
	}
	covers.sort((a, b) => a.at - b.at);
	// Of use for as long as one of them is still to come; a thank-you keeps its own end.
	const last = message === 'thanks' || !covers.length ? job.last : message === 'remind' ? Math.max(job.last ?? 0, covers[covers.length - 1].at - 60 * 60_000) : covers[covers.length - 1].at;
	await ctx.db.patch(job._id, { covers, last });
	return { ...job, covers, last };
}

/** Another appointment's reminder for this time of day, ended as sent along with this one. */
async function takeAlong(ctx: MutationCtx, job: Job, row: Appointment, now: number) {
	const message = job.message, key = jobKey(message, 'appointment', row._id, timeOf(job), String(row.start));
	const own = await jobByKey(ctx, key);
	if (own) {
		if (isUntouched(own)) await ctx.db.patch(own._id, { state: 'skipped', reason: 'together', nextAt: now });
		return;
	}
	await ctx.db.insert('notificationJobs', {
		key, message, audience: 'guest', subjectType: 'appointment', subjectId: row._id, version: String(row.start), person: job.person, locale: job.locale,
		due: job.due, last: job.last, state: 'skipped', reason: 'together', tries: [], nextAt: now, createdAt: now,
	});
}

// ---------------------------------------------------------------------------------------------
// The messages with a set time.

/** When each of these was booked as it is now: made, its deposit in, or moved, whichever came last. */
async function bookedAt(ctx: QueryCtx, appointment: Appointment, now: number): Promise<number> {
	const changes = await ctx.db.query('recordChanges').withIndex('by_appointmentId_and_at', (q) => q.eq('appointmentId', appointment._id).gt('at', now - CHANGES_MS)).order('desc').take(CHANGES);
	const moved = changes.find((row) => row.appointmentAudit?.changes.some((change) => (change.field === 'start' || change.field === 'status') && change.from !== null));
	return Math.max(appointment.createdAt, appointment.depositPaidAt ?? 0, moved?.appointmentAudit?.at ?? 0);
}

type Given = { config: NotificationConfig; policy: GuestPolicy; since?: number };
export type Day = { lead: Appointment; list: Appointment[] };

/** The day this appointment is the first of, for this message; null when another one is, or it gets none. */
export async function dayLedBy(ctx: QueryCtx, message: Timed, appointment: Appointment, now: number): Promise<Day | null> {
	const counts = message === 'remind' ? isBooked : wasVisited;
	if (!hasContact(appointment) || !counts(appointment) || await appointmentBlocker(ctx, message, appointment.start, appointment, now)) return null;
	const list: Appointment[] = [];
	for (const row of await daysAppointments(ctx, appointment)) {
		if (hasContact(row) && counts(row) && !await appointmentBlocker(ctx, message, row.start, row, now)) list.push(row);
	}
	return list[0]?._id === appointment._id ? { lead: appointment, list } : null;
}

/** When a day's reminder or thank-you goes. Times are on the resort's clock. */
export async function dayRows(ctx: QueryCtx, message: Timed, { lead, list }: Day, given: Given, now: number): Promise<Row<Timed>[]> {
	const stay = await appointmentStay(ctx, lead);
	const booked = Math.min(...await Promise.all(list.map((row) => bookedAt(ctx, row, now))));
	const happening: Happening = {
		booked: resortClock(booked), start: resortClock(lead.start), end: resortClock(Math.max(...list.map((row) => row.end))),
		...await stayDays(ctx, stay, given.policy), since: given.since === undefined ? undefined : resortClock(given.since),
	};
	const zone = zoneAhead(lead.guestTimeZone ?? stay?.guestTimeZone ?? phoneZone(lead.guestPhone));
	return schedule(messageRules(given.config, [message]), happening, timingRules(given.config), zone);
}

/** Whether the day already had this message at this time, under this appointment or another of the list. */
export async function dayTold(ctx: QueryCtx, message: Timed, time: Time, { list }: Day): Promise<boolean> {
	for (const row of list) {
		const own = await jobByKey(ctx, jobKey(message, 'appointment', row._id, time, String(row.start)));
		if (own && (own.state !== 'skipped' || own.reason === 'together')) return true;
	}
	return false;
}

type Planned = Pick<Job, 'key' | 'message' | 'subjectId' | 'version' | 'person' | 'locale' | 'due' | 'last'>;

/** The job one of a day's times needs now; null when it has had it. Only reads. */
async function planJob(ctx: QueryCtx, message: Timed, day: Day, row: Row<Timed>, config: NotificationConfig, now: number): Promise<Planned | null> {
	const { lead } = day, version = String(lead.start), key = jobKey(message, 'appointment', lead._id, row.i, version);
	const due = fromResortClock(row.due!), last = row.last === Infinity ? due + THANKS_MS : fromResortClock(row.last);
	if (now > last) return null;
	if (await jobByKey(ctx, key) || await dayTold(ctx, message, row.i, day)) return null;
	const stay = await appointmentStay(ctx, lead);
	return {
		key, message, subjectId: lead._id, version, due, last,
		person: personOf({ ...lead, customerId: appointmentCustomer(lead, stay) }, `appointment:${lead._id}`),
		locale: config.language === 'guest' ? await appointmentLanguage(ctx, lead, stay) : 'en',
	};
}

async function makeJob(ctx: MutationCtx, planned: Planned, now: number, made: number) {
	const jobId = await ctx.db.insert('notificationJobs', { ...planned, audience: 'guest', subjectType: 'appointment', state: 'due', tries: [], nextAt: now, createdAt: now });
	await scheduleStep(ctx, jobId, now + made * APART_MS, now);
}

/** The starts a timed message in these settings can be due for today; null when none can. */
export function appointmentDates(config: NotificationConfig, today: string, ahead = 0): { from: number; to: number } | null {
	const days = (message: Timed) => {
		const { on, times = [] } = config.messages[message];
		return on ? Math.max(...times.map(({ n, unit }) => unit === 'day' ? n : Math.ceil(n / 24))) : null;
	};
	const remind = days('remind'), thanks = days('thanks');
	if (remind === null && thanks === null) return null;
	// A day more on each side, for home clocks and nights.
	return { from: resortMidnight(addDaysIso(today, thanks === null ? 0 : -thanks - 2)), to: resortMidnight(addDaysIso(today, (remind ?? 0) + ahead + 2)) };
}

export const appointmentsBetween = (ctx: QueryCtx, { from, to }: { from: number; to: number }) =>
	ctx.db.query('appointments').withIndex('by_start', (q) => q.gte('start', from).lt('start', to));

const isNow = (at: number | null, now: number) => at !== null && fromResortClock(at) <= now && fromResortClock(at) > now - OVERDUE_MS;

/** The reminders and thank-yous that are due for the day this appointment leads. */
async function planAppointment(ctx: QueryCtx, appointment: Appointment, given: Given, now: number): Promise<Planned[]> {
	const planned: Planned[] = [];
	for (const message of ['remind', 'thanks'] as const) {
		if (!given.config.messages[message].on || (message === 'remind') !== (appointment.end > now)) continue;
		const day = await dayLedBy(ctx, message, appointment, now);
		if (!day) continue;
		for (const row of await dayRows(ctx, message, day, given, now)) {
			const job = row.m.on && isNow(row.due, now) ? await planJob(ctx, message, day, row as Row<Timed>, given.config, now) : null;
			if (job) planned.push(job);
		}
	}
	return planned;
}

/** One page of the tick: the reminders and thank-yous that are due. The cursor for the next page, or null. */
export async function appointmentPage(ctx: MutationCtx, given: Given, cursor: string | null, now: number): Promise<string | null> {
	const dates = appointmentDates(given.config, resortTodayIso(now));
	if (maintenancePaused() || !dates) return null;
	const page = await appointmentsBetween(ctx, dates).paginate({ numItems: PAGE, cursor });
	let made = 0;
	for (const appointment of page.page) {
		let planned: Planned[];
		// All is read before anything is written, so one that fails leaves nothing half done and stops no other.
		try {
			planned = await planAppointment(ctx, appointment, given, now);
		} catch {
			console.error('notification tick skipped appointment', appointment._id);
			continue;
		}
		for (const job of planned) await makeJob(ctx, job, now, made++);
	}
	return page.isDone ? null : page.continueCursor;
}

