import { v } from 'convex/values';
import { Resend } from 'resend';
import { internal } from '../_generated/api';
import { internalAction, internalMutation, publicMutation, publicQuery } from '../auth/model';
import { enforceRateLimit, rateLimitReached } from '../messaging/model';
import { sha256 } from '../shared/displayTokens';
import { messageLanguage } from '../shared/guestProfileOptions';
import { assertValidEmail, normalizeEmail } from '../shared/validation';
import { tripRecoveryEnabled, tripWindows } from './private/tripAccess';
import {
	finishTripDelivery, guestLocale, prepareTripDelivery, queueTripDelivery, recoverTripDelivery, sweepTripDeliveries,
	tripMailConfigured, type PreparedTripEmail,
} from './private/tripDelivery';

/**
 * "Find my trip" (shop plan W2a-2): a guest types the email they booked with and gets a fresh My trip
 * link by email. The answer never says whether a stay uses that email: the request does the same work
 * either way (rate limits, one bounded index read, one scheduled dispatch) and always answers "sent".
 * A link goes only to the address stored on the stay, as a transactional message, and replaces the old
 * link only once the email is accepted for delivery (private/tripDelivery.ts).
 */

const HOUR_MS = 60 * 60_000;
/** Stays read through the email index per request. */
const LOOKUP_ROWS = 10;
/** Stays sent per request (newest first), each in its own email. */
const MAX_STAYS = 3;
/** Requests an hour: per typed address, per browser session, and for the whole site. */
const ADDRESS_LIMIT = 3;
const CLIENT_LIMIT = 10;
const GLOBAL_LIMIT = 300;
/** The browser's random session key (crypto.randomUUID or similar). */
const CLIENT_KEY = /^[A-Za-z0-9-]{16,64}$/;

/** Purpose-labelled, so neither the rate-limit key nor the dispatch argument holds the address itself. */
const addressHash = (email: string) => sha256(`trip-recovery-to:v1:${email}`);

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

/** Whether the Find page offers the form: the `guestTripRecovery` switch is on and email can be sent. */
export const status = publicQuery({
	reason: 'Find my trip: whether the form is offered; reads only the switch and whether email is configured, no data.',
	args: {},
	returns: v.object({ available: v.boolean() }),
	handler: async () => ({ available: tripRecoveryEnabled() && tripMailConfigured() }),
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
		if (!tripRecoveryEnabled() || !tripMailConfigured()) return { state: 'off' as const };
		const email = normalizeEmail(args.email);
		if (!plausibleEmail(email) || !CLIENT_KEY.test(args.client)) return { state: 'invalid' as const };
		const emailHash = await addressHash(email);
		const limits = [
			[`trip-recovery:to:${emailHash}`, ADDRESS_LIMIT],
			[`trip-recovery:client:${await sha256(`trip-recovery-client:v1:${args.client}`)}`, CLIENT_LIMIT],
			['trip-recovery:global', GLOBAL_LIMIT],
		] as const;
		for (const [key, limit] of limits) {
			if (await rateLimitReached(ctx, key, limit)) return { state: 'limited' as const };
		}
		for (const [key, limit] of limits) await enforceRateLimit(ctx, key, limit, HOUR_MS);
		// The same work whatever it finds: one bounded read, one scheduled dispatch (with no stays, or some).
		const stays = await ctx.db.query('bookings')
			.withIndex('by_guestEmailNormalized', (q) => q.eq('guestEmailNormalized', email))
			.order('desc')
			.take(LOOKUP_ROWS);
		await ctx.scheduler.runAfter(0, internal.bookings.tripRecovery.dispatch, {
			bookingIds: stays.map((stay) => stay._id), emailHash, locale: guestLocale(args.locale),
		});
		return { state: 'sent' as const };
	},
});

/**
 * Queues one email per eligible stay, newest first, at most three: the stay still has the typed address,
 * its receipts are still open, and staff did not mark it as one that gets no guest email.
 */
export const dispatch = internalMutation({
	args: { bookingIds: v.array(v.id('bookings')), emailHash: v.string(), locale: messageLanguage },
	returns: v.null(),
	handler: async (ctx, args) => {
		// Switching recovery off stops requests that have not become a dispatch yet.
		if (!tripRecoveryEnabled()) return null;
		const now = Date.now();
		let stays = 0;
		for (const bookingId of args.bookingIds.slice(0, LOOKUP_ROWS)) {
			if (stays >= MAX_STAYS) break;
			const booking = await ctx.db.get(bookingId);
			if (!booking?.guestEmail || booking.guestEmailsOff) continue;
			if (await addressHash(normalizeEmail(booking.guestEmail)) !== args.emailHash) continue;
			if (now >= tripWindows(booking).receiptsUntil) continue;
			stays += 1;
			await queueTripDelivery(ctx, { bookingId, recipient: booking.guestEmail.trim(), locale: args.locale }, now);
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
			const { data, error } = await new Resend(process.env.RESEND_API_KEY).emails.send(prepared.envelope, { idempotencyKey: prepared.idempotencyKey });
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
 * schedules a run for its deletion time; WIRE-1 also runs it from a cron. Chains while batches are full.
 */
export const sweepDeliveries = internalMutation({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		if (await sweepTripDeliveries(ctx)) await ctx.scheduler.runAfter(0, internal.bookings.tripRecovery.sweepDeliveries, {});
		return null;
	},
});
