import { v } from 'convex/values';
import { Resend } from 'resend';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { internalAction, internalMutation, publicMutation, publicQuery } from '../auth/model';
import { enforceRateLimit, rateLimitReached } from '../messaging/model';
import { sha256 } from '../shared/displayTokens';
import { messageLanguage, type MessageLanguage } from '../shared/guestProfileOptions';
import { DAY_MS } from '../shared/time';
import { assertValidEmail, normalizeEmail } from '../shared/validation';
import { holdExpired } from './private/guestPay';
import { tripLinksEnabled, tripWindows } from './private/tripAccess';
import {
	finishTripDelivery, guestLocale, prepareTripDelivery, queueTripDelivery, recoverTripDelivery, sweepTripDeliveries,
	tripMailConfigured, type PreparedTripEmail,
} from './private/tripDelivery';
import { readEnv } from '../lib/env';

/**
 * "Find my trip" (shop plan W2a-2): a guest types the email they booked with and gets a fresh My trip
 * link by email. The answer never says whether a stay uses that email: the request does the same work
 * either way (rate limits, the same five bounded index reads, one scheduled dispatch) and always answers
 * "sent".
 * A link goes only to the address stored on the stay, as a transactional message, and replaces the old
 * link only once the email is accepted for delivery (private/tripDelivery.ts).
 */

const HOUR_MS = 60 * 60_000;
/**
 * Stays read per request, the same five bounded ranges for every address, newest first in each. Holds
 * (which anyone can make with any address) only fill `pending` while open and the never-paid `cancelled`
 * range once lapsed, so they can never push out a confirmed, completed, or paid and cancelled stay.
 */
const STATUS_RANGES = [['confirmed', 10], ['completed', 10], ['pending', 5]] as const;
/**
 * Cancelled stays come in two ranges split by `amountPaid` alone: not `paymentStatus` (a part payment
 * stays `pending`) and not `cancelledBy` (a late deposit on a lapsed hold keeps `system:expiry` and has
 * money to refund). The paid range is ordered by amount, so past five it keeps the five largest payments;
 * only real money enters it, and the ranking orders what is kept by date.
 */
const CANCELLED_ROWS = 5;
const LOOKUP_ROWS = STATUS_RANGES.reduce((sum, [, rows]) => sum + rows, 0) + 2 * CANCELLED_ROWS;
/** Stays sent per request (newest first), each in its own email. */
const MAX_STAYS = 3;
/** Requests per typed address (an hour and a day) and per browser session (an hour). */
const ADDRESS_LIMIT = 3;
const ADDRESS_DAILY_LIMIT = 5;
const CLIENT_LIMIT = 10;
/**
 * Requests an hour for the whole site: only a circuit breaker against a flood, far above real use. The
 * budget that matters, emails sent, is counted where a stay is actually emailed (`queueTripDelivery`),
 * so requests for addresses with no stay can never use up a real guest's chance.
 */
const REQUEST_BREAKER = 5000;
/** The browser's random session key (crypto.randomUUID or similar). */
const CLIENT_KEY = /^[A-Za-z0-9-]{16,64}$/;

const encoder = new TextEncoder();

/** Server-only HMAC key for address hashes; recovery stays off whenever it is unset or blank. */
function recoveryHashSecret(): string | null {
	const secret = readEnv('TRIP_RECOVERY_HASH_SECRET')?.trim();
	return secret ? secret : null;
}

/**
 * Purpose-labelled HMAC-SHA256 keyed by `TRIP_RECOVERY_HASH_SECRET`, so neither rate-limit keys nor
 * scheduled dispatch arguments hold the address or allow an offline dictionary attack against DB rows.
 */
async function addressHash(email: string, secret: string): Promise<string> {
	const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(`trip-recovery-to:v2:${email}`));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function plausibleEmail(email: string) {
	if (email.length > 254) return false;
	try {
		assertValidEmail(email);
		return true;
	} catch {
		return false;
	}
}

const requestResult = v.union(
	v.object({ state: v.literal('sent') }),
	v.object({ state: v.literal('limited') }),
	v.object({ state: v.literal('invalid') }),
	v.object({ state: v.literal('off') }),
);

