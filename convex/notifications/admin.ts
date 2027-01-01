import { paginationOptsValidator } from 'convex/server';
import { v } from 'convex/values';
import { Resend } from 'resend';
import { internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { adminAction, adminMutation, adminQuery, canAccessResortDesk, deskCustomerQuery, internalMutation, staffQuery } from '../auth/model';
import { readEnv } from '../lib/env';
import { enforceRateLimit } from '../messaging/model';
import { reachReader } from '../pos/model';
import { getEffectiveSettings } from '../settings/model';
import { seenOnArg } from '../shared/customerToday';
import { guestPolicyFrom } from '../shared/guestPolicy';
import { messageLanguage } from '../shared/guestProfileOptions';
import { fromResortClock } from '../shared/notifications/clock';
import { APPOINTMENT_MESSAGES, configProblem, sentNotificationConfig, STAY_MESSAGES, withTimeIds, appId, type App, type AppointmentMessage, type StayMessage } from '../shared/notifications/types';
import { refuse } from '../shared/refuse';
import { customerProfiles, requireReach } from '../pos/model';
import { DAY_MS, resortTodayIso } from '../shared/time';
import { jobRefusal, jobStay, laterArrivals, noteKnown, noteTold, scheduleStep, stillRight, STUCK, subjectJobs } from './model';
import { appointmentComing, guestKey, upcomingAppointments } from './private/appointmentViews';
import { endJob, readConfig } from './private/engine';
import { heardValidator, stayHears, visitHears } from './private/forChange';
import { safely } from './private/safely';
import { previewContent, sampleEmail } from './private/sample';
import { settingsRow } from './private/settingsRow';
import { goesAt } from './private/subjects';
import { stayLine } from './private/line/guest';
import { bookingLink, guestLineAllowed } from './private/line/links';
import { isLeftOut, isNow, madeFor, phaseDates, phaseRows, phaseStays, recentlyBooked, saidByToday, type Phase } from './private/tick';

/**
 * What goes out, went out and didn't, for the bookings desk. Nothing here returns a message, a link or a
 * provider's words. Contacts show only to people who may see them on the booking itself.
 */
const AHEAD_DAYS = 7;
const MAX_PAGE = 50;
/** A list of the desk. Each row costs some ten index ranges, and one call may read 4,096. */
const LISTED = 50;
/** How far the contact list looks past jobs whose booking was cancelled or moved since. */
const SCANNED = 150;
/** Longer than a booking is made ahead: an older one has left the list, however long its message was of use. */
const CONTACT_REACH_MS = 2 * 365 * DAY_MS;
const phase = v.union(v.literal('arrival'), v.literal('departure'));
type Staff = Parameters<typeof reachReader>[1];

/** The coming messages of one stay in one phase, with those that don't go and why. One whose own time is over but that still goes is among them: `at` is when, `planned` its own time. */
async function comingRows(ctx: QueryCtx, about: Phase, stay: Doc<'bookings'>, given: Parameters<typeof phaseRows>[3], until: number) {
	const { config } = given, now = Date.now(), at = (clock: number | null | undefined) => typeof clock === 'number' ? fromResortClock(clock) : null;
	const ahead = (clock: number | null | undefined) => { const time = at(clock); return time !== null && time > now && time <= until; };
	// Those that had their turn have a line of their own among what went out.
	const { rows, jobs } = await phaseRows(ctx, about, stay, given, (row) => row.m.on && (isNow(row, now) || isLeftOut(row, now) || ahead(row.due) || ahead(row.planned)), now);
	const coming = await Promise.all(rows.map(async (row) => {
		const made = madeFor(jobs, stay, row.m.id), said = row.due !== null && await saidByToday(ctx, stay, row.m.id, made), next = isNow(row, now), goes = next ? goesAt(row, stay, config, now) : at(row.due);
		if ((next && (said || goes === null)) || (row.note === 'other_goes' && made.some((job) => job.reason === 'other_goes'))) return null;
		return { message: row.m.id, at: said || goes === null ? null : Math.max(goes, now), planned: at(row.planned) ?? at(row.due), note: said ? 'already_sent' as const : row.note ?? null, instead: row.by ?? null };
	}));
	return coming.filter((row) => row !== null);
}

/**
 * Who gets what in the next 7 days, a page of stays at a time: those that arrive, or those that leave. Works
 * before Start too, as a preview. `draft`: the same with settings not saved yet, so the screen can say who a change touches.
 */
export const upcoming = adminQuery({
	args: { about: v.union(...phase.members, v.literal('appointment')), paginationOpts: paginationOptsValidator, draft: v.optional(sentNotificationConfig), ...seenOnArg },
	handler: async (ctx, { about, paginationOpts, draft }) => {
		const none = { page: [], isDone: true, continueCursor: '' };
		if (!await canAccessResortDesk(ctx, 'bookings') || draft && configProblem(draft)) return none;
		// eslint-disable-next-line convex-queries/no-clock -- delivery: what goes out in the next 7 days; asked again each day through `seenOn`
		const now = Date.now(), site = await getEffectiveSettings(ctx), row = await settingsRow(ctx), saved = await readConfig(ctx, row, site);
		// The draft as it would be saved now: a time that changes counts from this moment.
		let fresh = 0;
		const config = draft ? withTimeIds(draft, saved, () => `draft${fresh++}`, now) : saved;
		const paging = { ...paginationOpts, numItems: Math.min(paginationOpts.numItems, MAX_PAGE) };
		if (about === 'appointment') return await upcomingAppointments(ctx, { config, policy: guestPolicyFrom(site), since: row?.on ? row.since : now }, paging, now, now + AHEAD_DAYS * DAY_MS);
		const dates = phaseDates(about, config, resortTodayIso(now), AHEAD_DAYS);
		if (!dates) return none;
		const page = await phaseStays(ctx, about, dates).paginate(paging);
		const given = { config, policy: guestPolicyFrom(site), since: row?.on ? row.since : now, booked: await recentlyBooked(ctx, about, now) };
		const stays = await Promise.all(page.page.map(async (stay) => ({
			bookingId: stay._id, person: String(stay.customerId ?? stay._id), guestName: stay.guestName, checkIn: stay.checkIn, checkOut: stay.checkOut,
			/** null: something on this stay is broken, and its timed messages don't go either. */
			messages: await safely('notification_stay_failed', stay._id, () => comingRows(ctx, about, stay, given, now + AHEAD_DAYS * DAY_MS)),
		})));
		return { ...page, page: stays.filter(({ messages }) => messages === null || messages.length > 0) };
	},
});

const jobView = (job: Doc<'notificationJobs'>) => ({
	id: job._id, message: job.message, state: job.state, reason: job.reason ?? null, at: job.due, createdAt: job.createdAt, locale: job.locale, contactAt: job.contactAt ?? null, contacted: job.contacted ?? null,
	tries: job.tries.map(({ app, at, state, code }) => ({ app, at, state, code: code ?? null })),
});

async function lineEnded(ctx: QueryCtx, stay: Doc<'bookings'>) {
	// Only where LINE was on: a guest linked it, or the booking's chat gets messages there now.
	if (!await bookingLink(ctx, stay._id) && !await guestLineAllowed(ctx)) return null;
	const line = await stayLine(ctx, stay);
	return !line.ok && line.code === 'guest_changed' ? 'contact_changed' as const : null;
}

/** Everything about one stay or appointment: what went out or didn't, a stay's emails of today's kind, and what is still to come (`coming` null: something on it is broken). */
export const forSubject = adminQuery({
	right: ['operations', 'bookings'],
	args: { subjectType: v.union(v.literal('stay'), v.literal('appointment')), subjectId: v.string(), ...seenOnArg },
	handler: async (ctx, { subjectType, subjectId }) => {
		if (subjectType === 'appointment') {
			const appointmentId = ctx.db.normalizeId('appointments', subjectId);
			const appointment = appointmentId && await canAccessResortDesk(ctx, 'bookings') ? await ctx.db.get(appointmentId) : null;
			if (!appointment) return null;
			// eslint-disable-next-line convex-queries/no-clock -- delivery: what is still to go out for this visit
			const now = Date.now(), site = await getEffectiveSettings(ctx), row = await settingsRow(ctx), config = await readConfig(ctx, row, site);
			const stay = appointment.bookingId ? await ctx.db.get(appointment.bookingId) : null;
			return {
				on: row?.on ?? false, paused: row?.paused !== undefined, messagesOff: stay?.guestEmailsOff === true,
				lineEnded: stay ? await lineEnded(ctx, stay) : null,
				messages: (await subjectJobs(ctx, subjectType, appointment._id)).map((job) => ({ ...jobView(job), instead: null })), emails: [],
				coming: row?.on ? await safely('notification_appointment_failed', appointment._id, () => appointmentComing(ctx, appointment, { config, policy: guestPolicyFrom(site), since: row.since }, now, Infinity)) : [],
			};
		}
		const bookingId = ctx.db.normalizeId('bookings', subjectId);
		const stay = bookingId && await canAccessResortDesk(ctx, 'bookings') ? await ctx.db.get(bookingId) : null;
		if (!stay) return null;
		// eslint-disable-next-line convex-queries/no-clock -- delivery: what is still to go out for this stay
		const now = Date.now(), site = await getEffectiveSettings(ctx), row = await settingsRow(ctx), config = await readConfig(ctx, row, site), policy = guestPolicyFrom(site);
		const coming = !row?.on || stay.status !== 'confirmed' ? [] : await safely('notification_stay_failed', stay._id, async () => (await Promise.all((['arrival', 'departure'] as const).map(async (about) =>
			await comingRows(ctx, about, stay, { config, policy, since: row.since, booked: await recentlyBooked(ctx, about, now, stay._id) }, Infinity)))).flat());
		const emails = await ctx.db.query('guestEmailDeliveries').withIndex('by_sourceId_and_kind', (q) => q.eq('sourceId', stay._id)).take(LISTED);
		const jobs = await subjectJobs(ctx, subjectType, stay._id);
		return {
			on: row?.on ?? false, paused: row?.paused !== undefined, messagesOff: stay.guestEmailsOff === true,
			// Their LINE no longer gets this booking: its phone and email, or its customer, are another's now.
			lineEnded: await lineEnded(ctx, stay),
			/** `instead`: the message that went or goes in place of one left out (`other_goes`). */
			messages: jobs.map((job) => ({ ...jobView(job), instead: job.reason === 'other_goes' ? laterArrivals(jobs, job.message, job.version)[0]?.message ?? null : null })),
			emails: emails.filter((email) => email.kind !== 'notification' && email.kind !== 'owner_confirmed').map(({ kind, state, sentAt, createdAt }) => ({ kind, state, at: sentAt ?? createdAt })),
			coming,
		};
	},
});

type Job = Doc<'notificationJobs'>;
const isStuck = (job: Job) => (job.state === 'due' || job.state === 'trying') && (job.restarts ?? 0) >= STUCK;

/** When a message in the list is judged. One whose time is over as of then, and one that went out as of its first try: what it said counts, not the time. */
function asOf(job: Job, now: number) {
	const last = job.last ?? Infinity, tried = job.state === 'unsure' || now > last ? job.tries.map((item) => item.at) : [];
	return job.state === 'failed' || job.state === 'unsure' ? Math.min(now, last, ...tried) : now;
}

async function problemView(ctx: QueryCtx & { operationsAccess: Staff }, reach: ReturnType<typeof reachReader>, job: Doc<'notificationJobs'>) {
	// Cancelled, moved or over since: nobody has to be told this any more.
	const at = asOf(job, Date.now());
	if (await jobRefusal(ctx, job, at)) return null;
	if (job.subjectType === 'appointment') {
		// Whose contact it shows: one it lists still, never somebody who has the job's own by now.
		const listed = await stillRight(ctx, job, at), appointment = (listed.find((item) => item.id === job.subjectId) ?? listed[0])?.appointment;
		if (!appointment) return null;
		const open = await reach.guestContact(appointment);
		return {
			...jobView(job), last: job.last ?? null, person: await guestKey(ctx, appointment), appointmentId: appointment._id, bookingId: appointment.bookingId ?? null, guestName: appointment.guestName,
			appointments: listed.map((item) => ({ appointmentId: item.id, service: item.appointment.serviceNameSnapshot, start: item.at })),
			phone: open ? appointment.guestPhone || null : null, email: open ? appointment.guestEmail ?? null : null,
		};
	}
	const stay = await jobStay(ctx, job);
	if (!stay) return null;
	const open = await reach.guestContact(stay);
	return {
		...jobView(job), last: job.last ?? null, person: String(stay.customerId ?? stay._id), bookingId: stay._id, guestName: stay.guestName, checkIn: stay.checkIn, checkOut: stay.checkOut,
		phone: open ? stay.guestPhone || null : null, email: open ? stay.guestEmail ?? null : null,
	};
}

/**
 * Guests staff should contact, soonest first: no app reached them (`failed`), or none can tell (`unsure`); messages
 * that are stuck on something broken, which the engine still tries; and messages held by a pause. `more`: there are
 * others behind those of a list. `heldOnly` reads that last list alone and leaves the others empty.
 */
export const problems = adminQuery({
	right: ['operations', 'bookings'],
	args: { ...seenOnArg, heldOnly: v.optional(v.boolean()) },
	handler: async (ctx, { heldOnly }) => {
		const more = { failed: false, unsure: false, stuck: false, held: false };
		if (!await canAccessResortDesk(ctx, 'bookings')) return { failed: [], unsure: [], stuck: [], held: [], more, paused: false };
		const reach = reachReader(ctx, ctx.operationsAccess), row = await settingsRow(ctx), jobs = ctx.db.query('notificationJobs');
		// eslint-disable-next-line convex-queries/no-clock -- delivery: messages that should have gone out by now
		const now = Date.now();
		/** The first `LISTED` there is still something to show for, among at most `most` of those found. */
		const list = async (kind: keyof typeof more, found: Job[], most = LISTED, shown: (job: Job) => boolean = () => true) => {
			const views = [];
			let looked = 0;
			for (; looked < Math.min(found.length, most) && views.length < LISTED; looked++) {
				const job = found[looked]!;
				const view = shown(job) ? await safely('notification_job_failed', job._id, () => problemView(ctx, reach, job)) : null;
				if (view) views.push(view);
			}
			more[kind] = looked < found.length;
			return views;
		};
		// A job whose time in the list is over is passed by in the query, so it takes no place.
		const toContact = async (state: 'failed' | 'unsure') => heldOnly ? [] : await list(state, await jobs
			.withIndex('by_state_and_contacted_and_contactAt', (q) => q.eq('state', state).eq('contacted', undefined).gt('contactAt', now - CONTACT_REACH_MS))
			.filter((q) => q.gt(q.field('nextAt'), now)).take(SCANNED + 1), SCANNED);
		const failed = await toContact('failed'), unsure = await toContact('unsure');
		const stuck = heldOnly ? [] : await list('stuck', await jobs.withIndex('by_restarts', (q) => q.gte('restarts', STUCK)).take(LISTED + 1), LISTED, isStuck);
		const held = await list('held', await jobs.withIndex('by_state_and_nextAt', (q) => q.eq('state', 'held').gt('nextAt', now)).take(LISTED + 1));
		return { failed, unsure, stuck, held, more, paused: row?.paused !== undefined };
	},
});

/** Staff told the guest themselves: it leaves the list. */
export const contacted = adminMutation({
	right: ['operations', 'bookings'],
	args: { id: v.id('notificationJobs') },
	returns: v.null(),
	handler: async (ctx, { id }) => {
		if (!await canAccessResortDesk(ctx, 'bookings')) refuse('not_authorized', 'Messages unavailable.');
		const job = await ctx.db.get(id), now = Date.now();
		if (!job || (job.state !== 'failed' && job.state !== 'unsure' && !isStuck(job))) refuse('not_found', 'This message is no longer in the list.');
		// What it lists they have heard, from staff.
		if (job.subjectType === 'appointment') await noteTold(ctx, id, await stillRight(ctx, job, asOf(job, now)), now);
		// Stuck: the guest knows now, so the engine stops trying.
		if (isStuck(job)) await endJob(ctx, job, { state: 'failed', tries: job.tries }, now);
		await ctx.db.patch(id, { contacted: { at: now, by: ctx.admin.email }, nextAt: now });
		return null;
	},
});

/** Sends or skips held messages. One that is no use any more is skipped by itself, also when they choose Send. */
export const decideHeld = adminMutation({
	right: ['operations', 'bookings'],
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
			if (!send) {
				// Staff say nothing of a booking the guest made: they know of it.
				if (job.message === 'booked') await noteKnown(ctx, id, await stillRight(ctx, job, now), now);
				await endJob(ctx, job, { state: 'skipped', reason: 'staff' }, now);
				continue;
			}
			await ctx.db.patch(id, { state: 'due', reason: undefined, nextAt: now });
			await scheduleStep(ctx, id, now, now);
		}
		return null;
	},
});

