import type { WithoutSystemFields } from 'convex/server';
import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { maintenancePaused } from '../../lib/maintenance';
import { getEffectiveSettings } from '../../settings/model';
import { addDaysIso } from '../../shared/dates';
import { guestPolicyFrom, type GuestPolicy } from '../../shared/guestPolicy';
import { fromResortClock } from '../../shared/notifications/clock';
import { takesPlace, type Row } from '../../shared/notifications/rules';
import { stayDateOf, stayRefusal } from '../../shared/notifications/stay';
import type { NotificationConfig, StayMessage } from '../../shared/notifications/types';
import { DAY_MS, resortDateTime, resortTodayIso } from '../../shared/time';
import { guestLanguage, jobKey, languageOf, laterArrivals, opensAgain, personOf, scheduleStep, subjectJobs } from '../model';
import { isErased } from './erased';
import { endJob, readConfig, stopJob, withAnswers } from './engine';
import { appointmentDates, appointmentPage } from './appointments';
import { safely } from './safely';
import { settingsRow } from './settingsRow';
import { flightQuestion, goesAt, stayRows, stayTimes } from './subjects';

/**
 * Every ten minutes: which messages with a set time are due now, worked out from the stays and the settings as
 * they are. Nothing is planned ahead, so a moved stay or a changed setting is right by itself. A message gets a
 * job when it is due; the job's key keeps a second tick, or two at once, from making it again.
 */
type Stay = Doc<'bookings'>;
type Job = Doc<'notificationJobs'>;
const PHASES = { arrival: ['pay', 'trip', 'before', 'arrive'], departure: ['leave', 'after'] } as const satisfies Record<string, readonly StayMessage[]>;
export type Phase = keyof typeof PHASES;
/** The tick's own pages: stays by the date they arrive or leave, then appointments. */
/** `dates`: those the first page of a phase looked at. A cursor counts for them only, also when the owner saves other times or the day ends before the next page. `made`: the messages made on the pages before, which start first. */
export type TickPage = { phase: Phase | 'appointment'; cursor: string | null; dates?: { from: string; to: string }; made?: number };
type TimedMessage = (typeof PHASES)[Phase][number];

const PAGE = 100;
/** A message that is no use late is still made this long after its time: enough for a tick that was missed, or a setting changed the same day. */
const OVERDUE_MS = DAY_MS;
/** How far back a change of a stay can still move a message that is due now, and how many changes of all stays are read for it. */
const CHANGES_MS = 3 * DAY_MS;
const CHANGES = 500;
/** `after` has no end of its own: later than this, a thank-you is odd. */
const THANKS_MS = 7 * DAY_MS;

/** The check-in or check-out dates a message in these settings can be due for today; null when none can. Some days more, for home clocks and nights. */
export function phaseDates(phase: Phase, config: NotificationConfig, today: string, ahead = 0): { from: string; to: string } | null {
	const days = (message: TimedMessage) => {
		const { on, times = [] } = config.messages[message];
		return on ? Math.max(...times.map(({ n, unit }) => unit === 'day' ? n : Math.ceil(n / 24))) : null;
	};
	if (phase === 'arrival') {
		const lead = Math.max(...PHASES.arrival.map((message) => days(message) ?? -1));
		return lead < 0 ? null : { from: today, to: addDaysIso(today, lead + ahead + 2) };
	}
	const leave = days('leave'), after = days('after');
	if (leave === null && after === null) return null;
	return { from: after === null ? today : addDaysIso(today, -after - 2), to: leave === null ? addDaysIso(today, ahead) : addDaysIso(today, leave + ahead + 2) };
}

/** The confirmed stays with these dates, by the date the phase is about. */
export function phaseStays(ctx: QueryCtx, phase: Phase, { from, to }: { from: string; to: string }) {
	return phase === 'arrival'
		? ctx.db.query('bookings').withIndex('by_status_checkIn', (q) => q.eq('status', 'confirmed').gte('checkIn', from).lte('checkIn', to))
		: ctx.db.query('bookings').withIndex('by_status_checkOut', (q) => q.eq('status', 'confirmed').gte('checkOut', from).lte('checkOut', to));
}