/**
 * Whether Find my trip can email a link: the `guestTripRecovery` switch is on, email can be sent, and
 * `TRIP_RECOVERY_HASH_SECRET` is configured. The Find page offers its form on it, the site footer shows
 * My trip, and My trip's "link no longer works" screen offers Find my trip first.
 */
export const status = publicQuery({
	reason: "Find my trip: whether the form is offered, and the footer's My trip link and My trip's fresh-link button; reads only the switch and whether email is configured, no data.",
	args: {},
	returns: v.object({ available: v.boolean() }),
	handler: async () => ({ available: tripLinksEnabled() && tripMailConfigured() && Boolean(recoveryHashSecret()) }),
});

/**
 * Anyone may ask. `sent` whether or not a stay uses the email; `limited` and `invalid` depend only on the
 * request itself, never on what is stored; `off` while the switch is off.
 */
export const request = publicMutation({
	reason: "Find my trip: one answer whether or not a stay uses the email; tries limited per address hash, browser session and site; a link goes only to a stay's stored address.",
	args: { email: v.string(), locale: v.string(), client: v.string() },
	returns: requestResult,
	handler: async (ctx, args) => {
		const secret = recoveryHashSecret();
		if (!tripLinksEnabled() || !tripMailConfigured() || !secret) return { state: 'off' as const };
		const email = normalizeEmail(args.email);
		if (!plausibleEmail(email) || !CLIENT_KEY.test(args.client)) return { state: 'invalid' as const };
		const emailHash = await addressHash(email, secret);
		const limits = [
			[`trip-recovery:to:${emailHash}`, ADDRESS_LIMIT, HOUR_MS],
			[`trip-recovery:to-day:${emailHash}`, ADDRESS_DAILY_LIMIT, DAY_MS],
			[`trip-recovery:client:${await sha256(`trip-recovery-client:v1:${args.client}`)}`, CLIENT_LIMIT, HOUR_MS],
			['trip-recovery:global', REQUEST_BREAKER, HOUR_MS],
		] as const;
		for (const [key, limit] of limits) {
			if (await rateLimitReached(ctx, key, limit)) return { state: 'limited' as const };
		}
		for (const [key, limit, window] of limits) await enforceRateLimit(ctx, key, limit, window);
		// The same work whatever it finds: the same bounded reads, one scheduled dispatch (with no stays, or some).
		const cancelled = (paid: boolean) => ctx.db.query('bookings')
			.withIndex('by_guestEmailNormalized_and_status_and_amountPaid', (q) => {
				const range = q.eq('guestEmailNormalized', email).eq('status', 'cancelled');
				return paid ? range.gt('amountPaid', 0) : range.eq('amountPaid', 0);
			})
			.order('desc')
			.take(CANCELLED_ROWS);
		const ranges = await Promise.all([
			...STATUS_RANGES.map(([status, rows]) => ctx.db.query('bookings')
				.withIndex('by_guestEmailNormalized_and_status', (q) => q.eq('guestEmailNormalized', email).eq('status', status))
				.order('desc')
				.take(rows)),
			cancelled(true),
			cancelled(false),
		]);
		const stays = ranges.flat().sort((a, b) => b._creationTime - a._creationTime);
		await ctx.scheduler.runAfter(0, internal.bookings.tripRecovery.dispatch, {
			bookingIds: stays.map((stay) => stay._id), emailHash, locale: guestLocale(args.locale),
		});
		return { state: 'sent' as const };
	},
});

/**
 * Which of a guest's stays get an email first (lower first), or null for none: its receipts have closed,
 * or it never became a stay (a hold that lapsed unpaid; anyone can make one with any address). Live stays
 * (not cancelled, trip view still open) come first, those confirmed or paid before unpaid holds; then
 * cancelled stays that were paid; then past stays; last, cancelled stays that were never paid.
 */
function stayRank(booking: Doc<'bookings'>, now: number): number | null {
	const { viewUntil, receiptsUntil } = tripWindows(booking);
	if (now >= receiptsUntil) return null;
	// Gross money received (corrections lower it; refunds do not), so a paid stay that was refunded still counts.
	const paid = booking.amountPaid > 0;
	const lapsed = holdExpired(booking, now);
	if (lapsed && !paid) return null;
	if (booking.status === 'cancelled' || lapsed) return paid ? 2 : 4;
	if (now >= viewUntil) return 3;
	return paid || booking.status !== 'pending' ? 0 : 1;
}

