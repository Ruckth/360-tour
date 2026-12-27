import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { getGuestPolicy } from '../../settings/model';
import { isAirportRide } from '../../visits/model';
import { addDaysIso } from '../../shared/dates';
import type { GuestPolicy } from '../../shared/guestPolicy';
import { GATHER_MAX_MS, GATHER_MS, hasContact, isBooked, resortDayOf, sameGuest, wasVisited } from '../../shared/notifications/appointment';
import { fromResortClock, resortClock, zoneAhead } from '../../shared/notifications/clock';
import { schedule, type Happening, type Row } from '../../shared/notifications/rules';
import { messageRules, timingRules, type NotificationConfig } from '../../shared/notifications/types';
import { phoneZone } from '../../shared/notifications/zones';
import { DAY_MS, resortDateTime, resortMidnight } from '../../shared/time';
import { appointmentBlocker, appointmentCustomer, appointmentLanguage, appointmentStay, confirmation, confirming, coveredNow, jobAppointment, isAppointmentMessage, isUntouched, jobKey, opensAgain, personOf, scheduleStep, startIn, subjectJobs, wasTried } from '../model';
import type { Person } from './people';
import { safely } from './safely';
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
/** How often a cancellation looks whether the confirmation before it is settled. */
const RECHECK_MS = 2 * 60_000;
/** Messages to one person looked at for a cancellation that still waits. */
const RECENT = 50;

/** All appointments of the days read so far, for one pass over many of them. */
type Days = Map<number, Appointment[]>;

/** This guest's appointments on the resort day of `appointment`, earliest first. */
async function daysAppointments(ctx: QueryCtx, appointment: Appointment, days?: Days): Promise<Appointment[]> {
	const from = resortMidnight(resortDayOf(appointment.start));
	const rows = days?.get(from) ?? await ctx.db.query('appointments').withIndex('by_start', (q) => q.gte('start', from).lt('start', from + DAY_MS)).take(DAY_ROWS);
	days?.set(from, rows);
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
/** The id of the message's time a job is for, as its key has it. */
const timeOf = (job: Pick<Job, 'key'>) => job.key.split(':')[3];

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
	if (until > now) return until;
	if (job.message === 'booked') {
		// Booked again at a time whose cancellation still waits: that one goes first.
		const group = [appointment, ...siblings.map((item) => item.appointment)];
		const recent = await ctx.db.query('notificationJobs').withIndex('by_person_and_due', (q) => q.eq('person', job.person)).order('desc').take(RECENT);
		const first = recent.some((other) => other.message === 'dropped' && other.state === 'due' && !other.tries.length && group.some((row) => String(row.start) === other.version));
		const again = Math.min(now + RECHECK_MS, ...group.map((row) => row.start - 60_000));
		return first && again > now ? again : null;
	}
	if (job.message !== 'dropped') return null;
	// A confirmation still on its way could arrive after the cancellation: wait until it has gone or can't.
	for (const row of [appointment, ...siblings.map((item) => item.appointment)]) {
		if (row.start - 60_000 > now && await confirmation(ctx, row._id, now) === 'pending') return Math.min(now + RECHECK_MS, row.start - 60_000);
	}
	return null;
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
				if (row._id === appointment._id || !hasContact(row) || !await takes(ctx, message, row) || await appointmentBlocker(ctx, message, row.start, row, now)) continue;
				covers.push({ id: row._id, at: row.start });
				await takeAlong(ctx, job, row, now);
			}
		} else {
			for (const { appointment: row, job: theirs } of await waitingSiblings(ctx, job, appointment)) {
				if (await appointmentBlocker(ctx, message, Number(theirs.version), row, now)) continue;
				// Never told of it: its own job says so when its turn comes.
				if (message === 'dropped' && await confirmation(ctx, row._id, now) === 'never') continue;
				covers.push({ id: row._id, at: Number(theirs.version) });
				await ctx.db.patch(theirs._id, { state: 'skipped', reason: 'together', carrier: job._id, nextAt: now });
			}
		}
	}
	for (const { id } of job.covers ?? []) {
		if (!covers.some((item) => item.id === id)) await sendOwn(ctx, job, appointment, id, now);
	}
	covers.sort((a, b) => a.at - b.at);
	// Of use for as long as one of them is still to come; a thank-you keeps its own end.
	const last = message === 'thanks' || !covers.length ? job.last : message === 'remind' ? Math.max(job.last ?? 0, covers[covers.length - 1].at - 60 * 60_000) : covers[covers.length - 1].at;
	await ctx.db.patch(job._id, { covers, last });
	return { ...job, covers, last };
}

/**
 * One left out because it and the job's own appointment are no longer the same guest's gets its own message
 * after all, to whoever has it now. A cancellation only when that is still who it was written for.
 */
