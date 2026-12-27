/**
 * The only file of this domain others import. It stays light: the engine itself uses the models of bookings,
 * services and visits, so nothing here may reach it (import cycles). It starts through `run.step`.
 */
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { maintenancePaused } from '../lib/maintenance';
import { MESSAGE_LANGUAGES, type MessageLanguage } from '../shared/guestProfileOptions';
import { chatLanguage, messageLocale } from '../shared/notifications/details';
import { stayRefusal } from '../shared/notifications/stay';
import { needsServiceDeposit } from '../shared/serviceRange';
import { appointmentRefusal, GATHER_MS, hasContact, isBooked, sameGuest } from '../shared/notifications/appointment';
import { outcome, type TryState } from '../shared/notifications/rules';
import { APPOINTMENT_MESSAGES, MESSAGE_KINDS, STAY_MESSAGES, TELLS, WHATSAPP_WORDING_VERSION, type AppointmentEvent, type AppointmentMessage, type MessageAbout, type StayEvent, type StayMessage, type SubjectType, type WhatsappUpdates } from '../shared/notifications/types';
import { isKnownZone } from '../shared/notifications/zones';
import { canonicalPhone } from '../shared/phone';
import { DAY_MS, resortMidnight } from '../shared/time';
import { normalizeEmail } from '../shared/validation';
import { removeGuestLine } from './private/line/links';
import { settingsRow } from './private/settingsRow';
import { staffRefusal } from './private/staff/refusal';
import { endEmailStop, recordStop, stoppedSince, whatsappAnswer } from './private/stops';
import { receiptNews, whatsappReply, whatsappStop, whatsappStopSignal, withFreshAbout, type Receipt } from './private/whatsapp/inbound';
import { whatsappReady } from './private/whatsappReady';

export { notifyStaff, staffTold } from './private/staff/events';
export { answerLinkCode } from './private/staff/webhook';
export { forgetLine, lineStop } from './private/line/links';
export { lineReply } from './private/line/reply';
export { whatsappAnswer, whatsappReady, whatsappReply, whatsappStop, whatsappStopSignal, withFreshAbout };

type Job = Doc<'notificationJobs'>;
type Read = Pick<QueryCtx, 'db'>;

/** A try with no answer by then is not coming back: longer than the email outbox takes for its four attempts and its sweep. */
export const TRY_LIMIT_MS = 2 * 60 * 60_000;
/** Started again this often without one step that finished, a job is stuck: staff see it while the engine keeps trying. Ten minutes apart, so within the hour. */
export const STUCK = 3;

/** Whether the owner has started sending. Off, every caller does what the app always did. */
export const engineOn = async (ctx: Read) => !maintenancePaused() && (await settingsRow(ctx))?.on === true;

type Guest = { customerId?: string; guestPhone: string; guestEmail?: string };
/** The same person on every booking, for the hours between two messages. */
export function personOf(guest: Guest, otherwise: string): string {
	if (guest.customerId) return `customer:${guest.customerId}`;
	const phone = canonicalPhone(guest.guestPhone), email = normalizeEmail(guest.guestEmail ?? '');
	return phone ? `phone:${phone}` : email ? `email:${email}` : otherwise;
}

/** The language this record has for its guest, chosen or else noticed; undefined when nothing says. */
const ownLanguage = (record: { guestLocale?: MessageLanguage; noticedLocale?: MessageLanguage }) => record.guestLocale ?? record.noticedLocale;
/** The guest's own language: chosen, else noticed, else English. The one place new messages read it from; today's emails read only what was chosen. */
export const guestLanguage = messageLocale;
export const languageOf = (language: 'guest' | 'en', record: Parameters<typeof messageLocale>[0]): MessageLanguage => language === 'guest' ? guestLanguage(record) : 'en';

/** `time`: the id of the message's time, never its place in the list, which the owner can change; 0 for a message that goes when something happens. */
export const jobKey = (message: string, subjectType: SubjectType, subjectId: string, time: string | 0, version: string) => `${message}:${subjectType}:${subjectId}:${time}:${version}`;