/**
 * Queues one email per eligible stay, at most three: the stay still has the typed address, staff did not
 * mark it as one that gets no guest email, and `stayRank` keeps it. Best rank first, newest first within
 * a rank. Each email is in the stay's saved language, else the asking page's.
 */
export const dispatch = internalMutation({
	args: { bookingIds: v.array(v.id('bookings')), emailHash: v.string(), locale: messageLanguage },
	returns: v.null(),
	handler: async (ctx, args) => {
		const secret = recoveryHashSecret();
		// Switching recovery off (or unsetting the hash secret) stops requests that have not become a dispatch yet.
		if (!tripLinksEnabled() || !secret) return null;
		const now = Date.now();
		const ranked: { bookingId: Id<'bookings'>; recipient: string; locale: MessageLanguage; rank: number }[] = [];
		// `bookingIds` come newest first; the sort below is stable, so each rank keeps that order.
		for (const bookingId of args.bookingIds.slice(0, LOOKUP_ROWS)) {
			const booking = await ctx.db.get(bookingId);
			if (!booking?.guestEmail || booking.guestEmailsOff) continue;
			if (await addressHash(normalizeEmail(booking.guestEmail), secret) !== args.emailHash) continue;
			const rank = stayRank(booking, now);
			// The stay's own language (T14); the asking page's only for a stay that saved none.
			if (rank !== null) ranked.push({ bookingId, recipient: booking.guestEmail.trim(), locale: booking.guestLocale ?? args.locale, rank });
		}
		ranked.sort((a, b) => a.rank - b.rank);
		for (const { bookingId, recipient, locale } of ranked.slice(0, MAX_STAYS)) {
			await queueTripDelivery(ctx, { bookingId, recipient, locale }, now);
		}
		return null;
	},
});

const attemptArgs = { deliveryId: v.id('tripRecoveryDeliveries'), attempt: v.number() };

export const prepareSend = internalMutation({
	args: attemptArgs,
	handler: async (ctx, args): Promise<PreparedTripEmail | null> => await prepareTripDelivery(ctx, args),
});

export const finishSend = internalMutation({
	args: { ...attemptArgs, providerId: v.optional(v.string()), issue: v.optional(v.string()) },
	returns: v.null(),
	handler: async (ctx, args) => {
		await finishTripDelivery(ctx, args);
		return null;
	},
});

export const recoverSend = internalMutation({
	args: attemptArgs,
	returns: v.null(),
	handler: async (ctx, args) => {
		await recoverTripDelivery(ctx, args);
		return null;
	},
});

/** A fixed code for the delivery row: the provider's error name, never its message (which can quote the address). */
function providerIssue(name: unknown) {
	return typeof name === 'string' && /^[a-z_]{1,48}$/.test(name) ? `provider:${name}` : 'provider_error';
}

/** One attempt: the same email under the same provider key every time, so an accepted send is never repeated. */
export const send = internalAction({
	args: attemptArgs,
	returns: v.null(),
	handler: async (ctx, args) => {
		const prepared: PreparedTripEmail | null = await ctx.runMutation(internal.bookings.tripRecovery.prepareSend, args);
		if (!prepared) return null;
		let providerId: string | undefined;
		let issue: string | undefined;
		try {
			const { data, error } = await new Resend(readEnv('RESEND_API_KEY')).emails.send(prepared.envelope, { idempotencyKey: prepared.idempotencyKey });
			providerId = data?.id;
			if (!providerId) issue = providerIssue(error?.name);
		} catch {
			issue = 'no_response';
		}
		await ctx.runMutation(internal.bookings.tripRecovery.finishSend, { deliveryId: args.deliveryId, attempt: prepared.attempt, providerId, issue });
		return null;
	},
});

/**
 * Deletes ended rows past their retention and restarts any step the scheduler lost. Each ended dispatch
 * schedules a run for its deletion time; crons.ts also runs it every 30 minutes. Chains while batches are full.
 */
export const sweepDeliveries = internalMutation({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		if (await sweepTripDeliveries(ctx)) await ctx.scheduler.runAfter(0, internal.bookings.tripRecovery.sweepDeliveries, {});
		return null;
	},
});
