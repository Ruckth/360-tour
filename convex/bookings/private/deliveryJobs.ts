import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { getEffectiveSettings } from '../../settings/model';
import type { MessageLanguage } from '../../shared/guestProfileOptions';
import { attemptRefusal, emailCameBack, emailWorksAgain, finishTry, isErased, noteAttempt } from '../../notifications/model';
import type { MessageId } from '../../shared/notifications/types';
import type { EffectiveSettings } from '../../shared/siteSettings';
import { normalizeEmail } from '../../shared/validation';
import { bookingEmail, ownerEmail } from './guestEmailLayout';
import { stayEmailFacts } from './stayEmailFacts';
import { issueTripLink, tripLinkStands, withdrawTripLink } from './tripAccess';
import { guestSiteBase, tripLinkUrl } from './tripDelivery';
import { fromHeader, ownerNotificationEmail } from '../../lib/email';
import { readEnv } from '../../lib/env';

/**
 * The guest email outbox (shop plan W5a-1, contract D). A job is queued once per event key and sent by
 * `bookings/guestEmailDelivery:send`. The first attempt builds the message (in the stay's language, with
 * a fresh My trip link when links are on) and stores it; every automatic retry sends that same message
 * under the same provider key, so an accepted send is replayed, never repeated. Staff may resend an
 * ended job: a new, audited attempt to the address fixed when it was queued, under a new key.
 *
 * Transactional only. No job carries offers; a later offers block must check marketing permission when
 * the message is built and leave the offers out (never the email) when it no longer holds.
 *
 * A `notification` row is one try of the notifications engine: the engine wrote its message and decides, before
 * every attempt, whether it may still go; how the row ends is how the try ends.
 */

type Delivery = Doc<'guestEmailDeliveries'>;
export type GuestEmailKind = Delivery['kind'];
export type GuestEmailAttempt = { deliveryId: Id<'guestEmailDeliveries'>; attempt: number };
export type PreparedGuestEmail = { kind: GuestEmailKind; envelope: NonNullable<Delivery['envelope']>; idempotencyKey: string; attempt: number };

const MAX_ATTEMPTS = 4;
/** Waits before automatic attempts 2, 3 and 4: one, two, then four minutes. */
const RETRY_MS = 60_000;
/** A send not finished by then counts as failed; the retry under the same key settles what happened. */
const LEASE_MS = 5 * 60_000;
/** Resend keeps idempotency keys for 24 hours; past that, a retry could deliver a second copy. */
const SAFE_REPLAY_MS = 23 * 60 * 60_000;
const SWEEP_BATCH = 50;
/** The scheduler normally runs each step on time; the sweep only picks up a step this late. */
const SWEEP_GRACE_MS = 10 * 60_000;
const AUDIT_LIMIT = 12;
const IN_FLIGHT: ReadonlySet<Delivery['state']> = new Set(['queued', 'sending', 'retry']);
/** Outcomes where the email may have gone out: staff check the provider's history before a new copy. */
const UNCERTAIN = new Set(['no_response', 'worker_stopped', 'outcome_unknown']);

export const bookingLocale = (booking: Doc<'bookings'>): MessageLanguage => booking.guestLocale ?? 'en';

/** Staff text for each stored code; provider error names are allowlisted to `provider:<a_z name>`. */
const ISSUE_TEXT: Record<string, string> = {
	no_response: 'The email provider did not answer. Check its history before sending a new copy.',
	worker_stopped: 'Sending stopped before an outcome was recorded. Check the provider history before sending a new copy.',
	outcome_unknown: 'Too long has passed to retry safely. Check the provider history before sending a new copy.',
	not_configured: 'Email sending is not set up.',
	recipient_changed: 'The address on the booking changed after this email was queued.',
	stay_ineligible: 'The booking no longer needs this email.',
	stay_gone: 'The booking was deleted.',
	paused: 'Sending to guests was paused.',
	rewrite: 'What this email listed changed while it waited. It may or may not have arrived.',
	link_replaced: 'Sent, but a newer My trip link replaced the one in this email.',
};

export function issueText(issue: string | undefined): string | null {
	if (!issue) return null;
	if (issue.startsWith('provider:') || issue === 'provider_error') return 'The email provider refused it. Try again later.';
	return ISSUE_TEXT[issue] ?? 'The email did not go out.';
}

