import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { messageLanguage } from '../shared/guestProfileOptions';
import { messageId } from '../shared/notifications/types';

/**
 * The guest email outbox (shop plan W5a-1, contract D). One row per
 * email event: a stay's confirmation (to the guest and to the owner), a cancellation, an update, the
 * pre-arrival and after-stay emails, and every message the notifications engine sends by email
 * (`notification`, built by the engine). `queued` → `sending` → `sent`, with `retry` between automatic
 * attempts, or `failed`. Every automatic attempt reuses the row's provider key and stored message, so the
 * provider replays an accepted send instead of sending twice; a staff resend is a new, audited attempt to
 * the same stored address. Owned by bookings and spread into its tables; assembled only by convex/schema.ts.
 */
export const guestEmailKind = v.union(
	v.literal('stay_confirmed'), v.literal('owner_confirmed'), v.literal('booking_update'),
	v.literal('stay_cancelled'), v.literal('pre_arrival'), v.literal('post_stay'), v.literal('notification'),
);

export const guestEmailState = v.union(
	v.literal('queued'), v.literal('sending'), v.literal('retry'), v.literal('sent'), v.literal('failed'),
);

export const lifecycleEmailTables = {
	guestEmailDeliveries: defineTable({
		/** One per event, e.g. `pre_arrival:<bookingId>:<queued at>`: a second queue of the same event adds nothing. */
		key: v.string(),
		kind: guestEmailKind,
		/** The booking the email is about (a string, so later sources such as orders fit the same index). */
		sourceId: v.string(),
		/** Fixed when queued: the stay's stored guest address, or the owner notification address. Never changed. */
		recipient: v.string(),
		/** The stay's saved language, English when it has none; the owner's notice is English. */
		locale: messageLanguage,
		state: guestEmailState,
		/** Sends started for the current provider key. */
		attempts: v.number(),
		/** When the next step is due: the send (`queued`, `retry`) or the end of its lease (`sending`). Ended rows keep their last time. */
		nextAt: v.number(),
		createdAt: v.number(),
		/** Provider idempotency key: the same for every automatic retry, new for each staff resend. */
		sendKey: v.string(),
		firstSendAt: v.optional(v.number()),
		/** The provider's receipt: when and under which id it accepted the email. */
		sentAt: v.optional(v.number()),
		providerId: v.optional(v.string()),
		/** The My trip link this email carries, issued on the first attempt; it replaces the stay's older link once sent. */
		grantId: v.optional(v.id('tripLinkGrants')),
		/** The prepared message while in flight, so retries send it unchanged. It can hold a secret link, so it is cleared when the row ends. */
		envelope: v.optional(v.object({ from: v.string(), to: v.string(), subject: v.string(), html: v.string(), text: v.string(), replyTo: v.optional(v.string()) })),
		/** `notification`: the engine's message, its job and which of the job's tries this email is. */
		message: v.optional(messageId),
		jobId: v.optional(v.id('notificationJobs')),
		tryIndex: v.optional(v.number()),
		/** Set once an attempt may have gone out (no answer, worker stopped): staff check the provider before a new copy. Cleared on staff resend. */
		uncertain: v.optional(v.boolean()),
		/** Why the last attempt did not go out: a fixed code (deliveryJobs.ts), never provider text. */
		issue: v.optional(v.string()),
		/** Who queued it and every staff resend, newest last (bounded). */
		audit: v.array(v.object({
			at: v.number(), by: v.string(), action: v.union(v.literal('queued'), v.literal('resend')), providerChecked: v.optional(v.boolean()),
		})),
	})
		.index('by_key', ['key'])
		.index('by_sourceId_and_kind', ['sourceId', 'kind'])
		.index('by_state_and_nextAt', ['state', 'nextAt'])
		.index('by_providerId', ['providerId']),
};
