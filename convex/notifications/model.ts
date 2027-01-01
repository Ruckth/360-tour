/**
 * The only file of this domain others import. It stays light: the engine itself uses the models of bookings,
 * services and visits, so nothing here may reach it (import cycles). It starts through `run.step`.
 */
import { stayMoney } from '../shared/stayMoney';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { maintenancePaused } from '../lib/maintenance';
import { keptProfile } from '../pos/model';
import { MESSAGE_LANGUAGES, type MessageLanguage } from '../shared/guestProfileOptions';
import { chatLanguage, messageLocale } from '../shared/notifications/details';
import { stayRefusal } from '../shared/notifications/stay';
import {
	appointmentRefusal, customersApart, GATHER_MAX_MS, GATHER_MS, guestMarks, hasContact, isBooked, isRideService, namedTherapist, newsFor, sameGuest, sharesMark, silentState, type Standing,
} from '../shared/notifications/appointment';
import { outcome, type TryState } from '../shared/notifications/rules';
import { APPOINTMENT_MESSAGES, MESSAGE_KINDS, STAY_MESSAGES, TELLS, WHATSAPP_WORDING_VERSION, type AppointmentEvent, type AppointmentMessage, type MessageAbout, type StayEvent, type StayMessage, type SubjectType, type WhatsappUpdates } from '../shared/notifications/types';
import { isKnownZone } from '../shared/notifications/zones';
import { canonicalPhone } from '../shared/phone';
import { DAY_MS, resortMidnight } from '../shared/time';
import { normalizeEmail } from '../shared/validation';
import { isErased } from './private/erased';
import { bookingLink, forgetLine, removeGuestLine } from './private/line/links';
import { settingsRow } from './private/settingsRow';
import { staffRefusal } from './private/staff/refusal';
import { endEmailStop, recordStop, stoppedSince, whatsappAnswer } from './private/stops';
import { receiptNews, whatsappReply, whatsappStop, whatsappStopSignal, withFreshAbout, type Receipt } from './private/whatsapp/inbound';
import { whatsappReady } from './private/whatsappReady';

export { notifyStaff, staffTold } from './private/staff/events';
export { answerLinkCode } from './private/staff/webhook';
export { forgetLine, lineStop } from './private/line/links';
export { isErased };

/** An erased guest's stay: its LINE link and codes go, and a stop noted for that LINE alone. */
export async function eraseGuestLine(ctx: MutationCtx, bookingId: string) {
	const link = await bookingLink(ctx, bookingId);
	if (link) await forgetLine(ctx, link.lineUserId, link._id);
	await removeGuestLine(ctx, bookingId);
}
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

export const jobByKey = (ctx: Read, key: string) => ctx.db.query('notificationJobs').withIndex('by_key', (q) => q.eq('key', key)).first();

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
 * what the app always did. `again`: confirmed once more after it was cancelled. `wait`: how long it stays unsent,
 * while whoever saved can still take it back (`takeBackStayNews`).
 */
export async function notifyStay(ctx: MutationCtx, bookingId: Id<'bookings'>, message: StayEvent | 'receipt', { again = false, before, wait = 0 }: { again?: boolean; before?: Doc<'bookings'>; wait?: number } = {}): Promise<boolean> {
	const row = maintenancePaused() ? null : await settingsRow(ctx);
	const stay = row?.on ? await ctx.db.get(bookingId) : null;
	if (!row || !stay || stay.guestEmailsOff) return false;
	const version = message === 'confirmed' && !again ? FIRST : String(stay.revision ?? 0), key = jobKey(message, 'stay', bookingId, 0, version);
	if (await jobByKey(ctx, key)) return true;
	const now = Date.now(), on = row.config.messages[message]?.on ?? message !== 'receipt';
	// A receipt the owner didn't ask for is no message: nothing to keep for every payment.
	if (message === 'receipt' && !on) return false;
	// They haven't heard of the stay yet: its confirmation says how it is by then, and of one cancelled by then nothing goes.
	const first = message === 'confirmed' ? undefined : await waitingConfirmation(ctx, bookingId, now);
	if (first && message !== 'receipt') return true;
	const due = Math.max(now + wait, first?.due ?? 0);
	const useful = message === 'cancelled' || message === 'receipt' ? now + 7 * DAY_MS : resortMidnight(stay.checkOut) + DAY_MS;
	const jobId = await ctx.db.insert('notificationJobs', {
		key, message, audience: 'guest', subjectType: 'stay', subjectId: bookingId, version, person: personOf(stay, `stay:${bookingId}`),
		locale: languageOf(row.config.language, stay), due, last: Math.max(useful, now + DAY_MS), tries: [], nextAt: due, createdAt: now,
		...(message === 'changed' && before ? { was: await heardBefore(ctx, before) } : {}),
		...(on ? { state: 'due' } : { state: 'skipped', reason: 'off' }),
	});
	if (on) await scheduleStep(ctx, jobId, due, now);
	return true;
}