const jobByKey = (ctx: Read, key: string) => ctx.db.query('notificationJobs').withIndex('by_key', (q) => q.eq('key', key)).first();

/** A subject's messages, oldest first. A booking has a handful for each of its dates. */
const SUBJECT_JOBS = 200;
export const subjectJobs = (ctx: Read, subjectType: SubjectType, subjectId: string) =>
	ctx.db.query('notificationJobs').withIndex('by_subjectType_and_subjectId', (q) => q.eq('subjectType', subjectType).eq('subjectId', subjectId)).take(SUBJECT_JOBS);

/** Runs a job's next step now, or at `at`. */
export async function scheduleStep(ctx: MutationCtx, jobId: Id<'notificationJobs'>, at: number, now: number) {
	await ctx.scheduler.runAfter(Math.max(0, at - now), internal.notifications.run.step, { jobId });
}

/** The first confirmation of a stay has one key for good; one after it was reopened has the revision's. */
const FIRST = 'first';

/**
 * Tells the guest that their stay is confirmed, changed or cancelled, in the transaction that writes it.
 * False when sending is off, or when the stay was entered without telling the guest: the caller then does
 * what the app always did. `again`: confirmed once more after it was cancelled.
 */
export async function notifyStay(ctx: MutationCtx, bookingId: Id<'bookings'>, message: StayEvent, { again = false } = {}): Promise<boolean> {
	const row = maintenancePaused() ? null : await settingsRow(ctx);
	const stay = row?.on ? await ctx.db.get(bookingId) : null;
	if (!row || !stay || stay.guestEmailsOff) return false;
	const version = message === 'confirmed' && !again ? FIRST : String(stay.revision ?? 0), key = jobKey(message, 'stay', bookingId, 0, version);
	if (await jobByKey(ctx, key)) return true;
	const now = Date.now(), on = row.config.messages[message]?.on ?? true;
	const useful = message === 'cancelled' ? now + 7 * DAY_MS : resortMidnight(stay.checkOut) + DAY_MS;
	const jobId = await ctx.db.insert('notificationJobs', {
		key, message, audience: 'guest', subjectType: 'stay', subjectId: bookingId, version, person: personOf(stay, `stay:${bookingId}`),
		locale: languageOf(row.config.language, stay), due: now, last: Math.max(useful, now + DAY_MS), tries: [], nextAt: now, createdAt: now,
		...(on ? { state: 'due' } : { state: 'skipped', reason: 'off' }),
	});
	if (on) await scheduleStep(ctx, jobId, now, now);
	return true;
}

/** The message that last confirmed this stay; null when none did while sending was on. */
export async function stayConfirmation(ctx: Read, bookingId: Id<'bookings'>): Promise<Job | null> {
	const jobs = (await subjectJobs(ctx, 'stay', bookingId)).filter((job) => job.message === 'confirmed');
	return jobs[jobs.length - 1] ?? null;
}

/** Deletes a deleted booking's messages; a step already on its way finds nothing. */
export async function removeNotifications(ctx: MutationCtx, subjectType: SubjectType, subjectId: string) {
	if (subjectType === 'stay') await removeGuestLine(ctx, subjectId);
	// Staff messages about it are `day` subjects under the same id.
	for (const job of [...await subjectJobs(ctx, subjectType, subjectId), ...await subjectJobs(ctx, 'day', subjectId)]) {
		for (const send of await ctx.db.query('whatsappSends').withIndex('by_jobId', (q) => q.eq('jobId', job._id)).take(10)) await ctx.db.delete(send._id);
		for (const send of await ctx.db.query('staffSends').withIndex('by_jobId', (q) => q.eq('jobId', job._id)).take(20)) await ctx.db.delete(send._id);
		await ctx.db.delete(job._id);
	}
}

const isStayMessage = (message: Job['message']): message is StayMessage => (STAY_MESSAGES as readonly string[]).includes(message);

