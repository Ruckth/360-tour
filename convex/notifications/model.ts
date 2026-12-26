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
import type { TryState } from '../shared/notifications/rules';
import { MESSAGE_KINDS, STAY_MESSAGES, WHATSAPP_WORDING_VERSION, type StayEvent, type StayMessage, type SubjectType, type WhatsappUpdates } from '../shared/notifications/types';
import { isKnownZone } from '../shared/notifications/zones';
import { canonicalPhone } from '../shared/phone';
import { DAY_MS, resortMidnight } from '../shared/time';
import { normalizeEmail } from '../shared/validation';
import { whatsappReady } from './private/whatsappReady';

export { whatsappReady };

type Job = Doc<'notificationJobs'>;
type Read = Pick<QueryCtx, 'db'>;

/** A try with no answer by then is not coming back: longer than the email outbox takes for its four attempts and its sweep. */
export const TRY_LIMIT_MS = 2 * 60 * 60_000;
/** Started again this often without one step that finished, a job is stuck: staff see it while the engine keeps trying. Ten minutes apart, so within the hour. */
export const STUCK = 3;

export const settingsRow = (ctx: Read) => ctx.db.query('notificationSettings').withIndex('by_key', (q) => q.eq('key', 'default')).unique();

/** Whether the owner has started sending. Off, every caller does what the app always did. */
export const engineOn = async (ctx: Read) => !maintenancePaused() && (await settingsRow(ctx))?.on === true;

type Guest = { customerId?: string; guestPhone: string; guestEmail?: string };
/** The same person on every booking, for the hours between two messages. */
export function personOf(guest: Guest, otherwise: string): string {
	if (guest.customerId) return `customer:${guest.customerId}`;
	const phone = canonicalPhone(guest.guestPhone), email = normalizeEmail(guest.guestEmail ?? '');
	return phone ? `phone:${phone}` : email ? `email:${email}` : otherwise;
}

/** The guest's own language: chosen, else noticed, else English. The one place new messages read it from; today's emails read only what was chosen. */
export const guestLanguage = messageLocale;
export const languageOf = (language: 'guest' | 'en', record: Parameters<typeof messageLocale>[0]): MessageLanguage => language === 'guest' ? guestLanguage(record) : 'en';

/** `time`: the id of the message's time, never its place in the list, which the owner can change; 0 for a message that goes when something happens. */
export const jobKey = (message: string, subjectType: SubjectType, subjectId: string, time: string | 0, version: string) => `${message}:${subjectType}:${subjectId}:${time}:${version}`;

export const jobByKey = (ctx: Read, key: string) => ctx.db.query('notificationJobs').withIndex('by_key', (q) => q.eq('key', key)).first();

/** A subject's messages, oldest first. A booking has a handful for each of its dates. */
export const SUBJECT_JOBS = 200;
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
	for (const job of await subjectJobs(ctx, subjectType, subjectId)) await ctx.db.delete(job._id);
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
	if (normalizeEmail((await jobStay(ctx, job))?.guestEmail ?? '') !== normalizeEmail(recipient)) return 'recipient_changed';
	const row = byStaff ? null : await settingsRow(ctx);
	return row?.on && row.paused ? 'paused' : null;
}

/** Codes of a try that says nothing about the app: it went nowhere, so the same app may be tried again. `reopened`: left out before the message was opened again. */
const AGAIN = new Set(['recipient_changed', 'paused', 'reopened']);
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
	// `unsure` and then failed: it did not arrive after all, so another app may still tell them. Not after staff
	// sent an ended message once more (`sending` in an ended job): that was only that one.
	if (job.state === 'trying' || (job.state === 'unsure' && result.state === 'failed' && current.state !== 'sending')) {
		await ctx.db.patch(jobId, { tries, state: 'trying', nextAt: now });
		await scheduleStep(ctx, jobId, now, now);
		return;
	}
	const arrived = result.state === 'sent' || result.state === 'delivered' || result.state === 'read';
	await ctx.db.patch(jobId, { tries, ...(arrived && job.state !== 'sent' && job.state !== 'held' ? { state: 'sent', reason: undefined, contactAt: undefined, nextAt: now } : {}) });
}

/** A yes recorded now, by `guest` or a staff email. */
export const whatsappYes = (by: string): WhatsappUpdates => ({ at: Date.now(), wording: WHATSAPP_WORDING_VERSION, by });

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
