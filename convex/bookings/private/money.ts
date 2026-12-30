import type { Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import type { BookingPatch, HistoryEntry } from '../../shared/bookingMoney';
import { ConvexError } from 'convex/values';
import { bookingRevision, TRANSFER_CHECK_OPEN } from '../../shared/bookingMoney';
import { checkoutBalance, type Booking } from '../../shared/stayMoney';
import { syncAffiliateCredit, syncCouponRedemption } from '../../marketing/model';
import { applyGuestEligibility } from './guestLinks';
import { markOverlapsOf } from './siteStays';
import { dropSourceRow, markBookingPayersStale, markCustomerValueStale, schedulePointsSource } from '../../pos/model';
import { appendRecordHistory } from '../../audit/model';
import { closeStayLinks } from './tripAccess';
import { notifyStay } from '../../notifications/model';

/** Fields kept in the booking history. Secrets (access token, checkout URLs) never are. */
const HISTORY_FIELDS = [
	'propertyId', 'checkIn', 'checkOut', 'guests', 'nights', 'guestName', 'guestPhone', 'guestEmail',
	'subtotal', 'discountAmount', 'total', 'currency', 'priceOverride', 'status', 'paymentStatus', 'paymentMethod',
	'amountPaid', 'amountRefunded', 'paidAt', 'refundedAt', 'adminNotes', 'cancelledAt', 'cancelledBy', 'cancelReason',
	'confirmationCode', 'guestEmailsOff', 'promotion', 'cancellationException', 'termsAcceptance', 'rangeOffer', 'rangeReview', 'rangeFinal', 'rangeCancelRefundTarget',
	'guestLocale', 'whatsappUpdates'
] as const satisfies ReadonlyArray<keyof Booking>;

type HistoryField = (typeof HISTORY_FIELDS)[number];

/** The booking as it stands, for a `created` or `deleted` history row. */
export function bookingSnapshot(booking: Booking) {
	return {
		...Object.fromEntries(HISTORY_FIELDS.map((field) => [field, booking[field] ?? null])),
		source: booking.source ?? 'web',
		...(booking.heardFrom ? { heardFrom: booking.heardFrom } : {}),
		createdAt: booking.createdAt,
		createdBy: booking.createdBy ?? null,
		hasStripePayment: Boolean(booking.stripePaymentIntentId),
		revision: bookingRevision(booking)
	};
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * W1a: while a guest bank transfer check is open it holds the stay. Nothing may change the stay's
 * status, villa, dates or currency, or what the guest owes, until the check is confirmed or closed
 * (both clear the lock first), so a writer added later cannot cancel or reprice a stay the guest
 * says they paid. Money changes that leave the amount owed alone still land.
 */
const TRANSFER_HELD_FIELDS = ['propertyId', 'checkIn', 'checkOut', 'nights', 'currency', 'status'] as const satisfies ReadonlyArray<keyof Booking>;

function breaksTransferHold(booking: Booking, patch: BookingPatch, providerRefund: boolean) {
	if (!booking.activeTransferCheckId) return false;
	if (TRANSFER_HELD_FIELDS.some(field => field in patch && !same(patch[field], booking[field]))) return true;
	// A refund Stripe already made is evidence, not a choice, so it always lands. It waives that
	// charge and normally leaves the amount owed alone; if not, the Transfers page shows the new amount.
	return !providerRefund && checkoutBalance({ ...booking, ...patch }) !== checkoutBalance(booking);
}

/** Booking fields customer value reads (pos/private/customerValue.ts): a change to one queues the guest's recompute. */
const VALUE_FIELDS = ['status', 'stayStatus', 'checkIn', 'checkOut', 'currency', 'paymentStatus', 'total', 'amountPaid', 'amountRefunded'] as const;

export async function appendBookingHistory(ctx: MutationCtx, bookingId: Id<'bookings'>, entry: HistoryEntry & { before?: unknown; after?: unknown }) {
	await appendRecordHistory(ctx, {
		entityType: 'booking', entityId: bookingId, actor: entry.actor, kind: entry.kind,
		...(entry.effectiveAt !== undefined ? { effectiveAt: entry.effectiveAt } : {}),
		...(entry.reason ? { reason: entry.reason } : {}),
		...(entry.before !== undefined ? { before: entry.before } : {}),
		...(entry.after !== undefined ? { after: entry.after } : {})
	});
}

/**
 * Patches the booking, bumps its revision and appends one history row with the old and new value of
 * every changed history field (plus `details`), all in the caller's transaction. Returns the new row.
 */
export async function writeBooking(ctx: MutationCtx, booking: Booking, patch: BookingPatch, entry: HistoryEntry, options: { deferCouponSync?: boolean; paymentUnlinked?: boolean; guestAccountCancellation?: boolean; providerRefund?: boolean } = {}): Promise<Booking> {
	if (breaksTransferHold(booking, patch, options.providerRefund === true)) throw new ConvexError(TRANSFER_CHECK_OPEN);
	await ctx.db.patch(booking._id, { ...patch, revision: bookingRevision(booking) + 1 });
	const changed = HISTORY_FIELDS.filter((field: HistoryField) => field in patch && !same(patch[field], booking[field]));
	await appendBookingHistory(ctx, booking._id, {
		...entry,
		before: Object.fromEntries(changed.map((field) => [field, booking[field] ?? null])),
		after: { ...Object.fromEntries(changed.map((field) => [field, patch[field] ?? null])), ...(entry.details ?? {}) }
	});
	const updated = (await ctx.db.get(booking._id))!;
	// A verified late capture reopens and records its payment in this same transaction.
	// Sync against that final paid state, rather than acquiring an unpaid hold in between.
	if (updated.promotion && !options.deferCouponSync) await syncCouponRedemption(ctx, updated);
	await syncAffiliateCredit(ctx, {bookingId: updated._id}, entry.actor, options.paymentUnlinked ? 'payment_unlinked' : undefined);
	// Only what the guest's value reads (status, attendance, dates, stay money) queues a recompute; notes and evidence don't.
	const valueChanged = VALUE_FIELDS.some(field => field in patch && !same(patch[field], booking[field]));
	if (valueChanged) await markCustomerValueStale(ctx, [updated.customerId]);
	// A payment or a refund on a stay the guest has word of: their receipt, when the owner sends one.
	const moneyMoved = (updated.amountPaid ?? 0) !== (booking.amountPaid ?? 0) || (updated.amountRefunded ?? 0) !== (booking.amountRefunded ?? 0);
	if (moneyMoved && booking.status !== 'pending' && !(booking.paymentStatus === 'paid' && !booking.amountPaid)) await notifyStay(ctx, updated._id, 'receipt');
	const attendeeChanged = updated.guestName !== booking.guestName || updated.guestEmailNormalized !== booking.guestEmailNormalized || updated.guestEmail !== booking.guestEmail;
	if (updated.customerId && (valueChanged || attendeeChanged)) await schedulePointsSource(ctx, `stay:${updated._id}`);
	// A status change (cancel, reopen) also changes how the stay counts for the payers of its receipts.
	if ('status' in patch && patch.status !== booking.status) await markBookingPayersStale(ctx, booking._id);
	// However it was cancelled, a stay that will not happen leaves the unpaid bill it is on.
	if (updated.status === 'cancelled' && booking.status !== 'cancelled') {
		await dropSourceRow(ctx, { bookingId: booking._id }, entry.actor, updated.noShow ? 'the guest did not arrive' : entry.kind === 'pending_expired' ? 'the hold ran out' : 'cancelled');
		// Every My trip link sent so far ends with it; the cancellation message brings its own.
		for (const scope of ['trip_view', 'receipt_view'] as const) await closeStayLinks(ctx, booking._id, scope, Date.now());
	}
	// A status change that changes whether the stay can carry an automatic customer link (cancel,
	// hold expiry, reopen) updates it; confirm and payment recovery don't touch it (guestLinks.ts).
	if ('status' in patch && patch.status !== booking.status) {
		if (updated.status === 'confirmed') await markOverlapsOf(ctx, updated);
		// A verified guest cancelling their own stay keeps its existing link for their booking history.
		if (!(options.guestAccountCancellation && updated.status === 'cancelled' && updated.customerId)) {
			await applyGuestEligibility(ctx, booking, updated, entry.actor);
		}
		return (await ctx.db.get(booking._id))!;
	}
	return updated;
}