/** What a save of a stay tells by itself, to the guest and to staff. */
const SAVE_NEWS: ReadonlySet<Job['message']> = new Set(['confirmed', 'changed', 'cancelled', 'newb']);

const WAITS: ReadonlySet<Job['message']> = new Set([...SAVE_NEWS, 'receipt']);
/** A message of a save that can still be taken back: nobody was sent it, and its time is still to come. The second is for clocks that differ. */
export const waitsForUndo = (job: Job, now: number) => job.state === 'due' && job.due - now > 1000 && job.tries.length === 0 && WAITS.has(job.message);
/** The stay's confirmation, while the guest hasn't been sent it. */
export const waitingConfirmation = async (ctx: Read, bookingId: Id<'bookings'>, now: number) =>
	(await subjectJobs(ctx, 'stay', bookingId)).find((job) => job.message === 'confirmed' && waitsForUndo(job, now));

/**
 * A stay was saved once more, and that can be taken back too: what the saves before it would tell waits until then,
 * so nobody reads of what may be undone, and Undo leaves the messages before it as they were.
 */
export async function holdStayNews(ctx: MutationCtx, bookingId: Id<'bookings'>, until: number, now = Date.now()): Promise<void> {
	for (const job of [...await subjectJobs(ctx, 'stay', bookingId), ...await subjectJobs(ctx, 'day', bookingId)]) {
		if (job.due >= until || !waitsForUndo(job, now)) continue;
		await ctx.db.patch(job._id, { due: until, nextAt: until });
		await scheduleStep(ctx, job._id, until, now);
	}
}

/**
 * Takes back what a save at `since` would still tell the guest and staff of a stay. False, and nothing changed, when
 * one of these messages is on its way or gone: they know of it, so it can only be told anew.
 */
export async function takeBackStayNews(ctx: MutationCtx, bookingId: Id<'bookings'>, since: number): Promise<boolean> {
	const jobs = [...await subjectJobs(ctx, 'stay', bookingId), ...await subjectJobs(ctx, 'day', bookingId)].filter((job) => job.createdAt >= since && SAVE_NEWS.has(job.message));
	if (jobs.some((job) => job.tries.length > 0 || job.state !== 'due' && job.state !== 'skipped')) return false;
	for (const job of jobs) await ctx.db.delete(job._id);
	return true;
}

/**
 * What the guest last heard of the stay, for a change made now: a change still to be sent never reached them, so
 * what it was measured against stands.
 */
async function heardBefore(ctx: Read, { _id, propertyId, checkIn, checkOut, total }: Doc<'bookings'>) {
	const last = (await subjectJobs(ctx, 'stay', _id)).filter((job) => job.message === 'changed').pop();
	const unsaid = last && !last.tries.some((item) => item.state === 'sent' || item.state === 'delivered' || item.state === 'read');
	return unsaid && last.was ? last.was : { propertyId, checkIn, checkOut, total };
}

/** The message that last confirmed this stay; null when none did while sending was on. */
export async function stayConfirmation(ctx: Read, bookingId: Id<'bookings'>): Promise<Job | null> {
	const jobs = (await subjectJobs(ctx, 'stay', bookingId)).filter((job) => job.message === 'confirmed');
	return jobs[jobs.length - 1] ?? null;
}

/** The message that was to speak for other stays never went: theirs are due again, each on its own. */
export async function reopenStays(ctx: MutationCtx, job: Job, now: number): Promise<void> {
	for (const id of job.alsoStays ?? []) {
		const theirs = (await subjectJobs(ctx, 'stay', id)).find((other) => other.reason === 'together' && other.carrier === job._id);
		if (!theirs) continue;
		await ctx.db.patch(theirs._id, { state: 'due', reason: undefined, carrier: undefined, due: now, nextAt: now });
		await scheduleStep(ctx, theirs._id, now, now);
	}
	if (job.alsoStays) await ctx.db.patch(job._id, { alsoStays: undefined });
}