/** The stay a job is about; null when it was deleted. */
export async function jobStay(ctx: Read, job: Pick<Job, 'subjectType' | 'subjectId'>) {
	const bookingId = job.subjectType === 'stay' ? ctx.db.normalizeId('bookings', job.subjectId) : null;
	return bookingId ? await ctx.db.get(bookingId) : null;
}

/** Whether this guest asked for everything about them to be erased: nothing goes to them, also before the erasing gets to this booking. */
export async function isErased(ctx: Read, { customerId }: Pick<Doc<'bookings'>, 'customerId'>) {
	const customer = customerId ? await ctx.db.get(customerId) : null;
	return customer?.erasingAt !== undefined || customer?.erasedAt !== undefined;
}

/** The messages about the arrival on this date that come after this one and had their turn, or are having it, the last first: this one must not follow them. */
export function laterArrivals(jobs: readonly Job[], message: Job['message'], version: string): Job[] {
	const order = (id: Job['message']) => MESSAGE_KINDS[id].order ?? 0;
	return order(message) ? jobs.filter((job) => order(job.message) > order(message) && job.version === version && !opensAgain(job)).sort((a, b) => order(b.message) - order(a.message)) : [];
}

/** Why this message must not go (any more), read from what it is about as that is now; null when it may. Asked before every try. */
export async function jobRefusal(ctx: Read, job: Job, now: number): Promise<string | null> {
	if (job.audience === 'staff') return await staffRefusal(ctx, job, now);
	if (job.subjectType === 'appointment') return await appointmentJobRefusal(ctx, job, now);
	const stay = await jobStay(ctx, job);
	if (!stay || !isStayMessage(job.message)) return 'gone';
	if (await isErased(ctx, stay)) return 'erased';
	const refusal = stayRefusal(job.message, job.version, stay);
	if (refusal) return refusal;
	// Two changes in a row: the later message has the details of both.
	if (job.message === 'changed' && (await subjectJobs(ctx, 'stay', job.subjectId)).some((other) => other.message === 'changed' && other._creationTime > job._creationTime)) return 'replaced';
	// One still to come is left out for a later one about the arrival; one that ended without reaching them stays on the staff's list.
	const open = job.state === 'due' || job.state === 'trying' || job.state === 'held';
	if (open && MESSAGE_KINDS[job.message].order && laterArrivals(await subjectJobs(ctx, 'stay', job.subjectId), job.message, job.version).length) return 'other_goes';
	// Last: being late is a reason to call them only when they should have heard of it.
	return job.last !== undefined && now > job.last ? 'too_late' : null;
}

/**
 * Why the email outbox must not make another attempt for this job. Pause holds an email that is still
 * waiting for one; Stop lets it finish. Staff who send it again themselves are not held back by a pause.
 */
export async function attemptRefusal(ctx: Read, jobId: Id<'notificationJobs'>, recipient: string, byStaff: boolean, now: number): Promise<string | null> {
	const job = await ctx.db.get(jobId);
	if (!job) return 'gone';
	const refusal = await jobRefusal(ctx, job, now);
	if (refusal) return refusal;
	const record = job.subjectType === 'appointment' ? await jobAppointment(ctx, job) : await jobStay(ctx, job);
	if (normalizeEmail(record?.guestEmail ?? '') !== normalizeEmail(recipient)) return 'recipient_changed';
	// One of several listed has changed: the message is written again without it, or with its new time.
	if (job.covers && (await coveredNow(ctx, job, now)).length < job.covers.length) return 'rewrite';
	const row = byStaff ? null : await settingsRow(ctx);
	return row?.on && row.paused ? 'paused' : null;
}

/** Codes of a try that says nothing about the app: it went nowhere, so the same app may be tried again. `reopened`: left out before the message was opened again. */
const AGAIN = new Set(['recipient_changed', 'paused', 'reopened', 'rewrite', 'off']);
export const counts = (item: Job['tries'][number]) => (item.state !== 'failed' && item.state !== 'skipped') || !AGAIN.has(item.code ?? '');

