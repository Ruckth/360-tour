import { v, type Infer } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { internalMutation, publicQuery } from '../auth/model';
import { stayTerms } from '../shared/guestPolicy';
import { stayTermsValidator } from '../shared/guestPolicyValidators';
import { paidReceiptNumber } from '../pos/model';
import { stayMoney } from '../shared/stayMoney';
import { holdsMoney } from '../shared/stayHold';
import { bookedThroughName } from '../shared/bookedThrough';
import { paidOnSite } from '../shared/siteGuest';
import { resortDateTime } from '../shared/time';
import { guestAmountOwed, holdExpired } from './private/guestPay';
import { closeStayLinks, readTripLink, stayCalendar } from './private/tripAccess';

/**
 * My trip (shop plan W2a-1): what one secret link shows. View only: nothing here starts a payment, a
 * change or a sale. Every link that does not work gets the same `unavailable` answer. Money is integer
 * minor units in the stay's currency, as stored. No guest contact details, internal ids or the old
 * per-booking access token leave this endpoint.
 */

/** Payment records and refunds shown, newest first, each list read with one bounded index range. */
const RECORD_ROWS = 20;
/** Grants deleted (purge) or closed (revoke) per run; a full batch schedules the next run. */
const PURGE_BATCH = 200;

const tripMethod = v.union(
	v.literal('card'), v.literal('promptpay'), v.literal('transfer'), v.literal('cash'),
	v.literal('online'), v.literal('desk'), v.literal('other'),
);
type TripMethod = Infer<typeof tripMethod>;

const tripRecord = v.object({
	/** Position in this answer only; never a stored id. */
	key: v.string(),
	kind: v.union(v.literal('payment'), v.literal('refund')),
	/** Business time the money moved. */
	at: v.number(),
	amount: v.number(),
	currency: v.string(),
	method: tripMethod,
	/** Payments: how much of it has been refunded so far. */
	refunded: v.number(),
	/** Payments: a refund started with the payment provider and not yet confirmed. */
	refundPending: v.number(),
	/** The numbered receipt of the settled desk order that took this payment, when there is one. */
	receiptNumber: v.union(v.string(), v.null()),
});
/** `more`: older records exist past this page (the page's pending refunds then cover only these rows). */
const tripRecords = v.object({ records: v.array(tripRecord), more: v.boolean() });

const stayHeader = {
	reference: v.union(v.string(), v.null()),
	propertyName: v.string(),
	checkIn: v.string(),
	checkOut: v.string(),
};

const tripStage = v.union(v.literal('before'), v.literal('during'), v.literal('after'), v.literal('cancelled'));
export type TripStage = Infer<typeof tripStage>;

const tripViewResult = v.union(
	v.object({ state: v.literal('unavailable') }),
	v.object({
		state: v.literal('receipts'),
		...stayHeader,
		/** `receiptLink`: a link for receipts only, at any point of the stay. `ended`: a trip link past its view window. */
		reason: v.union(v.literal('receiptLink'), v.literal('ended')),
		receipts: tripRecords,
		receiptsUntil: v.number(),
	}),
	v.object({
		state: v.literal('trip'),
		...stayHeader,
		/** As of this read. The open page goes on from `startsAt` and `endsAt` (components/trip/trip-stage). */
		stage: tripStage,
		/** The booked check-in and check-out as instants. Absent from an older backend. */
		startsAt: v.optional(v.number()),
		endsAt: v.optional(v.number()),
		nights: v.number(),
		guests: v.number(),
		/** Resort clock (HH:mm), as the stay was booked; today's Settings for older stays. */
		checkInLocal: v.string(),
		checkOutLocal: v.string(),
		/** An unpaid online hold that is still running. */
		awaitingPayment: v.boolean(),
		money: v.object({
			currency: v.string(),
			/** Null while a ranged price is not final, and on a cancelled stay. */
			total: v.union(v.number(), v.null()),
			/** Everything received, before refunds (the payments in the records add up to it). */
			paid: v.number(),
			refunded: v.number(),
			/** Kept after refunds: `paid - refunded`. */
			net: v.number(),
			/** What the stay owes now: the pay page's own amount (shared helper); 0 on a cancelled stay. */
			owed: v.number(),
			refundPending: v.number(),
			/** The site the villa was booked and paid on ("Airbnb"): it costs nothing here. */
			paidOn: v.optional(v.string()),
		}),
		terms: stayTermsValidator,
		receipts: tripRecords,
		/** Stable and opaque, for the calendar file's UID; changes only with the stay. */
		calendarId: v.string(),
		/** Bumped with every staff edit, so a calendar app replaces an older copy. */
		calendarSequence: v.number(),
		viewUntil: v.number(),
		receiptsUntil: v.number(),
	}),
);