/** True once any attempt may have reached the guest, even when a later attempt failed plainly. */
export const needsProviderCheck = (row: Delivery) => row.state === 'failed' && (row.uncertain === true || UNCERTAIN.has(row.issue ?? ''));

export function latestGuestEmail(ctx: QueryCtx, sourceId: string, kind: GuestEmailKind) {
	return ctx.db.query('guestEmailDeliveries').withIndex('by_sourceId_and_kind', (q) => q.eq('sourceId', sourceId).eq('kind', kind)).order('desc').first();
}

export async function removeGuestEmails(ctx: MutationCtx, sourceId: string) {
	const rows = await ctx.db.query('guestEmailDeliveries').withIndex('by_sourceId_and_kind', (q) => q.eq('sourceId', sourceId)).take(200);
	for (const row of rows) await ctx.db.delete(row._id);
}

/** Queued by a save that can be taken back, and still unsent. */
const waitedForUndo = (row: Delivery) => row.state === 'queued' && row.attempts === 0 && row.nextAt > row.createdAt && !askedByStaff(row);
const stillWaits = (row: Delivery, now: number) => waitedForUndo(row) && row.nextAt - now > 1000;

/** As `holdStayNews` (notifications/model), for the emails of before: what earlier saves would tell waits until this one can't be taken back. */
export async function holdGuestEmails(ctx: MutationCtx, sourceId: string, until: number, now = Date.now()): Promise<void> {
	for (const row of await ctx.db.query('guestEmailDeliveries').withIndex('by_sourceId_and_kind', (q) => q.eq('sourceId', sourceId)).take(200)) {
		if (row.nextAt >= until || !stillWaits(row, now)) continue;
		await ctx.db.patch(row._id, { nextAt: until });
		await ctx.scheduler.runAfter(until - now, internal.bookings.guestEmailDelivery.send, { deliveryId: row._id, attempt: 0 });
	}
}

/** Takes back the emails a save at `since` queued for a stay. False, and nothing changed, when one of them was tried already. */
export async function takeBackGuestEmails(ctx: MutationCtx, sourceId: string, since: number): Promise<boolean> {
	const rows = (await ctx.db.query('guestEmailDeliveries').withIndex('by_sourceId_and_kind', (q) => q.eq('sourceId', sourceId)).take(200)).filter((row) => row.createdAt >= since);
	if (rows.some((row) => row.state !== 'queued' || row.attempts > 0)) return false;
	for (const row of rows) await ctx.db.delete(row._id);
	return true;
}

type BookingKind = Exclude<GuestEmailKind, 'notification'>;
/** Why this booking should not get this email now, as a stored code; null when it should. */
function blocker(kind: BookingKind, recipient: string, booking: Doc<'bookings'>, settings: EffectiveSettings): string | null {
	const current = kind === 'owner_confirmed' ? ownerNotificationEmail(settings) : booking.guestEmail;
	if (normalizeEmail(current ?? '') !== normalizeEmail(recipient)) return 'recipient_changed';
	const live = booking.status === 'confirmed' || booking.status === 'completed';
	if (kind === 'stay_confirmed' || kind === 'owner_confirmed') return live ? null : 'stay_ineligible';
	if (kind === 'stay_cancelled') return booking.status === 'cancelled' ? null : 'stay_ineligible';
	if (kind === 'booking_update') return booking.status === 'cancelled' ? 'stay_ineligible' : null;
	// A historical entry recorded without telling the guest gets no automatic lifecycle emails.
	return booking.status === 'confirmed' && !booking.guestEmailsOff ? null : 'stay_ineligible';
}

/** Nothing goes to a guest who asked to be erased. The owner's own email is still sent. */
const erasedGuest = async (ctx: QueryCtx, kind: BookingKind, booking: Doc<'bookings'>) => kind !== 'owner_confirmed' && await isErased(ctx, booking);

const askedByStaff = (row: Delivery) => row.audit.some((entry) => entry.action === 'resend');

/** The same for a queued row, whichever part of the app wrote it. */
async function rowBlocker(ctx: QueryCtx, row: Delivery, byStaff: boolean, now: number): Promise<string | null> {
	if (row.kind === 'notification') {
		const refusal = row.jobId ? await attemptRefusal(ctx, row.jobId, row.recipient, byStaff, now) : 'gone';
		return refusal === 'gone' ? 'stay_gone' : refusal === null || refusal === 'paused' || refusal === 'recipient_changed' || refusal === 'rewrite' ? refusal : 'stay_ineligible';
	}
	const bookingId = ctx.db.normalizeId('bookings', row.sourceId);
	const booking = bookingId ? await ctx.db.get(bookingId) : null;
	if (!booking) return 'stay_gone';
	if (await erasedGuest(ctx, row.kind, booking)) return 'stay_ineligible';
	return blocker(row.kind, row.recipient, booking, await getEffectiveSettings(ctx));
}