const changed = (row: Doc<'recordChanges'>, field: string) => typeof row.after === 'object' && row.after !== null && field in row.after;
const DATE_FIELD = { arrival: 'checkIn', departure: 'checkOut' } as const;

/** When each recently changed stay, or just this one, was confirmed or moved to the dates it has now; any other counts from when it was made. */
export async function recentlyBooked(ctx: QueryCtx, phase: Phase, now: number, stayId?: Stay['_id']): Promise<Map<string, number>> {
	const changes = ctx.db.query('recordChanges'), since = now - CHANGES_MS;
	const rows = await (stayId
		? changes.withIndex('by_entityType_and_entityId_and_recordedAt', (q) => q.eq('entityType', 'booking').eq('entityId', stayId).gte('recordedAt', since))
		: changes.withIndex('by_entityType_and_recordedAt', (q) => q.eq('entityType', 'booking').gte('recordedAt', since))).order('desc').take(CHANGES);
	const booked = new Map<string, number>();
	for (const row of rows) {
		if (!booked.has(row.entityId) && (changed(row, DATE_FIELD[phase]) || (changed(row, 'status') && (row.after as { status?: unknown }).status === 'confirmed'))) booked.set(row.entityId, row.recordedAt);
	}
	return booked;
}

type Given = { config: NotificationConfig; policy: GuestPolicy; since?: number; booked: Map<string, number> };
type TimedRow = Row<TimedMessage>;
/** Its own time, also when it goes later. */
const ownTime = (row: TimedRow) => row.planned ?? row.due ?? 0;

/** Whether a row is due now: until its last moment when it is of use late, so that a changed setting leaves nobody out; else for a day. */
export function isNow(row: TimedRow, now: number): boolean {
	if (!row.m.on || row.due === null || fromResortClock(row.due) > now) return false;
	return row.m.late === 'soon' ? fromResortClock(row.last) >= now : fromResortClock(row.due) > now - OVERDUE_MS;
}

const keyOf = (stay: Stay, row: TimedRow) => jobKey(row.m.id, 'stay', stay._id, row.time, stayDateOf(row.m.id, stay));

/** Of a stay's jobs, those of this message for the date the stay has now. */
export const madeFor = (jobs: readonly Job[], stay: Stay, message: StayMessage) => jobs.filter((job) => job.message === message && job.version === stayDateOf(message, stay));

/**
 * Whether this time of a message had its turn: it has a job, or one for the same date came due as late or later,
 * before the owner changed the times. One that can be opened again has not.
 */
const hadTurn = (jobs: readonly Job[], stay: Stay, row: TimedRow) =>
	madeFor(jobs, stay, row.m.id).some((job) => !opensAgain(job) && (job.key === keyOf(stay, row) || job.due >= fromResortClock(ownTime(row))));

/** Whether another message about the arrival went or goes in place of this one, whose time is over: staff see which, for as long as it could have gone. */
export const isLeftOut = (row: TimedRow, now: number) => row.note === 'other_goes' && row.by !== row.m.id && fromResortClock(ownTime(row)) <= now && fromResortClock(row.last) >= now;

