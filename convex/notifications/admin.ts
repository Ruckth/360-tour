import { paginationOptsValidator } from 'convex/server';
import { v } from 'convex/values';
import { Resend } from 'resend';
import { internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { adminAction, adminMutation, adminQuery, canAccessResortDesk, internalMutation } from '../auth/model';
import { readEnv } from '../lib/env';
import { enforceRateLimit } from '../messaging/model';
import { reachReader } from '../pos/model';
import { getEffectiveSettings } from '../settings/model';
import { seenOnArg } from '../shared/customerToday';
import { guestPolicyFrom } from '../shared/guestPolicy';
import { messageLanguage } from '../shared/guestProfileOptions';
import { fromResortClock } from '../shared/notifications/clock';
import { APPOINTMENT_MESSAGES, configFrom, configProblem, notificationConfig, STAY_MESSAGES, type AppointmentMessage, type StayMessage } from '../shared/notifications/types';
import { refuse } from '../shared/refuse';
import { DAY_MS, resortTodayIso } from '../shared/time';
import { coveredNow, jobAppointment, jobRefusal, jobStay, scheduleStep, settingsRow, subjectJobs } from './model';
import { appointmentComing, upcomingAppointments } from './private/appointmentViews';
import { endJob, readConfig } from './private/engine';
import { previewContent, sampleEmail } from './private/sample';
import { phaseDates, phaseRows, phaseStays, recentlyBooked, saidByToday, type Phase } from './private/tick';

/**
 * What goes out, went out and didn't, for the bookings desk. Nothing here returns a message, a link or a
 * provider's words. Contacts show only to people who may see them on the booking itself.
 */
const AHEAD_DAYS = 7;
const MAX_PAGE = 50;
const LISTED = 100;
const phase = v.union(v.literal('arrival'), v.literal('departure'));
type Staff = Parameters<typeof reachReader>[1];

/** The coming messages of one stay in one phase, with those that don't go and why. */
async function comingRows(ctx: QueryCtx, about: Phase, stay: Doc<'bookings'>, given: Parameters<typeof phaseRows>[3], until: number) {
	const now = Date.now(), at = (clock: number | null | undefined) => typeof clock === 'number' ? fromResortClock(clock) : null;
	const wanted = (clock: number | null | undefined) => { const time = at(clock); return time !== null && time > now && time <= until; };
	const rows = (await phaseRows(ctx, about, stay, given, wanted)).filter((row) => row.m.on && (wanted(row.due) || wanted(row.planned)));
	return await Promise.all(rows.map(async (row) => {
		const said = row.due !== null && await saidByToday(ctx, stay, row.m.id);
		return { message: row.m.id, at: said ? null : at(row.due), planned: at(row.planned) ?? at(row.due), note: said ? 'already_sent' as const : row.note ?? null, instead: row.by ?? null };
	}));
}

/**
 * Who gets what in the next 7 days, a page of stays at a time: those that arrive, or those that leave. Works
 * before Start too, as a preview. `draft`: the same with settings not saved yet, so the screen can say who a change touches.
 */
export const upcoming = adminQuery({
	args: { about: v.union(...phase.members, v.literal('appointment')), paginationOpts: paginationOptsValidator, draft: v.optional(notificationConfig), ...seenOnArg },
	handler: async (ctx, { about, paginationOpts, draft }) => {
		const none = { page: [], isDone: true, continueCursor: '' };
		if (!await canAccessResortDesk(ctx, 'bookings') || draft && configProblem(draft)) return none;
		const now = Date.now(), site = await getEffectiveSettings(ctx), row = await settingsRow(ctx), config = draft ? configFrom(draft, site.bookingRules) : await readConfig(ctx, row, site);
		const paging = { ...paginationOpts, numItems: Math.min(paginationOpts.numItems, MAX_PAGE) };
		if (about === 'appointment') return await upcomingAppointments(ctx, { config, policy: guestPolicyFrom(site), since: row?.on ? row.since : undefined }, paging, now, now + AHEAD_DAYS * DAY_MS);
		const dates = phaseDates(about, config, resortTodayIso(now), AHEAD_DAYS);
		if (!dates) return none;
		const page = await phaseStays(ctx, about, dates).paginate(paging);
		const given = { config, policy: guestPolicyFrom(site), since: row?.on ? row.since : undefined, booked: await recentlyBooked(ctx, about, now) };
		const stays = await Promise.all(page.page.map(async (stay) => ({
			bookingId: stay._id, guestName: stay.guestName, checkIn: stay.checkIn, checkOut: stay.checkOut, messages: await comingRows(ctx, about, stay, given, now + AHEAD_DAYS * DAY_MS),
		})));
		return { ...page, page: stays.filter((stay) => stay.messages.length > 0) };
	},
});

const jobView = (job: Doc<'notificationJobs'>) => ({
	id: job._id, message: job.message, state: job.state, reason: job.reason ?? null, at: job.due, createdAt: job.createdAt, locale: job.locale, contactAt: job.contactAt ?? null, contacted: job.contacted ?? null,
	tries: job.tries.map(({ app, at, state, code }) => ({ app, at, state, code: code ?? null })),
});

/** Everything about one stay or appointment: what went out or didn't, a stay's emails of today's kind, and what is still to come. */
export const forSubject = adminQuery({
	args: { subjectType: v.union(v.literal('stay'), v.literal('appointment')), subjectId: v.string(), ...seenOnArg },
	handler: async (ctx, { subjectType, subjectId }) => {
		if (subjectType === 'appointment') {
			const appointmentId = ctx.db.normalizeId('appointments', subjectId);
			const appointment = appointmentId && await canAccessResortDesk(ctx, 'bookings') ? await ctx.db.get(appointmentId) : null;
			if (!appointment) return null;
			const now = Date.now(), site = await getEffectiveSettings(ctx), row = await settingsRow(ctx), config = await readConfig(ctx, row, site);
			const stay = appointment.bookingId ? await ctx.db.get(appointment.bookingId) : null;
			return {
				on: row?.on ?? false, paused: row?.paused !== undefined, messagesOff: stay?.guestEmailsOff === true,
				messages: (await subjectJobs(ctx, subjectType, appointment._id)).map(jobView), emails: [],
				coming: row?.on ? await appointmentComing(ctx, appointment, { config, policy: guestPolicyFrom(site), since: row.since }, now, Infinity) : [],
			};
		}
		const bookingId = ctx.db.normalizeId('bookings', subjectId);
		const stay = bookingId && await canAccessResortDesk(ctx, 'bookings') ? await ctx.db.get(bookingId) : null;
		if (!stay) return null;
		const now = Date.now(), site = await getEffectiveSettings(ctx), row = await settingsRow(ctx), config = await readConfig(ctx, row, site), policy = guestPolicyFrom(site);
		const coming = !row?.on || stay.status !== 'confirmed' ? [] : (await Promise.all((['arrival', 'departure'] as const).map(async (about) =>
			await comingRows(ctx, about, stay, { config, policy, since: row.since, booked: await recentlyBooked(ctx, about, now, stay._id) }, Infinity)))).flat();
		const emails = await ctx.db.query('guestEmailDeliveries').withIndex('by_sourceId_and_kind', (q) => q.eq('sourceId', stay._id)).take(LISTED);
		return {
			on: row?.on ?? false, paused: row?.paused !== undefined, messagesOff: stay.guestEmailsOff === true,
			messages: (await subjectJobs(ctx, subjectType, stay._id)).map(jobView),
			emails: emails.filter((email) => email.kind !== 'notification' && email.kind !== 'owner_confirmed').map(({ kind, state, sentAt, createdAt }) => ({ kind, state, at: sentAt ?? createdAt })),
			coming,
		};
	},
});

async function problemView(ctx: QueryCtx & { operationsAccess: Staff }, reach: ReturnType<typeof reachReader>, job: Doc<'notificationJobs'>) {
	// Cancelled, moved or over since: nobody has to be told this any more.
	const at = job.state === 'failed' ? Math.min(Date.now(), job.last ?? Infinity) : Date.now();
	if (await jobRefusal(ctx, job, at)) return null;
	if (job.subjectType === 'appointment') {
		const listed = await coveredNow(ctx, job, at), appointment = await jobAppointment(ctx, job) ?? listed[0]?.appointment;
		if (!appointment || !listed.length) return null;
		const open = await reach.guestContact(appointment);
		return {
			...jobView(job), last: job.last ?? null, appointmentId: appointment._id, bookingId: appointment.bookingId ?? null, guestName: appointment.guestName,
			appointments: listed.map((item) => ({ appointmentId: item.id, service: item.appointment.serviceNameSnapshot, start: item.at })),
			phone: open ? appointment.guestPhone || null : null, email: open ? appointment.guestEmail ?? null : null,
		};
	}
	const stay = await jobStay(ctx, job);
	if (!stay) return null;
	const open = await reach.guestContact(stay);
	return {
		...jobView(job), last: job.last ?? null, bookingId: stay._id, guestName: stay.guestName, checkIn: stay.checkIn, checkOut: stay.checkOut,
		phone: open ? stay.guestPhone || null : null, email: open ? stay.guestEmail ?? null : null,
	};
}

/** Guests no app reached, whom staff should contact, soonest first; and messages held by a pause. */
export const problems = adminQuery({
	args: seenOnArg,
	handler: async (ctx) => {
		if (!await canAccessResortDesk(ctx, 'bookings')) return { failed: [], held: [], paused: false };
		const reach = reachReader(ctx, ctx.operationsAccess), row = await settingsRow(ctx);
		const list = async (state: 'failed' | 'held') => {
			const jobs = await ctx.db.query('notificationJobs').withIndex('by_state_and_nextAt', (q) => q.eq('state', state).gt('nextAt', Date.now())).take(LISTED);
			return (await Promise.all(jobs.filter((job) => state === 'held' || job.contactAt !== undefined).map((job) => problemView(ctx, reach, job)))).filter((view) => view !== null);
		};
		const [failed, held] = [await list('failed'), await list('held')];
		return { failed: failed.sort((a, b) => a.contactAt! - b.contactAt!), held, paused: row?.paused !== undefined };
	},
});

/** Staff told the guest themselves: it leaves the list. */
export const contacted = adminMutation({
	args: { id: v.id('notificationJobs') },
	returns: v.null(),
	handler: async (ctx, { id }) => {
		if (!await canAccessResortDesk(ctx, 'bookings')) refuse('not_authorized', 'Messages unavailable.');
		const job = await ctx.db.get(id), now = Date.now();
		if (job?.state !== 'failed') refuse('not_found', 'This message is no longer in the list.');
		await ctx.db.patch(id, { contacted: { at: now, by: ctx.admin.email }, nextAt: now });
		return null;
	},
});

/** Sends or skips held messages. One that is no use any more is skipped by itself, also when they choose Send. */
export const decideHeld = adminMutation({
	args: { ids: v.array(v.id('notificationJobs')), send: v.boolean() },
	returns: v.null(),
	handler: async (ctx, { ids, send }) => {
		if (!await canAccessResortDesk(ctx, 'bookings')) refuse('not_authorized', 'Messages unavailable.');
		if (ids.length > MAX_PAGE) refuse('invalid_input', `Choose at most ${MAX_PAGE} messages at once.`);
		const row = await settingsRow(ctx), now = Date.now();
		if (send && (!row?.on || row.paused)) refuse('refused', 'Resume sending first.');
		for (const id of new Set(ids)) {
			const job = await ctx.db.get(id);
			// Someone else decided on it meanwhile.
			if (job?.state !== 'held') continue;
			if (!send) { await endJob(ctx, job, { state: 'skipped', reason: 'staff' }, now); continue; }
			await ctx.db.patch(id, { state: 'due', reason: undefined, nextAt: now });
			await scheduleStep(ctx, id, now, now);
		}
		return null;
	},
});

const messagePreview = v.union(...[...STAY_MESSAGES, ...APPOINTMENT_MESSAGES].map((id) => v.literal(id)));

/** One message as it would read, in one language, with an invented guest: no guest's data. */
export const preview = adminQuery({
	args: { message: messagePreview, locale: messageLanguage },
	handler: async (ctx, { message, locale }) => await previewContent(ctx, message as StayMessage | AppointmentMessage, locale),
});

const TESTS_A_MINUTE = 5;
const stayMessage = v.union(...STAY_MESSAGES.map((id) => v.literal(id)));

export const prepareTest = internalMutation({
	args: { message: stayMessage, locale: messageLanguage, to: v.string() },
	returns: v.union(v.null(), v.object({ from: v.string(), to: v.string(), subject: v.string(), html: v.string(), text: v.string(), replyTo: v.optional(v.string()) })),
	handler: async (ctx, { message, locale, to }) => {
		await enforceRateLimit(ctx, `notification-test:${to}`, TESTS_A_MINUTE, 60_000);
		return await sampleEmail(ctx, message as StayMessage, locale, to);
	},
});

/** Sends the signed-in person a sample of one message, to their own email only. */
export const sendTest = adminAction({
	args: { message: stayMessage, locale: v.optional(messageLanguage) },
	returns: v.object({ ok: v.boolean(), code: v.union(v.null(), v.literal('not_set_up'), v.literal('not_sent')) }),
	handler: async (ctx, { message, locale }): Promise<{ ok: boolean; code: 'not_set_up' | 'not_sent' | null }> => {
		const envelope = await ctx.runMutation(internal.notifications.admin.prepareTest, { message, locale: locale ?? 'en', to: ctx.admin.email });
		if (!envelope) return { ok: false, code: 'not_set_up' };
		try {
			const { data } = await new Resend(readEnv('RESEND_API_KEY')).emails.send(envelope);
			return data?.id ? { ok: true, code: null } : { ok: false, code: 'not_sent' };
		} catch {
			return { ok: false, code: 'not_sent' };
		}
	},
});