/** Queues one email event once. False when that event was already queued or the booking should not get it. `wait`: how long it stays unsent, while whoever saved can still take it back. */
export async function queueGuestEmail(
	ctx: MutationCtx,
	job: { key: string; kind: BookingKind; booking: Doc<'bookings'>; recipient: string; locale: MessageLanguage; wait?: number },
	actor = 'system',
	now = Date.now(),
): Promise<boolean> {
	if (await ctx.db.query('guestEmailDeliveries').withIndex('by_key', (q) => q.eq('key', job.key)).first()) return false;
	if (await erasedGuest(ctx, job.kind, job.booking) || blocker(job.kind, job.recipient, job.booking, await getEffectiveSettings(ctx))) return false;
	const deliveryId = await ctx.db.insert('guestEmailDeliveries', {
		key: job.key, kind: job.kind, sourceId: job.booking._id, recipient: job.recipient, locale: job.locale,
		state: 'queued', attempts: 0, nextAt: now + (job.wait ?? 0), createdAt: now, sendKey: `guest-email/${job.key}`,
		audit: [{ at: now, by: actor, action: 'queued' }],
	});
	await ctx.scheduler.runAfter(job.wait ?? 0, internal.bookings.guestEmailDelivery.send, { deliveryId, attempt: 0 });
	return true;
}

/** Queues one try of the notifications engine, with the message it wrote. */
export async function queueNotificationEmail(ctx: MutationCtx, email: {
	jobId: Id<'notificationJobs'>; tryIndex: number; message: MessageId; sourceId: string; locale: MessageLanguage; envelope: NonNullable<Delivery['envelope']>;
}, now = Date.now()) {
	const { envelope, ...job } = email, key = notificationEmailKey(job.jobId, job.tryIndex);
	const deliveryId = await ctx.db.insert('guestEmailDeliveries', {
		...job, key, kind: 'notification', recipient: envelope.to, envelope, state: 'queued', attempts: 0, nextAt: now, createdAt: now,
		sendKey: `guest-email/${key}`, audit: [{ at: now, by: 'system', action: 'queued' }],
	});
	await ctx.scheduler.runAfter(0, internal.bookings.guestEmailDelivery.send, { deliveryId, attempt: 0 });
}

const notificationEmailKey = (jobId: Id<'notificationJobs'>, tryIndex: number) => `notification:${jobId}:${tryIndex}`;
/** The outbox row of one of an engine message's tries. */
export const notificationEmail = (ctx: QueryCtx, jobId: Id<'notificationJobs'>, tryIndex: number) =>
	ctx.db.query('guestEmailDeliveries').withIndex('by_key', (q) => q.eq('key', notificationEmailKey(jobId, tryIndex))).first();

const LIFECYCLE = {
	cancellation: { kind: 'stay_cancelled', marker: (b: Doc<'bookings'>) => b.cancellationEmailQueuedAt },
	preArrival: { kind: 'pre_arrival', marker: (b: Doc<'bookings'>) => b.preArrivalEmailQueuedAt },
	review: { kind: 'post_stay', marker: (b: Doc<'bookings'>) => b.reviewEmailQueuedAt },
	// Updates queued for the same revision are one email with that revision's details.
	updated: { kind: 'booking_update', marker: (b: Doc<'bookings'>) => b.revision ?? 0 },
} as const;

