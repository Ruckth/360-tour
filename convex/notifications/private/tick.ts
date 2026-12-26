import type { WithoutSystemFields } from 'convex/server';
import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { maintenancePaused } from '../../lib/maintenance';
import { getEffectiveSettings } from '../../settings/model';
import { addDaysIso } from '../../shared/dates';
import { guestPolicyFrom, type GuestPolicy } from '../../shared/guestPolicy';
import { fromResortClock } from '../../shared/notifications/clock';
import type { Row } from '../../shared/notifications/rules';
import { stayDateOf, stayRefusal } from '../../shared/notifications/stay';
import type { NotificationConfig, StayMessage } from '../../shared/notifications/types';
import { DAY_MS, resortDateTime, resortTodayIso } from '../../shared/time';
import { guestLanguage, isErased, jobKey, languageOf, opensAgain, personOf, scheduleStep, settingsRow, subjectJobs } from '../model';
import { endJob, readConfig, stopJob, withAnswers } from './engine';
import { appointmentDates, appointmentPage } from './appointments';
import { safely } from './safely';
import { flightQuestion, stayRows, stayTimes } from './subjects';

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
/** `dates`: those the first page of a phase looked at. A cursor counts for them only, also when the owner saves other times or the day ends before the next page. */
export type TickPage = { phase: Phase | 'appointment'; cursor: string | null; dates?: { from: string; to: string } };
type TimedMessage = (typeof PHASES)[Phase][number];

const PAGE = 100;
/** A message is still made this long after its time: enough for a tick that was missed, or a setting changed the same day. */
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
const isNow = (at: number | null | undefined, now: number) => typeof at === 'number' && fromResortClock(at) <= now && fromResortClock(at) > now - OVERDUE_MS;

/** A stay's rows in this phase. The flight is looked up only when a row that `wanted` picks could depend on it. */
export async function phaseRows(ctx: QueryCtx, phase: Phase, stay: Stay, given: Given, wanted: (at: number | null | undefined) => boolean): Promise<Row<TimedMessage>[]> {
	const end = resortDateTime(stay.checkOut, stayTimes(stay, given.policy).checkOutLocal);
	// Written down after they left, so there is nobody to write to.
	if (stay.guestEmailsOff || stay.createdAt > end) return [];
	const input = { config: given.config, times: stayTimes(stay, given.policy), since: given.since, booked: given.booked.get(stay._id) ?? stay.createdAt };
	const rows = stayRows<TimedMessage>(PHASES[phase], stay, input);
	if (!rows.some((row) => row.m.on && (wanted(row.due) || wanted(row.planned))) || await isErased(ctx, stay)) return [];
	return phase === 'arrival' && guestLanguage(stay) === 'th' ? stayRows<TimedMessage>(PHASES[phase], stay, { ...input, flight: await flightQuestion(ctx, stay) }) : rows;
}

const keyOf = (stay: Stay, row: Row<TimedMessage>) => jobKey(row.m.id, 'stay', stay._id, row.time, stayDateOf(row.m.id, stay));

/** This message's jobs for the date the stay has now. */
export async function madeFor(ctx: QueryCtx, stay: Stay, message: StayMessage): Promise<Job[]> {
	const version = stayDateOf(message, stay);
	return (await subjectJobs(ctx, 'stay', stay._id)).filter((job) => job.message === message && job.version === version);
}

/**
 * Whether this time of a message had its turn: it has a job, or one for the same date came due as late or later,
 * before the owner changed the times. One that can be opened again has not.
 */
export const hadTurn = (made: readonly Job[], stay: Stay, row: Row<TimedMessage>) =>
	made.some((job) => !opensAgain(job) && (job.key === keyOf(stay, row) || (row.due !== null && job.due >= fromResortClock(row.due))));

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

/** The job for a message of this stay that is due now, with the skipped one it opens again if any; null when it must not go, or had its turn. */
async function newJob(ctx: QueryCtx, stay: Stay, row: Row<TimedMessage>, config: NotificationConfig, now: number): Promise<{ job: WithoutSystemFields<Job>; again?: Job['_id'] } | null> {
	const message = row.m.id, version = stayDateOf(message, stay);
	const due = fromResortClock(row.due!), last = row.last === Infinity ? due + THANKS_MS : fromResortClock(row.last);
	if (now > last || stayRefusal(message, version, stay)) return null;
	const mine = await madeFor(ctx, stay, message);
	if (hadTurn(mine, stay, row) || await saidByToday(ctx, stay, message, mine)) return null;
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
	const next: TickPage | null = phase === 'appointment' ? null : { phase: phase === 'arrival' ? 'departure' : 'appointment', cursor: null };
	const site = await getEffectiveSettings(ctx), config = await readConfig(ctx, row, site), today = resortTodayIso(now);
	const dates = page.dates ?? (phase === 'appointment' ? appointmentDates(config, today) : phaseDates(phase, config, today));
	if (!dates) return next;
	if (phase === 'appointment') {
		const more = await appointmentPage(ctx, { config, policy: guestPolicyFrom(site), since: row.since }, dates, cursor, now);
		return more === null ? null : { phase, cursor: more, dates };
	}
	const stays = await phaseStays(ctx, phase, dates).paginate({ numItems: PAGE, cursor });
	if (stays.page.length) {
		const given = { config, policy: guestPolicyFrom(site), since: row.since, booked: await recentlyBooked(ctx, phase, now) };
		let made = 0;
		for (const stay of stays.page) {
			const jobs = await safely('notification_stay_failed', stay._id, async () => {
				const rows = (await phaseRows(ctx, phase, stay, given, (at) => isNow(at, now))).filter((row) => row.m.on && isNow(row.due, now));
				return await Promise.all(rows.map((row) => newJob(ctx, stay, row, config, now)));
			});
			for (const found of jobs ?? []) if (found) {
				if (found.again) await ctx.db.patch(found.again, found.job);
				await scheduleStep(ctx, found.again ?? await ctx.db.insert('notificationJobs', found.job), now + made++ * APART_MS, now);
			}
		}
	}
	return stays.isDone ? next : { phase, cursor: stays.continueCursor, dates };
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
	for (const job of page.page) if (job.createdAt <= before) await stopJob(ctx, withAnswers(job, now), 'stopped', now);
	return page.isDone ? null : page.continueCursor;
}