/** Whether an app really took it, or was asked to. */
export const wasTried = (job: Job) => job.tries.some((item) => counts(item) && item.state !== 'skipped');

/** Why a message was skipped that can change back: how the stay was then, another going in its place, or the message being off. */
const PASSING = new Set(['moved', 'cancelled', 'not_confirmed', 'already_here', 'already_left', 'over', 'nothing_to_say', 'other_goes', 'messages_off', 'off']);
/** Whether a skipped message goes after all when it is due again: nobody decided against it, and no app ever tried it. */
export const opensAgain = (job: Job) => job.state === 'skipped' && PASSING.has(job.reason ?? '') && !wasTried(job);

const REACHED: Partial<Record<TryState, number>> = { unsure: 1, sent: 2, delivered: 3, read: 4 };

/** News about a try can come twice and in any order: it never goes back from what is known to have arrived. */
function isNews(from: TryState, to: TryState) {
	if (from === 'sending') return true;
	if (from === 'failed' || from === 'skipped') return false;
	return to === 'failed' ? from === 'sent' || from === 'unsure' : (REACHED[to] ?? 0) > (REACHED[from] ?? 0);
}

/** The only way a try ends, and how later news about it comes in. The next app starts in the job's next step. */
export async function finishTry(
	ctx: MutationCtx, jobId: Id<'notificationJobs'>, index: number, result: { state: Exclude<TryState, 'sending'>; code?: string }, now = Date.now(),
): Promise<void> {
	const job = await ctx.db.get(jobId), current = job?.tries[index];
	if (!job || !current || !isNews(current.state, result.state)) return;
	const tries = job.tries.map((item, i) => i === index ? { app: item.app, at: item.at, ...result } : item);
	// It did not arrive after all: `unsure` and then failed, or an email that came back when no other app told them.
	// Another app may still do so. Not after staff sent an ended message once more (`sending` in an ended job): that
	// was only that one.
	// Nor after staff told them.
	const arrived = outcome(tries, (app) => TELLS[app]) === 'sent', untold = !job.contacted && (job.state === 'unsure' || (job.state === 'sent' && !arrived));
	if (job.state === 'trying' || (untold && result.state === 'failed' && current.state !== 'sending')) {
		await ctx.db.patch(jobId, { tries, state: 'trying', nextAt: now });
		await scheduleStep(ctx, jobId, now, now);
		return;
	}
	await ctx.db.patch(jobId, { tries, ...(arrived && job.state !== 'sent' && job.state !== 'held' ? { state: 'sent', reason: undefined, contactAt: undefined, nextAt: now } : {}) });
	// It ended, but its My trip link may have been in what did not arrive.
	if (result.state === 'failed' && job.tripGrantId) await scheduleStep(ctx, jobId, now, now);
}

/** A receipt from Meta about a booking message on WhatsApp; false when it is about something else. News for a message another app has told since only changes the record. */
export async function whatsappReceipt(ctx: MutationCtx, receipt: Receipt): Promise<boolean> {
	const news = await receiptNews(ctx, receipt);
	if (!news) return false;
	await finishTry(ctx, news.jobId, news.index, news.result);
	if (news.result.code === 'text_refused') await ctx.scheduler.runAfter(0, internal.notifications.whatsapp.readTexts, {});
	return true;
}

/** An email came back, or its reader called it spam: this address gets no more messages from here. */
export async function emailCameBack(ctx: MutationCtx, address: string, why: 'returned' | 'complained', now = Date.now()): Promise<void> {
	// The outbox forgets the address of a guest who was erased.
	if (address) await recordStop(ctx, 'email', normalizeEmail(address), now, why);
}
/** Staff send to an address that came back once more: they know it works now. Someone who called our email spam still gets none. */
export const emailWorksAgain = async (ctx: MutationCtx, address: string) => await endEmailStop(ctx, address, 'returned');
/** A guest was erased: their email address is not kept, not even to leave it alone. */
export const forgetEmail = async (ctx: MutationCtx, address: string) => await endEmailStop(ctx, address);