/** Queues a lifecycle email once per event (the marker the booking recorded when it happened). */
export async function queueLifecycleGuestEmail(ctx: MutationCtx, bookingId: Id<'bookings'>, event: keyof typeof LIFECYCLE, wait = 0): Promise<boolean> {
	const booking = await ctx.db.get(bookingId);
	const recipient = booking?.guestEmail?.trim();
	const marker = booking && LIFECYCLE[event].marker(booking);
	if (!booking || !recipient || marker === undefined) return false;
	const kind = LIFECYCLE[event].kind;
	if (event === 'updated' || event === 'cancellation') {
		// They haven't heard of the stay yet: its confirmation says how it is by then, and of one cancelled by then nothing goes.
		const now = Date.now(), first = (await ctx.db.query('guestEmailDeliveries').withIndex('by_sourceId_and_kind', (q) => q.eq('sourceId', bookingId).eq('kind', 'stay_confirmed')).take(20)).filter((row) => stillWaits(row, now));
		if (first.length && (event === 'cancellation' || first.some((row) => normalizeEmail(row.recipient) === normalizeEmail(recipient)))) return false;
		// The address was put right meanwhile: the confirmation goes there instead.
		if (first.length) return await queueGuestEmail(ctx, { key: `stay_confirmed:${booking._id}:${marker}`, kind: 'stay_confirmed', booking, recipient, locale: bookingLocale(booking), wait });
	}
	return await queueGuestEmail(ctx, { key: `${kind}:${booking._id}:${marker}`, kind, booking, recipient, locale: bookingLocale(booking), wait });
}

/** The message for a job's first attempt (with its new My trip link, if any); null when email is not set up. */
async function buildEnvelope(ctx: MutationCtx, row: Delivery, now: number) {
	const from = readEnv('EMAIL_FROM'), bookingId = ctx.db.normalizeId('bookings', row.sourceId);
	const booking = bookingId ? await ctx.db.get(bookingId) : null;
	// The engine's messages come with theirs.
	if (!from || !readEnv('RESEND_API_KEY') || !booking || row.kind === 'notification') return null;
	const settings = await getEffectiveSettings(ctx), sender = { from: fromHeader(from, settings), to: row.recipient };
	if (row.kind === 'owner_confirmed') {
		const stay = await stayEmailFacts(ctx, booking, settings, { kind: row.kind, locale: row.locale, tripLink: null });
		return { envelope: { ...sender, ...ownerEmail({ ...stay, guestEmail: booking.guestEmail ?? '', guestPhone: booking.guestPhone }, settings) }, grantId: undefined };
	}
	const base = guestSiteBase();
	// Null when My trip links are off or the stay's receipts have closed: the email then has no button.
	const issued = base ? await issueTripLink(ctx, { bookingId: booking._id, scope: 'trip_view', actor: `system:email:${row.kind}` }, now) : null;
	const stay = await stayEmailFacts(ctx, booking, settings, { kind: row.kind, locale: row.locale, tripLink: base && issued ? tripLinkUrl(base, row.locale, issued.token) : null });
	return { envelope: { ...sender, ...bookingEmail(row.kind, row.locale, stay, settings) }, grantId: issued?.grantId };
}

/** Ends a job. The stored message (and any secret in it) goes; an unsent link is withdrawn. */
async function end(ctx: MutationCtx, row: Delivery, now: number,
	outcome: { state: 'sent'; providerId: string; issue?: string } | { state: 'failed'; issue: string; keepGrant?: boolean }) {
	const unsure = outcome.state === 'failed' && (row.uncertain === true || outcome.keepGrant === true);
	if (row.jobId && row.tryIndex !== undefined) {
		if (unsure) await noteAttempt(ctx, row.jobId, row.tryIndex, { lost: UNCERTAIN.has((row.state === 'sending' ? outcome.issue : row.issue) ?? ''), again: false }, now);
		await finishTry(ctx, row.jobId, row.tryIndex, { state: unsure ? 'unsure' : outcome.state, code: outcome.issue?.startsWith('provider') ? 'refused' : outcome.issue }, now);
	}
	// Nothing went out: the engine holds the message, or writes it again, and staff find it there.
	if (outcome.state === 'failed' && (outcome.issue === 'paused' || outcome.issue === 'rewrite') && !unsure) {
		await ctx.db.delete(row._id);
		return null;
	}
	if (outcome.state === 'failed' && row.grantId && !outcome.keepGrant) await withdrawTripLink(ctx, row.grantId);
	await ctx.db.patch(row._id, outcome.state === 'sent'
		? { state: 'sent', providerId: outcome.providerId, sentAt: now, issue: outcome.issue, envelope: undefined, nextAt: now }
		: { state: 'failed', issue: outcome.issue, envelope: undefined, nextAt: now, ...(outcome.keepGrant ? {} : { grantId: undefined }) });
	return null;
}