/** Stays on one bill the till's message box looks at. */
const TILL_STAYS = 5;

const anyMessage = v.union(...[...STAY_MESSAGES, ...APPOINTMENT_MESSAGES].map((id) => v.literal(id)));

/** One message as it would read, in one language, with an invented guest: no guest's data. */
/** Before staff save a change to a stay: who would hear of it (private/forChange). */
export const beforeStayChange = adminQuery({
	right: ['operations', 'bookings'],
	args: { bookingId: v.id('bookings'), message: v.union(v.literal('confirmed'), v.literal('changed'), v.literal('cancelled')), email: v.optional(v.string()), phone: v.optional(v.string()) },
	returns: heardValidator,
	handler: async (ctx, { bookingId, message, ...contact }) => {
		const stay = await ctx.db.get(bookingId);
		return stay ? await stayHears(ctx, stay, message, contact) : null;
	},
});

/**
 * How the till's "send the guest a booking payment message" box starts, while booking messages are on: ticked when
 * the message this payment sends is on and an app reaches the guest. Null while they are off: the box is as before.
 * A cashier may not read the stay, so this answers yes or no and the apps, never a contact.
 */
export const tillPaymentChoice = staffQuery({
	capability: 'checkout',
	args: { bookingIds: v.array(v.id('bookings')), today: v.string() },
	returns: v.union(v.null(), v.object({ on: v.boolean(), apps: v.array(appId) })),
	handler: async (ctx, { bookingIds, today }) => {
		const apps = new Set<App>();
		let sending = false;
		for (const bookingId of bookingIds.slice(0, TILL_STAYS)) {
			const stay = await ctx.db.get(bookingId);
			// The first payment confirms the stay; a later one sends the receipt.
			const heard = stay ? await stayHears(ctx, stay, stay.status === 'confirmed' ? 'receipt' : 'confirmed') : null;
			if (!heard) continue;
			sending = true;
			if (stay!.checkIn >= today) for (const app of heard.apps) apps.add(app);
		}
		return sending ? { on: apps.size > 0, apps: [...apps] } : null;
	},
});

