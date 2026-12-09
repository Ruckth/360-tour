import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { fromHeader, getEffectiveSettings, ownerNotificationEmail } from '../../settings/model';
import type { MessageLanguage } from '../../shared/guestProfileOptions';
import type { EffectiveSettings } from '../../shared/siteSettings';
import { checkoutBalance, stayMoney } from '../../shared/stayMoney';
import { normalizeEmail } from '../../shared/validation';
import { bookingEmail, ownerEmail, type StayFacts } from './guestEmailLayout';
import { confirmTripLink, issueTripLink, withdrawTripLink } from './tripAccess';
import { guestSiteBase, tripLinkUrl } from './tripDelivery';

/**
 * The guest email outbox (shop plan W5a-1, contract D). A job is queued once per event key and sent by
 * `bookings/guestEmailDelivery:send`. The first attempt builds the message (in the stay's language, with
 * a fresh My trip link when links are on) and stores it; every automatic retry sends that same message
 * under the same provider key, so an accepted send is replayed, never repeated. Staff may resend an
 * ended job: a new, audited attempt to the address fixed when it was queued, under a new key.
 *
 * Transactional only. No job carries offers; a later offers block must check marketing permission when
 * the message is built and leave the offers out (never the email) when it no longer holds.
 */

type Delivery = Doc<'guestEmailDeliveries'>;
export type GuestEmailKind = Delivery['kind'];
export type GuestEmailAttempt = { deliveryId: Id<'guestEmailDeliveries'>; attempt: number };
export type PreparedGuestEmail = { envelope: NonNullable<Delivery['envelope']>; idempotencyKey: string; attempt: number };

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

/**
 * The `localizedGuestDelivery` switch (off unless `GUEST_LOCALIZED_DELIVERY_ENABLED=true`). Off, booking
 * emails take the direct path (confirmationDelivery.ts, private/emails.ts) and nothing new is queued here;
 * jobs already queued still finish, and staff can still resend them.
 */
export function localizedGuestDeliveryEnabled(): boolean {
	return process.env.GUEST_LOCALIZED_DELIVERY_ENABLED === 'true';
}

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

/** Why this booking should not get this email now, as a stored code; null when it should. */
function blocker(kind: GuestEmailKind, recipient: string, booking: Doc<'bookings'>, settings: EffectiveSettings): string | null {
	const current = kind === 'owner_confirmed' ? ownerNotificationEmail(settings) : booking.guestEmail;
	if (normalizeEmail(current ?? '') !== normalizeEmail(recipient)) return 'recipient_changed';
	const live = booking.status === 'confirmed' || booking.status === 'completed';
	if (kind === 'stay_confirmed' || kind === 'owner_confirmed') return live ? null : 'stay_ineligible';
	if (kind === 'stay_cancelled') return booking.status === 'cancelled' ? null : 'stay_ineligible';
	if (kind === 'booking_update') return booking.status === 'cancelled' ? 'stay_ineligible' : null;
	// A historical entry recorded without telling the guest gets no automatic lifecycle emails.
	return booking.status === 'confirmed' && !booking.guestEmailsOff ? null : 'stay_ineligible';
}

/** Queues one email event once. False when that event was already queued or the booking should not get it. */
export async function queueGuestEmail(
	ctx: MutationCtx,
	job: { key: string; kind: GuestEmailKind; booking: Doc<'bookings'>; recipient: string; locale: MessageLanguage },
	actor = 'system',
	now = Date.now(),
): Promise<boolean> {
	if (await ctx.db.query('guestEmailDeliveries').withIndex('by_key', (q) => q.eq('key', job.key)).first()) return false;
	if (blocker(job.kind, job.recipient, job.booking, await getEffectiveSettings(ctx))) return false;
	const deliveryId = await ctx.db.insert('guestEmailDeliveries', {
		key: job.key, kind: job.kind, sourceId: job.booking._id, recipient: job.recipient, locale: job.locale,
		state: 'queued', attempts: 0, nextAt: now, createdAt: now, sendKey: `guest-email/${job.key}`,
		audit: [{ at: now, by: actor, action: 'queued' }],
	});
	await ctx.scheduler.runAfter(0, internal.bookings.guestEmailDelivery.send, { deliveryId, attempt: 0 });
	return true;
}