/** Deletes a deleted booking's messages; a step already on its way finds nothing. */
export async function removeNotifications(ctx: MutationCtx, subjectType: SubjectType, subjectId: string) {
	if (subjectType === 'stay') await removeGuestLine(ctx, subjectId);
	// One of them may speak for the guest's other stays and not have reached them yet: those are told on their own.
	const reached = ['sent', 'delivered', 'read', 'unsure'];
	for (const job of await subjectJobs(ctx, subjectType, subjectId)) if (!job.tries.some((item) => reached.includes(item.state))) await reopenStays(ctx, job, Date.now());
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

/** The messages about the arrival on this date that come after this one and had their turn, or are having it, the last first: this one must not follow them. */
export function laterArrivals(jobs: readonly Job[], message: Job['message'], version: string): Job[] {
	const order = (id: Job['message']) => MESSAGE_KINDS[id].order ?? 0;
	return order(message) ? jobs.filter((job) => order(job.message) > order(message) && job.version === version && !opensAgain(job)).sort((a, b) => order(b.message) - order(a.message)) : [];
}

/** Why this message must not go (any more), read from what it is about as that is now; null when it may. Asked before every try. */
export async function jobRefusal(ctx: QueryCtx, job: Job, now: number): Promise<string | null> {
	if (job.audience === 'staff') return await staffRefusal(ctx, job, now);
	if (job.subjectType === 'appointment') return await appointmentJobRefusal(ctx, job, now);
	const stay = await jobStay(ctx, job);
	if (!stay || !isStayMessage(job.message)) return 'gone';
	if (await isErased(ctx, stay)) return 'erased';
	const refusal = stayRefusal(job.message, job.version, stay);
	if (refusal) return refusal;
	// Two changes in a row: the later message has the details of both.
	if ((job.message === 'changed' || job.message === 'receipt') && (await subjectJobs(ctx, 'stay', job.subjectId)).some((other) => other.message === job.message && other._creationTime > job._creationTime)) return 'replaced';
	// A change or a cancellation written with the money, or after it, says it too.
	if (job.message === 'receipt' && (await subjectJobs(ctx, 'stay', job.subjectId)).some((other) => (other.message === 'changed' || other.message === 'cancelled') && other.state !== 'skipped' && other.createdAt >= job.createdAt)) return 'replaced';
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
export async function attemptRefusal(ctx: QueryCtx, jobId: Id<'notificationJobs'>, recipient: string, byStaff: boolean, now: number): Promise<string | null> {
	const job = await ctx.db.get(jobId);
	if (!job) return 'gone';
	const refusal = await jobRefusal(ctx, job, now), news = isAppointmentNews(job.message);
	// What happened to an appointment is never given up here: the job looks at it again and says what is true now.
	if (refusal) return news && !byStaff ? 'rewrite' : refusal;
	const record = job.subjectType === 'appointment' ? await jobAppointment(ctx, job) : await jobStay(ctx, job);
	if (normalizeEmail(record?.guestEmail ?? '') !== normalizeEmail(recipient)) return 'recipient_changed';
	// One of several listed has changed: the message is written again without it, or with its new time.
	if (!await listsRight(ctx, job, now)) return 'rewrite';
	const row = byStaff ? null : await settingsRow(ctx);
	return row?.on && row.paused ? 'paused' : null;
}

/** Codes of a try that says nothing about the app: it went nowhere, so the same app may be tried again. `reopened`: left out before the message was opened again. */
const AGAIN = new Set(['recipient_changed', 'paused', 'reopened', 'rewrite', 'off']);
export const counts = (item: Job['tries'][number]) => (item.state !== 'failed' && item.state !== 'skipped') || !AGAIN.has(item.code ?? '');

/** Whether an app really took it, or was asked to. */
export const wasTried = (job: Job) => job.tries.some((item) => counts(item) && item.state !== 'skipped');

/** Why a message was skipped that can change back: how the stay was then, another going in its place, or the message being off. */
const PASSING = new Set(['moved', 'cancelled', 'not_confirmed', 'already_here', 'already_left', 'over', 'nothing_to_say', 'other_goes', 'messages_off', 'off', 'never_came']);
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
	const listed = (job.covers ?? []).map((item) => item.id), gone = (job.told ?? []).filter((item) => item.by === index).map((item) => item.id).filter((id) => !listed.includes(id));
	const arrived = outcome(tries, (app) => TELLS[app]) === 'sent', untold = !job.contacted && (job.state === 'unsure' || (job.state === 'sent' && !arrived));
	if (job.state === 'trying' || (untold && result.state === 'failed' && current.state !== 'sending')) {
		await ctx.db.patch(jobId, { tries, state: 'trying', nextAt: now });
		await scheduleStep(ctx, jobId, now, now);
		// What it said of one that the job lists no more was never heard: the next app won't say it either.
		if (result.state === 'failed') await lookAgain(ctx, gone, now);
		return;
	}
	await ctx.db.patch(jobId, { tries, ...(arrived && job.state !== 'sent' && job.state !== 'held' ? { state: 'sent', reason: undefined, contactAt: undefined, nextAt: now } : {}) });
	// It ended, but its My trip link may have been in what did not arrive.
	if (result.state === 'failed' && job.tripGrantId) await scheduleStep(ctx, jobId, now, now);
	if (result.state === 'sent' || result.state === 'delivered' || result.state === 'read') return;
	// What it lists and is not right about any more gets a look too, and all of it when no app was asked.
	const right = counts(tries[index]) && isAppointmentNews(job.message) ? (await stillRight(ctx, { ...job, tries }, Math.min(now, job.last ?? now))).map((item) => item.id) : [];
	await lookAgain(ctx, [...gone, ...(isAppointmentNews(job.message) ? listed.filter((id) => !right.includes(id)) : [])], now);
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
//
// "Booked", "moved" and "cancelled" follow one rule (`newsFor`): what this guest last heard, against how the
// appointment is when the message goes. So an event only has the appointment looked at, looking once more is always
// safe, and no order of events needs a rule of its own.

type Appointment = Doc<'appointments'>;
type Cover = NonNullable<Job['covers']>[number];
type Told = NonNullable<Job['told']>[number];
export const isAppointmentMessage = (message: Job['message']): message is AppointmentMessage => (APPOINTMENT_MESSAGES as readonly string[]).includes(message);
/** About something that happened to an appointment, not a set time before or after it. */
export const isAppointmentNews = (message: Job['message']): message is AppointmentEvent => message === 'booked' || message === 'moved' || message === 'dropped';
/** A look at an appointment that still has to decide what it says: no app was asked. */
export const isLook = (job: Job) => isAppointmentNews(job.message) && (job.state === 'due' || job.state === 'trying' || job.state === 'held') && !wasTried(job);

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

/** Why nothing at all goes to this appointment's guest. */
async function guestRefusal(ctx: Read, appointment: Appointment): Promise<string | null> {
	const stay = await appointmentStay(ctx, appointment);
	if (stay?.guestEmailsOff) return 'messages_off';
	const customerId = appointment.attendeeId ?? stay?.customerId;
	return customerId && await isErased(ctx, { customerId }) ? 'erased' : null;
}

/** Why this appointment gets no reminder or thank-you now; null when it does. `at`: the start the message is about. */
export async function appointmentBlocker(ctx: Read, message: Exclude<AppointmentMessage, AppointmentEvent>, at: number, appointment: Appointment, now: number): Promise<string | null> {
	const refusal = await guestRefusal(ctx, appointment);
	if (refusal) return refusal;
	// Written down after it began: nobody has anything to learn from it.
	return appointment.createdAt > appointment.start ? 'over' : appointmentRefusal(message, at, appointment, now);
}

/** The therapist a guest is told it is with; none for a ride, whose driver no message names. */
const toldWith = async (ctx: Read, appointment: Appointment) => {
	const name = namedTherapist(appointment);
	return name && !isRideService((await ctx.db.get(appointment.serviceId))?.slug, appointment.serviceNameSnapshot) ? name : '';
};
/** The same, as a record of what a guest was told keeps it. */
const toldName = async (ctx: Read, appointment: Appointment | null) => {
	const name = appointment ? await toldWith(ctx, appointment) : '';
	return name ? { with: name } : {};
};

/** An app took it, is being asked to, or may have. */
const mayBeHeard = (item: Job['tries'][number]) => item.state !== 'failed' && item.state !== 'skipped';

/** A guest's customer, phone and email, as `guestMarks` gives them. */
type Marks = readonly string[];
/**
 * Whether what one was told counts for the other (`guestMarks`): the same phone and email, or one of the three is still
 * the same and they are not two customers. Two profiles that were merged since are one: only then is anything read.
 */
async function isSamePerson(ctx: Read, a: Marks, b: Marks): Promise<boolean> {
	const apart = customersApart(a, b);
	if (!apart) return sharesMark(a, b);
	const [one, other] = await Promise.all(apart.map(async (mark) => { const id = ctx.db.normalizeId('customers', mark); return id && await keptProfile(ctx, id); }));
	return one !== null && one._id === other?._id;
}

type Telling = Omit<Told, 'heard'> & { message: Job['message']; heard: boolean; sending: boolean };
/**
 * Everything this guest (`who`) was told of an appointment, or was to be told and no app took, oldest first. It is in
 * the appointment's own jobs, and in those that listed it in place of one of its own. `except`: without what that job
 * itself told. `also`: them as they were when a message went out to them, each a contact of its own.
 */
export async function tellings(ctx: Read, appointmentId: Id<'appointments'>, who: Marks, now: number, except?: Id<'notificationJobs'>, also: readonly Marks[] = []): Promise<Telling[]> {
	const own = await subjectJobs(ctx, 'appointment', appointmentId), ids = new Set(own.map((job) => job._id));
	const carriers = await Promise.all([...new Set(own.flatMap((job) => job.carrier ?? []))].filter((id) => !ids.has(id)).map((id) => ctx.db.get(id)));
	const jobs = [...own, ...carriers.filter((job) => job !== null)].sort((a, b) => a._creationTime - b._creationTime);
	const counted = (job: Job, item: Told) => job._id !== except || (item.by === undefined && item.heard === undefined);
	const all = jobs.flatMap((job) => (job.told ?? []).filter((item) => item.id === appointmentId && counted(job, item)).flatMap((item) => {
		const attempt = item.by === undefined ? undefined : job.tries[item.by];
		// It went nowhere: no app was asked in the end.
		if (attempt && !item.heard && !counts(attempt)) return [];
		const sending = attempt !== undefined && now - attempt.at < TRY_LIMIT_MS && (attempt.state === 'sending' || attempt.state === 'failed' && job.state === 'trying' && job.nextAt <= now);
		return [{ ...item, message: job.message, heard: item.heard ?? (!attempt || mayBeHeard(attempt)), sending }];
	})).sort((a, b) => a.told - b.told);
	const theirs = await Promise.all(all.map(async (item) => (await Promise.all([who, ...also].map((marks) => isSamePerson(ctx, item.who ?? [], marks)))).includes(true)));
	return all.filter((_item, index) => theirs[index]);
}

type News = {
	/** What there is to tell this guest of it now; null when nothing. */
	news: ReturnType<typeof newsFor>;
	/** What it would be if all they were told had arrived. */
	asTold: ReturnType<typeof newsFor>;
	/** Why nothing goes: a code. */
	refusal: string | null;
	heard: Standing | null;
	/** No app took what went before: they know of the booking only from making it, so staff tell them that it is off. */
	unreached: boolean;
	/** When a message last told them of it, or was to. */
	told: number;
	/** A message about it is on its way, or about to be on the next app: what they last heard can still change. */
	sending: boolean;
};
/**
 * What there is to tell this appointment's guest, compared with what they last heard. `except`: as if that job had told
 * nothing yet. `knew`: what they know that is not written down yet. `also`: as in `tellings`.
 */
export async function newsOf(ctx: Read, appointment: Appointment, now: number, { except, knew, also }: { except?: Id<'notificationJobs'>; knew?: Told; also?: readonly Marks[] } = {}): Promise<News> {
	const marks = guestMarks(appointment), told = [
		...await tellings(ctx, appointment._id, marks, now, except, also),
		...(knew && await isSamePerson(ctx, knew.who ?? [], marks) ? [{ ...knew, heard: true, sending: false }] : []),
	];
	const last = told[told.length - 1], known = [...told].reverse().find((item) => item.heard);
	const heard = known ? { on: known.on, start: known.at, with: known.with } : null;
	const nothing = { news: null, asTold: null, heard, unreached: false, told: last?.told ?? 0, sending: told.some((item) => item.sending) };
	const refusal = await guestRefusal(ctx, appointment) ?? silentState(appointment);
	if (refusal) return { ...nothing, refusal };
	const standing = { on: appointment.status !== 'cancelled', start: appointment.start, with: await toldWith(ctx, appointment) }, unreached = !heard && !standing.on && last?.on === true;
	const news = newsFor(unreached ? { on: true, start: last.at } : heard, standing);
	if (!news) return { ...nothing, refusal: heard ? 'unchanged' : 'never_told' };
	// Written down after it began: nobody has anything to learn from it.
	if (standing.on && appointment.createdAt > news.start) return { ...nothing, refusal: 'over' };
	return { ...nothing, news, asTold: newsFor(last ? { on: last.on, start: last.at, with: last.with } : null, standing), unreached, refusal: now > news.start ? 'too_late' : null };
}

type Covered = Cover & { appointment: Appointment };
/** What a job lists that is still as its message says: not moved, cancelled or given to another guest since, and with no later message that says so or tried to. */
export async function stillRight(ctx: Read, job: Job, now: number): Promise<Covered[]> {
	const { message } = job;
	if (!isAppointmentMessage(message)) return [];
	const lead = await jobAppointment(ctx, job);
	const rows = await Promise.all((job.covers ?? (lead ? [{ id: lead._id, at: Number(job.version), who: guestMarks(lead) }] : [])).map(async (item: Cover) => {
		const appointment = item.id === lead?._id ? lead : await ctx.db.get(item.id);
		if (!appointment) return null;
		if (!isAppointmentNews(message)) return lead && !sameGuest(appointment, lead) || await appointmentBlocker(ctx, message, item.at, appointment, now) ? null : { ...item, appointment };
		const marks = guestMarks(appointment);
		if (item.who && !await isSamePerson(ctx, item.who, marks)) return null;
		// What it said itself, if an app was asked, or staff.
		const own = (job.told ?? []).filter(({ id, by, heard }) => id === item.id && (heard !== undefined || by !== undefined && counts(job.tries[by])));
		// Whom it went out to is still them for the next app, also when the email was corrected before it and the phone after.
		const also: Marks[] = [];
		for (const { who = [], by, heard } of own) if ((heard ?? (by !== undefined && REACHED[job.tries[by].state] !== undefined)) && await isSamePerson(ctx, who, marks)) also.push(who);
		const { news, asTold, refusal, told } = await newsOf(ctx, appointment, now, { except: job._id, also });
		if (refusal || !news || own.length > 0 && told > Math.max(...own.map((one) => one.told))) return null;
		// An earlier message may turn out not to have arrived when this one is on its way: what it says of now still holds, but a cancellation names the time they know.
		const at = message === 'dropped' ? news.start : item.at, says = own.length > 0 ? [news, asTold] : [news];
		return says.some((one) => one?.message === message && one.start === at) ? { ...item, at, appointment } : null;
	}));
	return rows.filter((row) => row !== null);
}

/** Of what is still right, what goes where the job's own appointment says, so that this one message may list it. */
export async function coveredNow(ctx: Read, job: Job, now: number): Promise<Covered[]> {
	const lead = await jobAppointment(ctx, job);
	return lead ? (await stillRight(ctx, job, now)).filter((item) => sameGuest(item.appointment, lead)) : [];
}

/** What a confirmation or change says of a stay: villa, dates, guests and money. */
export function stayAsWritten(stay: Doc<'bookings'>) {
	const { net, owed } = stayMoney(stay);
	return [stay.propertyId, stay.checkIn, stay.checkOut, stay.guests, stay.total, net, owed].join(' ');
}

/** Whether all this message lists is still as it was written. */
export async function listsRight(ctx: Read, job: Job, now: number): Promise<boolean> {
	// Staff may have changed the stay without telling the guest: a waiting message must not give the old details.
	if (job.wrote !== undefined) {
		const stay = await jobStay(ctx, job);
		return !stay || job.wrote === stayAsWritten(stay);
	}
	const listed = job.covers ? await coveredNow(ctx, job, now) : [];
	return (job.covers ?? []).every((item) => listed.some(({ id, at }) => id === item.id && at === item.at));
}

async function appointmentJobRefusal(ctx: Read, job: Job, now: number): Promise<string | null> {
	const { message } = job;
	if (!isAppointmentMessage(message)) return 'gone';
	if (!(await stillRight(ctx, job, now)).length) {
		const appointment = await jobAppointment(ctx, job);
		if (!appointment) return 'gone';
		if (isAppointmentNews(message)) return (await newsOf(ctx, appointment, now, { except: job._id })).refusal ?? 'replaced';
		return await appointmentBlocker(ctx, message, job.covers?.[0]?.at ?? Number(job.version), appointment, now) ?? 'moved';
	}
	// Last, as for stays: being late is a reason to call them only when they should have heard of it.
	return job.last !== undefined && now > job.last ? 'too_late' : null;
}

/** Whether this guest was told something else of an appointment before, or was to be. */
const toldElse = async (ctx: Read, { id, at, who = [] }: Cover, now: number, except?: Id<'notificationJobs'>) =>
	(await tellings(ctx, id, who, now, except)).some((item) => !(item.on && item.at === at));

/** Whether a "booked" puts right what was said before. The guest can't know that from booking it, so with no app to say it staff do. */
export async function correctsEarlier(ctx: Read, job: Job, now: number): Promise<boolean> {
	if (job.message !== 'booked') return false;
	for (const item of job.covers ?? []) if (await toldElse(ctx, item, now, job._id)) return true;
	return false;
}

/** Writes down that they hear what the job lists, and how (`told` in tables.ts). Of an earlier copy by the same try, what may have arrived stays heard. */
export async function noteTold(ctx: MutationCtx, jobId: Id<'notificationJobs'>, covers: readonly Cover[], now: number, how: Pick<Told, 'by' | 'heard'> = {}) {
	const job = await ctx.db.get(jobId), { by } = how;
	if (!job || job.message === 'thanks') return;
	const before = (job.told ?? []).flatMap((item): Told[] => by === undefined || item.by !== by || item.heard ? [item] : mayBeHeard(job.tries[by]) ? [{ ...item, heard: true }] : []);
	const told = await Promise.all(covers.map(async ({ id, at, who }) => ({ id, on: job.message !== 'dropped', at, ...await toldName(ctx, await ctx.db.get(id)), ...(who ? { who } : {}), told: now, ...how })));
	await ctx.db.patch(jobId, { told: [...before, ...told] });
}

/**
 * What the last attempt of a try came to, for an app that is asked more than once: with a `lost` answer it may have
 * arrived, otherwise it did not. When it is asked `again`, or only now, it tells whoever has the appointment by now.
 */
export async function noteAttempt(ctx: MutationCtx, jobId: Id<'notificationJobs'>, by: number, { lost, again }: { lost: boolean; again: boolean }, now: number) {
	const job = await ctx.db.get(jobId);
	if (!job?.told) return;
	const told = await Promise.all(job.told.map(async (item): Promise<Told[]> => {
		if (item.by !== by || item.heard) return [item];
		const appointment = again ? await ctx.db.get(item.id) : null;
		return [...(lost ? [{ ...item, heard: true }] : []), ...(appointment ? [{ ...item, ...await toldName(ctx, appointment), who: guestMarks(appointment), told: now }] : [])];
	}));
	await ctx.db.patch(jobId, { told: told.flat() });
}

/** They booked it themselves, so with no message to say so they still know: as written down here, unless they were told something else before. */
export async function noteKnown(ctx: MutationCtx, jobId: Id<'notificationJobs'>, covers: readonly Cover[], now: number) {
	const known = [];
	for (const item of covers) if (!await toldElse(ctx, item, now)) known.push(item);
	await noteTold(ctx, jobId, known, now);
}

/**
 * Has an appointment looked at, `wait` from now, if there is something to tell. One look waits for each at most:
 * another event before it goes only starts its wait again.
 */
async function lookAt(ctx: MutationCtx, row: Doc<'notificationSettings'>, appointment: Appointment, now: number, wait: number, knew?: Told, quiet = false) {
	const jobs = await subjectJobs(ctx, 'appointment', appointment._id), { news, refusal, sending } = await newsOf(ctx, appointment, now, { knew }), own = { id: appointment._id, who: guestMarks(appointment) };
	// While a message is on its way nothing is settled: whatever comes of it, the look decides afterwards.
	const what = news && news.start > now && (!refusal || sending) ? { message: news.message, version: String(news.start), last: news.start } : null;
	// Never later than a minute before the start.
	const soonest = what ? Math.max(now, what.last - 60_000) : Infinity;
	const waiting = jobs.find((job) => isLook(job) && job.state !== 'held');
	if (waiting) {
		// Kept on the message that waits, which then has nothing left to say.
		if (knew && (quiet || !knew.on)) await ctx.db.patch(waiting._id, { told: [...(waiting.told ?? []), knew] });
		if (!wait) return;
		const due = Math.min(now + wait, waiting.createdAt + GATHER_MAX_MS, soonest);
		await ctx.db.patch(waiting._id, { ...what, due, nextAt: Math.min(due, waiting.nextAt) });
		if (due < waiting.nextAt) await scheduleStep(ctx, waiting._id, due, now);
		return;
	}
	// Nothing goes: the owner sends no confirmation, and they know of it from booking it; or nothing is new, and only what they knew is kept.
	const says = what ?? (knew && refusal !== 'erased' ? { message: knew.on ? 'booked' as const : 'dropped' as const, version: String(knew.at), last: knew.at } : null);
	const unsaid = what?.message === 'booked' && row.config.messages.booked?.on === false && !sending && !await toldElse(ctx, { ...own, at: what.last }, now);
	const silent = !what ? refusal ?? 'too_late' : unsaid ? 'off' : null;
	if (!says || !hasContact(appointment)) return;
	const { message, version, last } = says;
	const revision = String(appointment.revision ?? 0), key = jobKey(message, 'appointment', appointment._id, 0, wait ? revision : `${revision}-${jobs.length}`);
	if (await jobByKey(ctx, key)) return;
	const stay = await appointmentStay(ctx, appointment), due = Math.min(now + wait, soonest);
	const told = [...(knew ? [knew] : []), ...(unsaid ? [{ ...own, on: true, at: last, ...await toldName(ctx, appointment), told: now }] : [])];
	const jobId = await ctx.db.insert('notificationJobs', {
		key, message, version, last, audience: 'guest', subjectType: 'appointment', subjectId: appointment._id,
		person: personOf({ ...appointment, customerId: appointmentCustomer(appointment, stay) }, `appointment:${appointment._id}`),
		locale: row.config.language === 'guest' ? await appointmentLanguage(ctx, appointment, stay) : 'en',
		due, tries: [], nextAt: due, createdAt: now, ...(told.length ? { told } : {}), ...(silent ? { state: 'skipped', reason: silent } : { state: 'due' }),
	});
	if (!silent) await scheduleStep(ctx, jobId, due, now);
}

/** Appointments a message was to list and does not, or not any more, each get a look of their own. */
export async function lookAgain(ctx: MutationCtx, ids: readonly Id<'appointments'>[], now: number) {
	const row = ids.length && !maintenancePaused() ? await settingsRow(ctx) : null;
	if (!row?.on) return;
	for (const id of new Set(ids)) {
		const appointment = await ctx.db.get(id);
		if (appointment) await lookAt(ctx, row, appointment, now, 0);
	}
}

/**
 * An appointment was made, or changed in a way that may be news to its guest (`concernsGuest`): it is looked at after
 * a short wait, with the others of that day. In the transaction that writes it; `before` is how the appointment was
 * until then. `quiet`: staff cancelled it and chose not to tell the guest, who counts as knowing; `knew`: so does one
 * who knew of it before a cancellation that is taken back now. False when sending is off.
 */
export async function notifyAppointment(ctx: MutationCtx, appointmentId: Id<'appointments'>, before?: Appointment, { quiet = false, knew = false } = {}): Promise<boolean> {
	const row = maintenancePaused() ? null : await settingsRow(ctx);
	if (!row?.on) return false;
	const appointment = await ctx.db.get(appointmentId), now = Date.now();
	if (!appointment) return true;
	const off = appointment.status === 'cancelled';
	// Staff said not to tell: the guest counts as knowing. A move only when they know the time it had until now,
	// else they would never hear of it.
	if (quiet && before && (off || knew || await knowsItsTime(ctx, row, before, now))) {
		await lookAt(ctx, row, appointment, now, GATHER_MS, { id: appointmentId, on: !off, at: off ? before.start : appointment.start, ...await toldName(ctx, appointment), who: guestMarks(appointment), told: now }, true);
		return true;
	}
	await lookAt(ctx, row, appointment, now, GATHER_MS, before && await knownFromBooking(ctx, row, before, now));
	return true;
}

/** Booked before sending was on: the first change finds a guest who knows, from booking it, the start it had until now. */
export async function knownFromBooking(ctx: Read, row: Doc<'notificationSettings'>, before: Appointment, now: number): Promise<Told | undefined> {
	const told = !isBooked(before) || (await subjectJobs(ctx, 'appointment', before._id)).some((job) => isAppointmentNews(job.message) && job.createdAt >= row.since)
		|| (await newsOf(ctx, before, now)).heard !== null;
	return told ? undefined : { id: before._id, on: true, at: before.start, ...await toldName(ctx, before), who: guestMarks(before), told: now };
}

/** Whether the guest of this appointment knows of it now; false when sending is off. */
export async function guestKnows(ctx: Read, appointment: Appointment): Promise<boolean> {
	const row = maintenancePaused() ? null : await settingsRow(ctx);
	return Boolean(row?.on) && await knowsItsTime(ctx, row!, appointment, Date.now());
}

/** Whether the guest has heard of this appointment as it is: nothing about it is still on its way to them. */
export async function knowsItsTime(ctx: Read, row: Doc<'notificationSettings'>, appointment: Appointment, now: number): Promise<boolean> {
	if (await knownFromBooking(ctx, row, appointment, now)) return true;
	const { heard } = await newsOf(ctx, appointment, now);
	return heard?.on === true && heard.start === appointment.start;
}