const STORED_METHODS: Record<Doc<'bookingPayments'>['method'], TripMethod> = {
	card: 'card', promptpay: 'promptpay', transfer: 'transfer', cash: 'cash',
	stripe: 'online', provider: 'online', order: 'desk', other: 'other', unrecorded: 'other',
};
const REFUND_METHODS: Record<Doc<'bookingRefunds'>['method'], TripMethod> = {
	card: 'card', promptpay: 'promptpay', transfer: 'transfer', cash: 'cash', stripe: 'online', other: 'other', unrecorded: 'other',
};

/**
 * Which words the page uses. Wording only, not attendance (W5b-1 owns that): a recorded check-out ends the
 * stay early and a recorded check-in starts it early; otherwise the booked check-in and check-out times do.
 */
function stayStage(booking: Doc<'bookings'>, startsAt: number, endsAt: number, now: number): TripStage {
	// An unpaid hold past its deadline: expiry maintenance is about to cancel it (the pay page says expired).
	if (booking.status === 'cancelled' || holdExpired(booking, now)) return 'cancelled';
	if (booking.stayStatus === 'checked_out' || booking.status === 'completed' || now >= endsAt) return 'after';
	if (booking.stayStatus === 'checked_in' || now >= startsAt) return 'during';
	return 'before';
}

async function stayRecords(ctx: QueryCtx, bookingId: Id<'bookings'>) {
	const [payments, refunds] = await Promise.all([
		ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', (q) => q.eq('bookingId', bookingId)).order('desc').take(RECORD_ROWS + 1),
		ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', (q) => q.eq('bookingId', bookingId)).order('desc').take(RECORD_ROWS + 1),
	]);
	const records: Infer<typeof tripRecord>[] = [];
	for (const [index, payment] of payments.slice(0, RECORD_ROWS).entries()) {
		// A cancelled entry was a staff mistake, never money received.
		if (payment.status !== 'recorded') continue;
		records.push({
			key: `payment-${index}`, kind: 'payment', at: payment.effectiveAt, amount: payment.amount, currency: payment.currency,
			method: STORED_METHODS[payment.method], refunded: payment.refunded,
			refundPending: payment.rangeRefund?.status === 'pending' ? payment.rangeRefund.amount : 0,
			// Only a paid order's number (read through the POS model): a voided one no longer stands as a receipt.
			receiptNumber: payment.orderId ? await paidReceiptNumber(ctx, payment.orderId) : null,
		});
	}
	for (const [index, refund] of refunds.slice(0, RECORD_ROWS).entries()) {
		records.push({
			key: `refund-${index}`, kind: 'refund', at: refund.effectiveAt, amount: refund.amount, currency: refund.currency,
			method: REFUND_METHODS[refund.method], refunded: 0, refundPending: 0, receiptNumber: null,
		});
	}
	records.sort((a, b) => b.at - a.at);
	return { records, more: payments.length > RECORD_ROWS || refunds.length > RECORD_ROWS };
}