async function failAttempt(ctx: MutationCtx, row: Delivery, issue: string, now: number) {
	// One attempt that may have gone out keeps the whole job uncertain: its link stays and staff check first.
	const uncertain = row.uncertain === true || UNCERTAIN.has(issue);
	if (uncertain && !row.uncertain) await ctx.db.patch(row._id, { uncertain: true });
	if (row.attempts >= MAX_ATTEMPTS) return await end(ctx, row, now, { state: 'failed', issue, keepGrant: uncertain });
	const nextAt = now + RETRY_MS * 2 ** (row.attempts - 1);
	await ctx.db.patch(row._id, { state: 'retry', issue, nextAt });
	await ctx.scheduler.runAt(nextAt, internal.bookings.guestEmailDelivery.send, { deliveryId: row._id, attempt: row.attempts });
	return null;
}

/** Starts one attempt; null when there is nothing to send (a stale attempt, or a job that ends here). */
export async function prepareGuestEmail(ctx: MutationCtx, args: GuestEmailAttempt, now = Date.now()): Promise<PreparedGuestEmail | null> {
	const row = await ctx.db.get(args.deliveryId);
	if (!row || row.attempts !== args.attempt || (row.state !== 'queued' && row.state !== 'retry')) return null;
	// A later save put it off: it has a step of its own then.
	if (stillWaits(row, now)) return null;
	const problem = await rowBlocker(ctx, row, askedByStaff(row), now);
	// Nobody was told, and by now there is nothing to tell, or a later email says it: no failure for staff to look at.
	if (waitedForUndo(row) && (problem === 'stay_ineligible' || problem === 'recipient_changed' || row.kind === 'booking_update' && (await latestGuestEmail(ctx, row.sourceId, row.kind))?._id !== row._id)) {
		await ctx.db.delete(row._id);
		return null;
	}
	if (problem) return await end(ctx, row, now, { state: 'failed', issue: problem });
	if (row.firstSendAt !== undefined && now - row.firstSendAt >= SAFE_REPLAY_MS) {
		// The first send may have gone out: keep its link, and send nothing more without a staff check.
		return await end(ctx, row, now, { state: 'failed', issue: 'outcome_unknown', keepGrant: true });
	}
	const built = row.envelope ? { envelope: row.envelope, grantId: row.grantId } : await buildEnvelope(ctx, row, now);
	if (!built) return await end(ctx, row, now, { state: 'failed', issue: 'not_configured' });
	const { envelope } = built;
	if (row.jobId && row.tryIndex !== undefined) await noteAttempt(ctx, row.jobId, row.tryIndex, { lost: UNCERTAIN.has(row.issue ?? ''), again: true }, now);
	if (!row.envelope) await ctx.db.patch(row._id, { envelope, grantId: built.grantId });
	const attempt = row.attempts + 1;
	await ctx.db.patch(row._id, { state: 'sending', attempts: attempt, firstSendAt: row.firstSendAt ?? now, nextAt: now + LEASE_MS, issue: undefined });
	await ctx.scheduler.runAfter(LEASE_MS, internal.bookings.guestEmailDelivery.recover, { deliveryId: row._id, attempt });
	return { envelope, idempotencyKey: row.sendKey, attempt, kind: row.kind };
}

/** The provider's answer: accepted ends the job; anything else retries. */
export async function finishGuestEmail(ctx: MutationCtx, args: GuestEmailAttempt & { providerId?: string; issue?: string }, now = Date.now()) {
	const row = await ctx.db.get(args.deliveryId);
	if (!row || row.attempts !== args.attempt || row.state !== 'sending') return;
	if (!args.providerId) {
		await failAttempt(ctx, row, args.issue ?? 'no_response', now);
		return;
	}
	// Another issuer may have replaced this email's link meanwhile: the email still went out.
	const linked = row.grantId ? await tripLinkStands(ctx, row.grantId) : true;
	await end(ctx, row, now, { state: 'sent', providerId: args.providerId, issue: linked ? undefined : 'link_replaced' });
}

/**
 * News about an email the provider had accepted. `returned` and `complained`: guest messages use another app from
 * now on. The row stays `sent`, as the provider took it; the engine decides whether another app tells the guest.
 */