const LIFECYCLE = {
	cancellation: { kind: 'stay_cancelled', marker: (b: Doc<'bookings'>) => b.cancellationEmailQueuedAt },
	preArrival: { kind: 'pre_arrival', marker: (b: Doc<'bookings'>) => b.preArrivalEmailQueuedAt },
	review: { kind: 'post_stay', marker: (b: Doc<'bookings'>) => b.reviewEmailQueuedAt },
	// Updates queued for the same revision are one email with that revision's details.
	updated: { kind: 'booking_update', marker: (b: Doc<'bookings'>) => b.revision ?? 0 },
} as const;

/** A lifecycle email the direct path scheduled, queued here instead while the switch is on. */
export async function queueLifecycleGuestEmail(ctx: MutationCtx, bookingId: Id<'bookings'>, event: keyof typeof LIFECYCLE): Promise<boolean> {
	const booking = await ctx.db.get(bookingId);
	const recipient = booking?.guestEmail?.trim();
	const marker = booking && LIFECYCLE[event].marker(booking);
	if (!booking || !recipient || marker === undefined) return false;
	const kind = LIFECYCLE[event].kind;
	return await queueGuestEmail(ctx, { key: `${kind}:${booking._id}:${marker}`, kind, booking, recipient, locale: bookingLocale(booking) });
}

/** The message for a job's first attempt (with its new My trip link, if any); null when email is not set up. */
async function buildEnvelope(ctx: MutationCtx, row: Delivery, booking: Doc<'bookings'>, settings: EffectiveSettings, now: number) {
	const from = process.env.EMAIL_FROM;
	if (!from || !process.env.RESEND_API_KEY) return null;
	const property = await ctx.db.get(booking.propertyId);
	const stay: StayFacts = {
		guestName: booking.guestName, villa: property?.name ?? settings.businessName, checkIn: booking.checkIn, checkOut: booking.checkOut,
		nights: booking.nights, guests: booking.guests, total: booking.total, currency: booking.currency, tripLink: null,
	};
	const sender = { from: fromHeader(from, settings), to: row.recipient };
	if (row.kind === 'owner_confirmed') {
		return { envelope: { ...sender, ...ownerEmail({ ...stay, guestEmail: booking.guestEmail ?? '', guestPhone: booking.guestPhone }, settings) }, grantId: undefined };
	}
	const base = guestSiteBase();
	// Null when My trip links are off or the stay's receipts have closed: the email then has no button.
	const issued = base ? await issueTripLink(ctx, { bookingId: booking._id, scope: 'trip_view', actor: `system:email:${row.kind}`, replace: false }, now) : null;
	stay.tripLink = base && issued ? tripLinkUrl(base, row.locale, issued.token) : null;
	if (row.kind === 'booking_update' && booking.rangeOffer) {
		const pay = base && booking.accessToken ? new URL(`${base}${row.locale === 'en' ? '' : `/${row.locale}`}/booking/pay`) : null;
		pay?.searchParams.set('bookingId', booking._id);
		if (pay && booking.accessToken) pay.searchParams.set('token', booking.accessToken);
		stay.rangeUpdate = {
			minimumTotal: booking.rangeOffer.minimumTotal, maximumTotal: booking.rangeOffer.maximumTotal, condition: booking.rangeFinal?.condition,
			credit: stayMoney(booking).net, amountDue: checkoutBalance(booking), payLink: pay?.toString() ?? null,
		};
	}
	if (row.kind === 'stay_cancelled' && (booking.cancelledBy === 'system:expiry' || booking.cancelledBy === 'system:stripe')
		&& booking.rangeOffer && booking.paymentStatus === 'refunded') stay.unavailableRefund = stayMoney(booking).refunded;
	return { envelope: { ...sender, ...bookingEmail(row.kind, row.locale, stay, settings) }, grantId: issued?.grantId };
}