/** A stay's rows in this phase that `wanted` picks and that have not had their turn, and the jobs it has. Anything else is looked up only when such a row could depend on it. */
export async function phaseRows(ctx: QueryCtx, phase: Phase, stay: Stay, given: Given, wanted: (row: TimedRow) => boolean, now: number): Promise<{ rows: TimedRow[]; jobs: Job[] }> {
	const none = { rows: [], jobs: [] }, times = stayTimes(stay, given.policy);
	// Written down after they left, so there is nobody to write to.
	if (stay.guestEmailsOff || stay.createdAt > resortDateTime(stay.checkOut, times.checkOutLocal)) return none;
	const input: Parameters<typeof stayRows>[2] = { config: given.config, times, since: given.since, booked: given.booked.get(stay._id) ?? stay.createdAt };
	let jobs: Job[] = [], told = false;
	const open = () => {
		const rows = stayRows<TimedMessage>(PHASES[phase], stay, input).filter((row) => row.m.on && !hadTurn(jobs, stay, row)), order = (row: TimedRow) => row.m.order ?? 0;
		// Of the messages about the arrival that are due, or come within the hours between two, only the last goes; and none after a later one had its turn.
		const going = rows.filter((row) => row.due !== null && order(row)).sort((a, b) => order(b) - order(a));
		for (const row of going) {
			const id = row.m.id, at = isNow(row, now) ? goesAt(row, stay, given.config, now) ?? now : fromResortClock(row.due!);
			const later = going.find((other) => order(other) > order(row) && other.due !== null && (isNow(other, now) || fromResortClock(other.due) > now) && takesPlace(fromResortClock(other.due), at, given.config.gapHours));
			const by = laterArrivals(jobs, id, stayDateOf(id, stay))[0]?.message ?? (told && id === 'trip' ? 'before' : later?.m.id);
			if (by) Object.assign(row, { planned: ownTime(row), due: null, note: 'other_goes', by });
			// Its time was set again, but a later one was already over at the start of sending: then this one was too.
			else if (row.planned !== undefined && rows.some((other) => order(other) > order(row) && other.note === 'before_start')) Object.assign(row, { due: null, note: 'before_start' });
		}
		// Of two times of a message that are both due, only the later goes.
		const due = rows.filter((row) => isNow(row, now)).sort((a, b) => ownTime(b) - ownTime(a));
		return rows.filter((row) => wanted(row) && (!due.includes(row) || due.find((other) => other.m === row.m) === row));
	};
	if (!stayRows<TimedMessage>(PHASES[phase], stay, input).some((row) => isNow(row, now) || wanted(row))) return none;
	jobs = await subjectJobs(ctx, 'stay', stay._id);
	// Today's own email counts as "coming up".
	told = phase === 'arrival' && await saidByToday(ctx, stay, 'before', madeFor(jobs, stay, 'before'));
	let rows = open();
	if (!rows.length || await isErased(ctx, stay)) return none;
	if (rows.length && phase === 'arrival' && guestLanguage(stay) === 'th') {
		input.flight = await flightQuestion(ctx, stay);
		rows = open();
	}
	return { rows, jobs };
}

/** Whether the app's own daily email already said this for the date the stay has now. */
export async function saidByToday(ctx: QueryCtx, stay: Stay, message: StayMessage, made: readonly Job[]): Promise<boolean> {
	const at = message === 'before' ? stay.preArrivalEmailQueuedAt : message === 'after' ? stay.reviewEmailQueuedAt : undefined;
	if (at === undefined) return false;
	// The mark is this engine's own when it tried to send one for this date: then each of its times goes.
	if (made.some((job) => job.tries.some((item) => item.state !== 'skipped'))) return false;
	const since = await ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', (q) => q.eq('entityType', 'booking').eq('entityId', stay._id).gt('recordedAt', at)).take(100);
	return !since.some((row) => changed(row, message === 'before' ? 'checkIn' : 'checkOut'));
}

/** Many messages are due at nine: the email provider takes ten a second from all of the app, so they start one by one. */
const APART_MS = 250;

/** The job for a message of this stay that is due now, with the skipped one it opens again if any; null when it must not go. */
async function newJob(ctx: QueryCtx, stay: Stay, row: TimedRow, jobs: readonly Job[], config: NotificationConfig, now: number): Promise<{ job: WithoutSystemFields<Job>; again?: Job['_id'] } | null> {
	const message = row.m.id, version = stayDateOf(message, stay);
	const due = goesAt(row, stay, config, now) ?? fromResortClock(row.due!), last = row.last === Infinity ? due + THANKS_MS : fromResortClock(row.last);
	if (now > last || stayRefusal(message, version, stay)) return null;
	const mine = madeFor(jobs, stay, message);
	if (await saidByToday(ctx, stay, message, mine)) return null;
	const key = keyOf(stay, row), skipped = mine.find((job) => job.key === key);
	return {
		again: skipped?._id,
		job: {
			key, message, audience: 'guest', subjectType: 'stay', subjectId: stay._id, version, person: personOf(stay, `stay:${stay._id}`),
			locale: languageOf(config.language, stay), due, last, state: 'due', reason: undefined, nextAt: now, createdAt: now,
			// Each try keeps its place: the email outbox knows it by that.
			tries: skipped?.tries.map((item) => item.state === 'skipped' ? { ...item, code: 'reopened' } : item) ?? [],
		},
	};
}