/** Whether this record already has a yes that still counts. After a stop, the guest can say yes again. */
export const hasWhatsappYes = async (ctx: Read, record: { guestPhone: string; whatsappUpdates?: WhatsappUpdates }) =>
	record.whatsappUpdates !== undefined && await stoppedSince(ctx, record.guestPhone, record.whatsappUpdates) === null;

/** A yes recorded now, by `guest` or a staff email. */
export const whatsappYes = (by: string): WhatsappUpdates => ({ at: Date.now(), wording: WHATSAPP_WORDING_VERSION, by });
/** What a stay or appointment keeps when its guest says yes, or when staff take the yes away: always one of the two. */
export const saidYes = (yes: WhatsappUpdates) => ({ whatsappUpdates: yes, whatsappRefused: undefined });
export const tookYesAway = (by: string) => ({ whatsappUpdates: undefined, whatsappRefused: { at: Date.now(), by } });

/**
 * The fields a new or confirmed booking takes from what the guest's client or chat told. Only what is usable
 * comes back (a known language and zone, a yes while WhatsApp is ready), so patching with it never clears one.
 * `guestLocale`, the chosen language, is each caller's own business.
 */
export async function guestDetailFields(ctx: QueryCtx, input: { noticedLocale?: string; timeZone?: string; whatsappUpdates?: boolean }) {
	const noticedLocale: MessageLanguage | undefined = MESSAGE_LANGUAGES.find((locale) => locale === input.noticedLocale);
	return {
		...(noticedLocale ? { noticedLocale } : {}),
		...(input.timeZone && isKnownZone(input.timeZone) ? { guestTimeZone: input.timeZone } : {}),
		...(input.whatsappUpdates && await whatsappReady(ctx) ? { whatsappUpdates: whatsappYes('guest') } : {}),
	};
}

/** The guest's language and zone as a chat tells them. */
export async function chatGuestDetails(ctx: QueryCtx, sessionId: Id<'conversations'>): Promise<{ locale?: MessageLanguage; timeZone?: string }> {
	const session = await ctx.db.get(sessionId);
	if (!session) return {};
	const lines = await ctx.db.query('messages')
		.withIndex('by_sessionId_and_role_and_timestamp', (q) => q.eq('sessionId', sessionId).eq('role', 'user'))
		.order('desc').take(10);
	const locale = chatLanguage({ words: lines.map((line) => line.content).join('\n'), path: session.currentPath, browserLanguage: session.browserLanguage });
	return { ...(locale ? { locale } : {}), ...(session.timeZone ? { timeZone: session.timeZone } : {}) };
}

// ---------------------------------------------------------------------------------------------
// Appointments. Every write of one passes here: the insert and `recordAppointmentChange`.

type Appointment = Doc<'appointments'>;
export const isAppointmentMessage = (message: Job['message']): message is AppointmentMessage => (APPOINTMENT_MESSAGES as readonly string[]).includes(message);

/** The appointment a job is about; null when it was deleted. */
export async function jobAppointment(ctx: Read, job: Pick<Job, 'subjectType' | 'subjectId'>) {
	const id = job.subjectType === 'appointment' ? ctx.db.normalizeId('appointments', job.subjectId) : null;
	return id ? await ctx.db.get(id) : null;
}

/** The stay an appointment belongs to. */
export const appointmentStay = async (ctx: Read, appointment: Appointment) => appointment.bookingId ? await ctx.db.get(appointment.bookingId) : null;

/** What a guest's line was about, for staff who read it: the villa and dates of the stay, or the service and its time. Null once it was deleted. */
export async function aboutBooking(ctx: Read, about: MessageAbout) {
	const stay = await jobStay(ctx, about), appointment = stay ? null : await jobAppointment(ctx, about);
	if (stay) return { name: (await ctx.db.get(stay.propertyId))?.name ?? null, checkIn: stay.checkIn, checkOut: stay.checkOut };
	return appointment && { name: appointment.serviceNameSnapshot, start: appointment.start };
}