async function sendOwn(ctx: MutationCtx, job: Job, lead: Appointment, appointmentId: Appointment['_id'], now: number) {
	const row = await ctx.db.get(appointmentId);
	if (!row || sameGuest(row, lead)) return;
	const theirs = (await subjectJobs(ctx, 'appointment', row._id)).find((other) => other.carrier === job._id && other.message === job.message);
	if (!theirs) return;
	const stay = await appointmentStay(ctx, row), person = personOf({ ...row, customerId: appointmentCustomer(row, stay) }, `appointment:${row._id}`);
	if (job.message === 'dropped' && person !== theirs.person) return;
	await ctx.db.patch(theirs._id, {
		state: 'due', reason: undefined, carrier: undefined, person, locale: await appointmentLanguage(ctx, row, stay), due: now, nextAt: now,
		last: job.message === 'thanks' ? job.last : row.start,
	});
	await scheduleStep(ctx, theirs._id, now, now);
}

/** Whether a reminder or thank-you of a day tells of this one. Rides get no thank-you. */
const takes = async (ctx: QueryCtx, message: Timed, row: Appointment) => message === 'remind' ? isBooked(row) : wasVisited(row) && !await isAirportRide(ctx, row);

/** Whether an earlier reminder of everything this one is about reached the guest: then nobody has to call. */
export async function wasReminded(ctx: QueryCtx, job: Job): Promise<boolean> {
	const lead = job.message === 'remind' ? await jobAppointment(ctx, job) : null;
	if (!lead) return false;
	const ids = job.covers?.map((item) => item.id) ?? (await daysAppointments(ctx, lead)).filter(isBooked).map((row) => row._id);
	for (const id of ids) {
		const row = await ctx.db.get(id);
		const reached = row && (await confirming(ctx, id)).some((other) => other.message === 'remind' && other._id !== job._id && startIn(other, id) === row.start
			&& other.tries.some((item) => item.state === 'unsure' || item.state === 'sent' || item.state === 'delivered' || item.state === 'read'));
		if (!reached) return false;
	}
	return true;
}