/** Ends a job. The stored message (and any secret in it) goes; an unsent link is withdrawn. */
async function end(ctx: MutationCtx, row: Delivery, now: number,
	outcome: { state: 'sent'; providerId: string; issue?: string } | { state: 'failed'; issue: string; keepGrant?: boolean }) {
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
	const bookingId = ctx.db.normalizeId('bookings', row.sourceId);
	const booking = bookingId ? await ctx.db.get(bookingId) : null;
	if (!booking) return await end(ctx, row, now, { state: 'failed', issue: 'stay_gone' });
	const settings = await getEffectiveSettings(ctx);
	const problem = blocker(row.kind, row.recipient, booking, settings);
	if (problem) return await end(ctx, row, now, { state: 'failed', issue: problem });
	if (row.firstSendAt !== undefined && now - row.firstSendAt >= SAFE_REPLAY_MS) {
		// The first send may have gone out: keep its link, and send nothing more without a staff check.
		return await end(ctx, row, now, { state: 'failed', issue: 'outcome_unknown', keepGrant: true });
	}
	const built = row.envelope ? { envelope: row.envelope, grantId: row.grantId } : await buildEnvelope(ctx, row, booking, settings, now);
	if (!built) return await end(ctx, row, now, { state: 'failed', issue: 'not_configured' });
	const { envelope } = built;
	if (!row.envelope) await ctx.db.patch(row._id, { envelope, grantId: built.grantId });
	const attempt = row.attempts + 1;
	await ctx.db.patch(row._id, { state: 'sending', attempts: attempt, firstSendAt: row.firstSendAt ?? now, nextAt: now + LEASE_MS, issue: undefined });
	await ctx.scheduler.runAfter(LEASE_MS, internal.bookings.guestEmailDelivery.recover, { deliveryId: row._id, attempt });
	return { envelope, idempotencyKey: row.sendKey, attempt };
}

/** The provider's answer: accepted retires the stay's older My trip links; anything else retries. */
export async function finishGuestEmail(ctx: MutationCtx, args: GuestEmailAttempt & { providerId?: string; issue?: string }, now = Date.now()) {
	const row = await ctx.db.get(args.deliveryId);
	if (!row || row.attempts !== args.attempt || row.state !== 'sending') return;
	if (!args.providerId) {
		await failAttempt(ctx, row, args.issue ?? 'no_response', now);
		return;
	}
	// Another issuer may have replaced this email's link meanwhile: the email still went out.
	const linked = row.grantId ? await confirmTripLink(ctx, row.grantId, now) : true;
	await end(ctx, row, now, { state: 'sent', providerId: args.providerId, issue: linked ? undefined : 'link_replaced' });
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
export function resendBlocker(row: Delivery, booking: Doc<'bookings'> | null, settings: EffectiveSettings): string | null {
	if (!booking) return 'The booking was deleted.';
	const problem = blocker(row.kind, row.recipient, booking, settings);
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
	const bookingId = ctx.db.normalizeId('bookings', row.sourceId);
	const booking = bookingId ? await ctx.db.get(bookingId) : null;
	const refused = resendBlocker(row, booking, await getEffectiveSettings(ctx));
	if (refused) return refused;
	await ctx.db.patch(row._id, {
		state: 'queued', attempts: 0, nextAt: now, sendKey: `guest-email/${row.key}/resend-${now}-${crypto.randomUUID().slice(0, 8)}`,
		firstSendAt: undefined, issue: undefined, uncertain: undefined, envelope: undefined, grantId: undefined,
		audit: [...row.audit, { at: now, by: actor, action: 'resend' as const, ...(providerChecked ? { providerChecked } : {}) }].slice(-AUDIT_LIMIT),
	});
	await ctx.scheduler.runAfter(0, internal.bookings.guestEmailDelivery.send, { deliveryId: row._id, attempt: 0 });
	return null;
}