/**
 * Who a message about an appointment is written to: the person on the calendar, else the stay's customer when
 * the appointment has the stay's own contact.
 */
export function appointmentCustomer(appointment: Appointment, stay: Doc<'bookings'> | null) {
	if (appointment.attendeeId) return appointment.attendeeId;
	return stay && sameGuest(appointment, { guestPhone: stay.guestPhone, guestEmail: stay.guestEmail }) ? stay.customerId : undefined;
}

/** The appointment's own language, else its stay's, else the one the customer saved, else English. */
export async function appointmentLanguage(ctx: Read, appointment: Appointment, stay: Doc<'bookings'> | null): Promise<MessageLanguage> {
	const own = ownLanguage(appointment) ?? (stay ? ownLanguage(stay) : undefined);
	if (own) return own;
	const customerId = appointment.attendeeId ?? stay?.customerId;
	const saved = customerId ? await ctx.db.query('guestStayPreferences').withIndex('by_customerId', (q) => q.eq('customerId', customerId)).first() : null;
	return saved?.messageLanguage ?? 'en';
}

/** Why this appointment gets no message of this kind now; null when it does. `at`: the start the message is about. */
export async function appointmentBlocker(ctx: Read, message: AppointmentMessage, at: number, appointment: Appointment, now: number): Promise<string | null> {
	const stay = await appointmentStay(ctx, appointment);
	if (stay?.guestEmailsOff) return 'messages_off';
	const customerId = appointment.attendeeId ?? stay?.customerId;
	if (customerId && await isErased(ctx, { customerId })) return 'erased';
	// Written down after it began: nobody has anything to learn from it.
	if (appointment.createdAt > appointment.start) return 'over';
	return appointmentRefusal(message, at, appointment, now);
}

/** Messages that tell a guest an appointment is on. */
const CONFIRMING = new Set<Job['message']>(['booked', 'moved', 'remind']);

/** The messages that tell, or told, of this appointment: its own, and those that list it in place of one of its own. */
export async function confirming(ctx: Read, appointmentId: Id<'appointments'>): Promise<Job[]> {
	const own = (await subjectJobs(ctx, 'appointment', appointmentId)).filter((job) => CONFIRMING.has(job.message));
	const carriers = await Promise.all([...new Set(own.flatMap((job) => job.carrier ?? []))].map((id) => ctx.db.get(id)));
	return [...own, ...carriers.filter((job) => job !== null)].filter((job) => job.covers ? job.covers.some((item) => item.id === appointmentId) : job.subjectId === appointmentId);
}

/** The start of this appointment that a message was written for. */
export const startIn = (job: Job, appointmentId: Id<'appointments'>) => job.covers?.find((item) => item.id === appointmentId)?.at ?? Number(job.version);
/** An app took it, is being asked to, or may have. */
const mayBeHeard = (item: Job['tries'][number]) => item.state !== 'failed' && item.state !== 'skipped';

/** Whether the guest may have been told since `since` that it is on. */
const toldSince = async (ctx: Read, appointmentId: Id<'appointments'>, since: number) =>
	(await confirming(ctx, appointmentId)).some((job) => job.tries.some((item) => mayBeHeard(item) && item.at >= since));

/** The start the guest was last told of, by another message than `except`; null when none told them. */
async function lastTold(ctx: Read, appointmentId: Id<'appointments'>, except: Id<'notificationJobs'>): Promise<number | null> {
	let latest = { at: 0, start: null as number | null };
	for (const job of await confirming(ctx, appointmentId)) {
		if (job._id === except) continue;
		for (const item of job.tries) if (mayBeHeard(item) && item.at >= latest.at) latest = { at: item.at, start: startIn(job, appointmentId) };
	}
	return latest.start;
}