/** One page of one phase; what to look at next, or null when this tick is done. */
export async function tickPage(ctx: MutationCtx, page: TickPage, now = Date.now()): Promise<TickPage | null> {
	const { phase, cursor } = page;
	const row = maintenancePaused() ? null : await settingsRow(ctx);
	if (!row?.on) return null;
	let made = page.made ?? 0;
	const next: TickPage | null = phase === 'appointment' ? null : { phase: phase === 'arrival' ? 'departure' : 'appointment', cursor: null };
	const site = await getEffectiveSettings(ctx), config = await readConfig(ctx, row, site), today = resortTodayIso(now);
	const dates = page.dates ?? (phase === 'appointment' ? appointmentDates(config, today) : phaseDates(phase, config, today));
	if (!dates) return next;
	if (phase === 'appointment') {
		const more = await appointmentPage(ctx, { config, policy: guestPolicyFrom(site), since: row.since }, dates, cursor, now, made);
		return more.cursor === null ? null : { phase, cursor: more.cursor, dates, made: more.made };
	}
	const stays = await phaseStays(ctx, phase, dates).paginate({ numItems: PAGE, cursor });
	if (stays.page.length) {
		const given = { config, policy: guestPolicyFrom(site), since: row.since, booked: await recentlyBooked(ctx, phase, now) };
		for (const stay of stays.page) {
			const due = await safely('notification_stay_failed', stay._id, async () => {
				const { rows, jobs } = await phaseRows(ctx, phase, stay, given, (row) => isNow(row, now), now);
				return await Promise.all(rows.map((row) => newJob(ctx, stay, row, jobs, config, now)));
			});
			for (const found of due ?? []) if (found) {
				if (found.again) await ctx.db.patch(found.again, found.job);
				await scheduleStep(ctx, found.again ?? await ctx.db.insert('notificationJobs', found.job), now + made++ * APART_MS, now);
			}
		}
	}
	const then: TickPage | null = stays.isDone ? next : { phase, cursor: stays.continueCursor, dates };
	return then && made ? { ...then, made } : then;
}

const BATCH = 50;
/** The scheduler normally runs each step on time; only one this late was lost. */
const LATE_MS = 5 * 60_000;

/** Restarts steps the scheduler lost, and ends held messages nobody decided on in time. True when a batch was full. */
export async function recoverJobs(ctx: MutationCtx, now = Date.now()): Promise<boolean> {
	let full = false;
	for (const state of ['due', 'trying', 'held'] as const) {
		const rows = await ctx.db.query('notificationJobs').withIndex('by_state_and_nextAt', (q) => q.eq('state', state).lte('nextAt', state === 'held' ? now : now - LATE_MS)).take(BATCH);
		for (const job of rows) {
			if (state === 'held') { await endJob(ctx, job, { state: 'skipped', reason: 'too_late' }, now); continue; }
			await ctx.db.patch(job._id, { nextAt: now, restarts: (job.restarts ?? 0) + 1 });
			await scheduleStep(ctx, job._id, now, now);
		}
		full ||= rows.length === BATCH;
	}
	return full;
}

/** Everything still open when the owner stopped, a page at a time. */
export async function stopJobs(ctx: MutationCtx, { state, before, cursor }: { state: 'due' | 'trying' | 'held'; before: number; cursor: string | null }, now = Date.now()) {
	const page = await ctx.db.query('notificationJobs').withIndex('by_state_and_nextAt', (q) => q.eq('state', state)).paginate({ numItems: BATCH, cursor });
	for (const job of page.page) if (job.createdAt <= before) await stopJob(ctx, await withAnswers(ctx, job, now), 'stopped', now);
	return page.isDone ? null : page.continueCursor;
}