/** `start`: the time it would be moved to; null: cancelled. */
const visitChange = { appointmentId: v.id('appointments'), start: v.union(v.number(), v.null()), staffId: v.optional(v.id('staff')) };

export const beforeVisitChange = adminQuery({
	args: visitChange,
	returns: heardValidator,
	handler: async (ctx, { appointmentId, start, staffId }) => {
		const appointment = await ctx.db.get(appointmentId);
		return appointment ? await visitHears(ctx, appointment, start, staffId) : null;
	},
});

/** The same on the customer page, for someone who may book there. */
export const beforeCustomerVisitChange = deskCustomerQuery({
	capability: 'operations',
	permission: 'book',
	args: { customerId: v.id('customers'), ...visitChange },
	returns: heardValidator,
	handler: async (ctx, { customerId, appointmentId, start, staffId }) => {
		await requireReach(ctx, ctx.staff, customerId);
		const appointment = await ctx.db.get(appointmentId);
		const theirs = appointment?.attendeeId && (await customerProfiles(ctx, customerId)).some((profile) => profile._id === appointment.attendeeId);
		return appointment && theirs ? await visitHears(ctx, appointment, start, staffId) : null;
	},
});

export const preview = adminQuery({
	args: { message: anyMessage, locale: messageLanguage },
	handler: async (ctx, { message, locale }) => await previewContent(ctx, message as StayMessage | AppointmentMessage, locale),
});

const TESTS_A_MINUTE = 5;

export const prepareTest = internalMutation({
	args: { message: anyMessage, locale: messageLanguage, to: v.string() },
	returns: v.union(v.null(), v.object({ from: v.string(), to: v.string(), subject: v.string(), html: v.string(), text: v.string(), replyTo: v.optional(v.string()) })),
	handler: async (ctx, { message, locale, to }) => {
		await enforceRateLimit(ctx, `notification-test:${to}`, TESTS_A_MINUTE, 60_000);
		return await sampleEmail(ctx, message as StayMessage | AppointmentMessage, locale, to);
	},
});

/** Sends the signed-in person a sample of one message, to their own email only. */
export const sendTest = adminAction({
	args: { message: anyMessage, locale: v.optional(messageLanguage) },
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