/**
 * What a guest may have heard of this appointment before its cancellation. `pending`: a message that lists it is
 * still on its way. `never`: its confirmation was on its way and can't tell of it any more, so there is nothing to
 * take back. `other`: they heard of it, or know of it without us (booked before sending was on, no app to reach).
 */
export async function confirmation(ctx: Read, appointmentId: Id<'appointments'>, now: number): Promise<'pending' | 'never' | 'other'> {
	const carriers = await confirming(ctx, appointmentId);
	if (carriers.some((job) => job.tries.some((item) => item.state === 'sending' ? now - item.at >= TRY_LIMIT_MS : mayBeHeard(item)))) return 'other';
	if (carriers.some((job) => job.state === 'due' || job.state === 'trying')) return 'pending';
	const booked = [...await subjectJobs(ctx, 'appointment', appointmentId)].reverse().find((job) => job.message === 'booked');
	return booked && booked.reason !== 'off' && booked.reason !== 'stopped' && !carriers.some((job) => job.state === 'failed') ? 'never' : 'other';
}

type Covered = NonNullable<Job['covers']>[number] & { appointment: Appointment };
/** The appointments a job's message is about, or would be, that it may still tell of. */
export async function coveredNow(ctx: Read, job: Job, now: number): Promise<Covered[]> {
	const message = job.message;
	if (!isAppointmentMessage(message)) return [];
	const listed = job.covers ?? [];
	const own = listed.length ? [] : [await jobAppointment(ctx, job)].filter((row) => row !== null).map((row) => ({ id: row._id, at: Number(job.version) }));
	const mine = await jobAppointment(ctx, job);
	const rows = await Promise.all([...listed, ...own].map(async ({ id, at }) => {
		const appointment = await ctx.db.get(id);
		// One that is another guest's by now than the job's own is not for this message.
		if (!appointment || mine && id !== mine._id && !sameGuest(appointment, mine) || await appointmentBlocker(ctx, message, at, appointment, now)) return null;
		if (message === 'dropped' && await confirmation(ctx, id, now) === 'never') return null;
		// Moved away and back before this went: they were last told this very time.
		if (message === 'moved' && await lastTold(ctx, id, job._id) === appointment.start) return null;
		return { id, at, appointment };
	}));
	return rows.filter((row) => row !== null);
}

async function appointmentJobRefusal(ctx: Read, job: Job, now: number): Promise<string | null> {
	const { message } = job;
	if (!isAppointmentMessage(message)) return 'gone';
	// Two moves in a row: the later message has the new time.
	if (message === 'moved' && (await subjectJobs(ctx, 'appointment', job.subjectId)).some((other) => other.message === 'moved' && other._creationTime > job._creationTime)) return 'replaced';
	if (!(await coveredNow(ctx, job, now)).length) {
		const appointment = await jobAppointment(ctx, job);
		if (!appointment) return 'gone';
		return await appointmentBlocker(ctx, message, job.covers?.[0]?.at ?? Number(job.version), appointment, now)
			?? (message === 'dropped' ? 'never_told' : message === 'moved' && await lastTold(ctx, appointment._id, job._id) === appointment.start ? 'unchanged' : 'moved');
	}
	// Last, as for stays: being late is a reason to call them only when they should have heard of it.
	return job.last !== undefined && now > job.last ? 'too_late' : null;
}

/** Not sent, and not being sent: it can still be rewritten or dropped without the guest hearing of it. */
export const isUntouched = (job: Pick<Job, 'state' | 'tries'>) => (job.state === 'due' || job.state === 'held') && !job.tries.length;

/**
 * Whether this cancellation needs its own message after an earlier one for the same time: the guest may have
 * been told since that it is on, or the earlier one never went and won't.
 */