/** The guest's secret My trip link: their stay, its money and receipts, or receipts only once the view has closed. */
export const view = publicQuery({
	reason: 'Secret My trip link: a hashed, expiring, replaceable grant opens one stay; every link that does not work gets one answer.',
	args: { token: v.string() },
	returns: tripViewResult,
	handler: async (ctx, { token }): Promise<Infer<typeof tripViewResult>> => {
		// eslint-disable-next-line convex-queries/no-clock -- link expiry and what is owed; the open page moves its stage on by `startsAt` and `endsAt`
		const now = Date.now();
		const link = await readTripLink(ctx, token, now);
		if (!link) return { state: 'unavailable' };
		const { booking } = link;
		// Read only after the link is accepted, so a wrong link learns nothing about any stay.
		const [property, receipts] = await Promise.all([ctx.db.get(booking.propertyId), stayRecords(ctx, booking._id)]);
		const header = {
			reference: booking.confirmationCode ?? null,
			propertyName: property?.name ?? '',
			checkIn: booking.checkIn,
			checkOut: booking.checkOut,
		};
		if (link.access === 'receipts') {
			return { state: 'receipts', ...header, reason: link.viewClosed ? 'ended' : 'receiptLink', receipts, receiptsUntil: link.receiptsUntil };
		}

		const calendar = await stayCalendar(ctx, booking);
		const startsAt = resortDateTime(booking.checkIn, calendar.checkInLocal);
		const endsAt = resortDateTime(booking.checkOut, calendar.checkOutLocal);
		const stage = stayStage(booking, startsAt, endsAt, now);
		const money = stayMoney(booking);
		const cancelled = stage === 'cancelled';
		const owed = await guestAmountOwed(ctx, booking, property, now);
		return {
			state: 'trip', ...header, stage, startsAt, endsAt, nights: booking.nights, guests: booking.guests,
			checkInLocal: calendar.checkInLocal, checkOutLocal: calendar.checkOutLocal,
			// With a deposit in, nothing waits for a payment page any more: the rest is paid at reception.
			awaitingPayment: booking.status === 'pending' && !cancelled && owed > 0 && !holdsMoney(booking),
			money: {
				currency: booking.currency,
				total: cancelled || (booking.rangeOffer && !booking.rangeFinal) ? null : booking.total,
				paid: money.gross, refunded: money.refunded, net: money.net, owed,
				refundPending: receipts.records.reduce((sum, record) => sum + record.refundPending, 0),
				...(paidOnSite(booking) ? { paidOn: bookedThroughName(paidOnSite(booking)!) } : {}),
			},
			terms: stayTerms(booking),
			receipts,
			calendarId: calendar.calendarId,
			calendarSequence: calendar.calendarSequence,
			viewUntil: link.viewUntil,
			receiptsUntil: link.receiptsUntil,
		};
	},
});

/** Deletes grants whose last day has passed (they already answer like any wrong link). crons.ts runs it daily. */
export const purgeExpiredTripLinks = internalMutation({
	args: {},
	returns: v.object({ deleted: v.number() }),
	handler: async (ctx): Promise<{ deleted: number }> => {
		const expired = await ctx.db.query('tripLinkGrants').withIndex('by_expiresAt', (q) => q.lte('expiresAt', Date.now())).take(PURGE_BATCH);
		for (const grant of expired) await ctx.db.delete(grant._id);
		if (expired.length === PURGE_BATCH) await ctx.scheduler.runAfter(0, internal.bookings.trip.purgeExpiredTripLinks, {});
		return { deleted: expired.length };
	},
});

/**
 * Operator lever for an incident (run from the Convex dashboard): closes live My trip links at once, one
 * stay's or every one. Closed links get the same answer as any wrong link; nothing reopens them, and new
 * links still need the switch. All links: 200 a run, chained over one fixed range of the expiry index.
 */
export const revokeTripLinks = internalMutation({
	args: {
		bookingId: v.optional(v.id('bookings')),
		since: v.optional(v.number()),
		cursor: v.optional(v.union(v.string(), v.null())),
	},
	returns: v.object({ revoked: v.number() }),
	handler: async (ctx, args): Promise<{ revoked: number }> => {
		const now = Date.now();
		if (args.bookingId) {
			let revoked = 0;
			for (const scope of ['trip_view', 'receipt_view'] as const) revoked += await closeStayLinks(ctx, args.bookingId, scope, now);
			return { revoked };
		}
		const since = args.since ?? now;
		const page = await ctx.db.query('tripLinkGrants').withIndex('by_expiresAt', (q) => q.gt('expiresAt', since))
			.paginate({ cursor: args.cursor ?? null, numItems: PURGE_BATCH });
		let revoked = 0;
		for (const grant of page.page) {
			if (grant.revokedAt !== undefined) continue;
			await ctx.db.patch(grant._id, { revokedAt: now, revokedReason: 'revoked' });
			revoked += 1;
		}
		if (!page.isDone) await ctx.scheduler.runAfter(0, internal.bookings.trip.revokeTripLinks, { since, cursor: page.continueCursor });
		return { revoked };
	},
});