export async function emailReturned(ctx: MutationCtx, providerId: string, how: 'returned' | 'failed' | 'complained', now = Date.now()): Promise<boolean> {
	const row = await ctx.db.query('guestEmailDeliveries').withIndex('by_providerId', (q) => q.eq('providerId', providerId)).first();
	if (!row) return false;
	if (how !== 'failed' && row.kind !== 'owner_confirmed') await emailCameBack(ctx, row.recipient, how, now);
	// One that staff had sent again carried a My trip link of its own; the engine sees to the others.
	if (how !== 'complained' && row.kind === 'notification' && row.grantId) await withdrawTripLink(ctx, row.grantId, now);
	// Marked as spam: it arrived, so nothing goes out again.
	if (how !== 'complained' && row.jobId && row.tryIndex !== undefined) await finishTry(ctx, row.jobId, row.tryIndex, { state: 'failed', code: how === 'returned' ? 'returned' : 'not_delivered' }, now);
	return true;
}

/** The lease ran out with no answer recorded (the worker stopped): a failed attempt. */
export async function recoverGuestEmail(ctx: MutationCtx, args: GuestEmailAttempt, now = Date.now()) {
	const row = await ctx.db.get(args.deliveryId);
	if (row && row.attempts === args.attempt && row.state === 'sending') await failAttempt(ctx, row, 'worker_stopped', now);
}

/** Restarts steps the scheduler lost, at most 50 a state. True when a batch was full and more may remain. */
export async function sweepGuestEmails(ctx: MutationCtx, now = Date.now()): Promise<boolean> {
	let full = false;
	for (const state of ['queued', 'retry', 'sending'] as const) {
		const rows = await ctx.db.query('guestEmailDeliveries').withIndex('by_state_and_nextAt', (q) => q.eq('state', state).lte('nextAt', now - SWEEP_GRACE_MS)).take(SWEEP_BATCH);
		for (const row of rows) {
			if (state === 'sending') {
				await failAttempt(ctx, row, 'worker_stopped', now);
			} else {
				await ctx.db.patch(row._id, { nextAt: now });
				await ctx.scheduler.runAfter(0, internal.bookings.guestEmailDelivery.send, { deliveryId: row._id, attempt: row.attempts });
			}
		}
		full ||= rows.length === SWEEP_BATCH;
	}
	return full;
}

/** Why staff cannot send this job again for its booking as it is now; null when they can. */
export async function resendBlocker(ctx: QueryCtx, row: Delivery, now = Date.now()): Promise<string | null> {
	const problem = await rowBlocker(ctx, row, true, now);
	// A resend is written anew anyway.
	if (problem === 'rewrite') return null;
	if (problem === 'stay_gone') return 'The booking was deleted.';
	if (problem === 'recipient_changed') return 'The address on the booking changed. This email can only go to the address it was meant for.';
	return problem ? 'The booking no longer needs this email.' : null;
}

/**
 * A staff resend of an ended job: a new attempt under a new provider key, to the address stored on the
 * job (never another), recorded with who asked. Returns why it was refused, or null when queued.
 */
export async function resendGuestEmail(ctx: MutationCtx, row: Delivery, actor: string, providerChecked: boolean, now = Date.now()): Promise<string | null> {
	if (IN_FLIGHT.has(row.state)) return 'This email is already on its way.';
	if (needsProviderCheck(row) && !providerChecked) return 'Check the email provider’s history first: this email may already have arrived.';
	const refused = await resendBlocker(ctx, row, now);
	if (refused) return refused;
	// The engine writes its message anew, as the booking is now and with a link that works.
	const written: { envelope: NonNullable<Delivery['envelope']>; grantId?: Id<'tripLinkGrants'> } | null = row.jobId && row.tryIndex !== undefined
		? await ctx.runMutation(internal.notifications.run.rewriteEmail, { jobId: row.jobId, tryIndex: row.tryIndex, recipient: row.recipient }) : null;
	if (row.kind === 'notification' && !written) return 'Email sending is not set up.';
	await emailWorksAgain(ctx, row.recipient);
	await ctx.db.patch(row._id, {
		state: 'queued', attempts: 0, nextAt: now, sendKey: `guest-email/${row.key}/resend-${now}-${crypto.randomUUID().slice(0, 8)}`,
		firstSendAt: undefined, issue: undefined, uncertain: undefined, envelope: written?.envelope, grantId: written?.grantId,
		audit: [...row.audit, { at: now, by: actor, action: 'resend' as const, ...(providerChecked ? { providerChecked } : {}) }].slice(-AUDIT_LIMIT),
	});
	await ctx.scheduler.runAfter(0, internal.bookings.guestEmailDelivery.send, { deliveryId: row._id, attempt: 0 });
	return null;
}