/** Another appointment's reminder for this time of day, ended as sent along with this one. */
async function takeAlong(ctx: MutationCtx, job: Job, row: Appointment, now: number) {
	const message = job.message, key = jobKey(message, 'appointment', row._id, timeOf(job), String(row.start));
	const own = await ctx.db.query('notificationJobs').withIndex('by_key', (q) => q.eq('key', key)).first();
	if (own) {
		const before = own.carrier && await ctx.db.get(own.carrier);
		const left = own.reason === 'together' && !(before && wasTried(before));
		if (isUntouched(own) || opensAgain(own) || left) await ctx.db.patch(own._id, { state: 'skipped', reason: 'together', carrier: job._id, nextAt: now });
		return;
	}
	await ctx.db.insert('notificationJobs', {
		key, message, audience: 'guest', subjectType: 'appointment', subjectId: row._id, version: String(row.start), person: job.person, locale: job.locale,
		due: job.due, last: job.last, state: 'skipped', reason: 'together', carrier: job._id, tries: [], nextAt: now, createdAt: now,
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
export async function dayLedBy(ctx: QueryCtx, message: Timed, appointment: Appointment, now: number, days?: Days): Promise<Day | null> {
	if (!hasContact(appointment) || !await takes(ctx, message, appointment) || await appointmentBlocker(ctx, message, appointment.start, appointment, now)) return null;
	const list: Appointment[] = [];
	for (const row of await daysAppointments(ctx, appointment, days)) {
		if (hasContact(row) && await takes(ctx, message, row) && !await appointmentBlocker(ctx, message, row.start, row, now)) list.push(row);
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

/** The jobs of this message that the day's appointments have for that day. */
export async function dayJobs(ctx: QueryCtx, message: Timed, { lead, list }: Day): Promise<Job[]> {
	const date = resortDayOf(lead.start);
	const found = await Promise.all(list.map((row) => subjectJobs(ctx, 'appointment', row._id)));
	return found.flat().filter((job) => job.message === message && resortDayOf(Number(job.version)) === date);
}

/**
 * Whether this time of the day's message had its turn: one of the day has a job for it about its appointment's time
 * as it is now, or one came due as late or later, before the times changed. One that can be opened again has not.
 * So "2 hours before" goes again for an appointment moved to later that day, and nothing else does.
 */
export const dayHadTurn = (made: readonly Job[], { list }: Day, time: string, due: number | null) => made.some((job) => !opensAgain(job)
	&& (timeOf(job) === time && list.some((row) => row._id === job.subjectId && String(row.start) === job.version) || due !== null && job.due >= due));

type Planned = Pick<Job, 'key' | 'message' | 'subjectId' | 'version' | 'person' | 'locale' | 'due' | 'last' | 'tries'> & { again?: Job['_id'] };

/** The job one of a day's times needs now; null when it has had it. Only reads. */
async function planJob(ctx: QueryCtx, message: Timed, day: Day, row: Row<Timed>, config: NotificationConfig, now: number): Promise<Planned | null> {
	const { lead } = day, version = String(lead.start), key = jobKey(message, 'appointment', lead._id, row.time, version);
	const due = fromResortClock(row.due!), last = row.last === Infinity ? due + THANKS_MS : fromResortClock(row.last);
	if (now > last) return null;
	const made = await dayJobs(ctx, message, day);
	if (dayHadTurn(made, day, row.time, due)) return null;
	const skipped = made.find((job) => job.key === key), stay = await appointmentStay(ctx, lead);
	return {
		key, message, subjectId: lead._id, version, due, last, again: skipped?._id,
		person: personOf({ ...lead, customerId: appointmentCustomer(lead, stay) }, `appointment:${lead._id}`),
		locale: config.language === 'guest' ? await appointmentLanguage(ctx, lead, stay) : 'en',
		// Each try keeps its place: the email outbox knows it by that.
		tries: skipped?.tries.map((item) => item.state === 'skipped' ? { ...item, code: 'reopened' } : item) ?? [],
	};
}

async function makeJob(ctx: MutationCtx, { again, ...planned }: Planned, now: number, made: number) {
	const fields = { ...planned, state: 'due' as const, nextAt: now, createdAt: now };
	if (again) await ctx.db.patch(again, { ...fields, reason: undefined, covers: undefined, carrier: undefined, contactAt: undefined, restarts: undefined });
	const jobId = again ?? await ctx.db.insert('notificationJobs', { ...fields, audience: 'guest', subjectType: 'appointment' });
	await scheduleStep(ctx, jobId, now + made * APART_MS, now);
}

/** The resort days whose appointments a timed message in these settings can be due for today; null when none can. */
export function appointmentDates(config: NotificationConfig, today: string, ahead = 0): { from: string; to: string } | null {
	const days = (message: Timed) => {
		const { on, times = [] } = config.messages[message];
		return on ? Math.max(...times.map(({ n, unit }) => unit === 'day' ? n : Math.ceil(n / 24))) : null;
	};
	const remind = days('remind'), thanks = days('thanks');
	if (remind === null && thanks === null) return null;
	// Some days more, for home clocks and nights.
	return { from: addDaysIso(today, thanks === null ? 0 : -thanks - 2), to: addDaysIso(today, (remind ?? 0) + ahead + 2) };
}

export const appointmentsBetween = (ctx: QueryCtx, { from, to }: { from: string; to: string }) =>
	ctx.db.query('appointments').withIndex('by_start', (q) => q.gte('start', resortMidnight(from)).lt('start', resortMidnight(to) + DAY_MS));

const isNow = (at: number | null, now: number) => at !== null && fromResortClock(at) <= now && fromResortClock(at) > now - OVERDUE_MS;

/** The reminders and thank-yous that are due for the day this appointment leads. */
async function planAppointment(ctx: QueryCtx, appointment: Appointment, given: Given, now: number, days: Days): Promise<Planned[]> {
	const planned: Planned[] = [];
	for (const message of ['remind', 'thanks'] as const) {
		if (!given.config.messages[message].on || (message === 'remind') !== (appointment.end > now)) continue;
		const day = await dayLedBy(ctx, message, appointment, now, days);
		if (!day) continue;
		// Of two times that are both due, after an outage or a change, only the later goes.
		const [row] = (await dayRows(ctx, message, day, given, now)).filter((row) => row.m.on && isNow(row.due, now)).sort((a, b) => b.due! - a.due!);
		const job = row ? await planJob(ctx, message, day, row as Row<Timed>, given.config, now) : null;
		if (job) planned.push(job);
	}
	return planned;
}

/** One page of the tick: the reminders and thank-yous that are due, started after the `made` before them. The cursor of the next page, or null. */
export async function appointmentPage(ctx: MutationCtx, given: Given, dates: { from: string; to: string }, cursor: string | null, now: number, made: number): Promise<{ cursor: string | null; made: number }> {
	const page = await appointmentsBetween(ctx, dates).paginate({ numItems: PAGE, cursor });
	const days: Days = new Map();
	for (const appointment of page.page) {
		// All is read before anything is written, so one that fails leaves nothing half done and stops no other.
		const planned = await safely('notification_appointment_failed', appointment._id, () => planAppointment(ctx, appointment, given, now, days));
		for (const job of planned ?? []) await makeJob(ctx, job, now, made++);
	}
	return { cursor: page.isDone ? null : page.continueCursor, made };
}