async function cancelledAnew(ctx: Read, appointmentId: Id<'appointments'>, earlier: Job): Promise<boolean> {
	if (await toldSince(ctx, appointmentId, earlier.createdAt)) return true;
	const job = (earlier.carrier && await ctx.db.get(earlier.carrier)) || earlier;
	const listed = !job.covers || job.covers.some((item) => item.id === appointmentId);
	const waits = job.state === 'due' || job.state === 'trying' || job.state === 'held';
	return !listed || !waits && !wasTried(job);
}

/**
 * Tells the guest that their appointment is booked, moved or cancelled, in the transaction that writes it. It
 * goes after a short wait, with the others of that day. False when sending is off.
 */
export async function notifyAppointment(ctx: MutationCtx, appointmentId: Id<'appointments'>, event: AppointmentEvent): Promise<boolean> {
	const row = maintenancePaused() ? null : await settingsRow(ctx);
	if (!row?.on) return false;
	const appointment = await ctx.db.get(appointmentId), now = Date.now();
	// A walk-in with nobody to write to or call makes no noise; neither does a time that has begun.
	if (!appointment || !hasContact(appointment) || appointment.start <= now || event === 'booked' && !isBooked(appointment)) return true;
	const jobs = await subjectJobs(ctx, 'appointment', appointmentId), start = String(appointment.start);
	const waiting = (message: AppointmentMessage) => jobs.find((job) => job.message === message && isUntouched(job));
	if (event === 'moved') {
		// Not told of the old time yet: the message that waits says the new one.
		const pending = waiting('booked') ?? waiting('moved');
		if (pending) {
			await ctx.db.patch(pending._id, { version: start, last: appointment.start });
			return true;
		}
	}
	if (event === 'dropped') {
		const booked = waiting('booked');
		// Booked and cancelled before anything went out: there is nothing to take back.
		if (booked) {
			await ctx.db.patch(booked._id, { state: 'skipped', reason: 'never_told', nextAt: now });
			return true;
		}
		// A hold that lapsed, or a deposit taken back: only who was told it is on hears that it is off.
		if (needsServiceDeposit(appointment) && !await toldSince(ctx, appointmentId, 0)) return true;
	}
	const revision = String(appointment.revision ?? 0), stay = await appointmentStay(ctx, appointment);
	const earlier = event === 'dropped' ? [...jobs].reverse().find((job) => job.message === 'dropped' && job.version === start) : undefined;
	let version = event === 'moved' ? revision : earlier && await cancelledAnew(ctx, appointmentId, earlier) ? `again-${revision}` : start;
	let key = jobKey(event, 'appointment', appointmentId, 0, version);
	// Booked again at a time we already spoke of, after they heard it was off (or never heard of it at all).
	const before = event === 'booked' ? await jobByKey(ctx, key) : null;
	const takenBack = jobs.some((job) => job.message === 'dropped' && job.version === start && (job.state === 'failed' || job.reason === 'together' || job.tries.some((item) => item.state !== 'skipped')));
	if (before && (takenBack || before.reason === 'never_told' || before.reason === 'cancelled' || before.covers && !before.covers.some((item) => item.id === appointmentId))) {
		version = `again-${revision}`;
		key = jobKey(event, 'appointment', appointmentId, 0, version);
	}
	if (await jobByKey(ctx, key)) return true;
	const on = row.config.messages[event]?.on ?? true, at = Math.min(now + GATHER_MS, Math.max(now, appointment.start - 60_000));
	const jobId = await ctx.db.insert('notificationJobs', {
		key, message: event, audience: 'guest', subjectType: 'appointment', subjectId: appointmentId, version: start,
		person: personOf({ ...appointment, customerId: appointmentCustomer(appointment, stay) }, `appointment:${appointmentId}`),
		locale: row.config.language === 'guest' ? await appointmentLanguage(ctx, appointment, stay) : 'en',
		due: at, last: appointment.start, tries: [], nextAt: at, createdAt: now,
		...(on ? { state: 'due' } : { state: 'skipped', reason: 'off' }),
	});
	if (on) await scheduleStep(ctx, jobId, at, now);
	return true;
}
