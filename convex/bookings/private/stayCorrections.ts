import { checkoutExpiresAt } from '../../shared/siteSettings';
import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { attemptKey, bookingRevision, cleanReason, effectiveTime, resolveNotify, TRANSFER_CHECK_OPEN } from '../../shared/bookingMoney';
import { activeSourceLink, orderLineLinks, receiptWaysBack } from '../../pos/model';
import { keepStayRefund, markOrderValueStale } from '../../pos/model';
import { lineNet, orderTitle, roundMoney } from '../../shared/orderMath';
import { stayMoney } from '../../shared/stayMoney';
import { didNotArrive } from '../../shared/stayCancel';
import { lateArrivalDay } from '../../shared/time';
import { isSettledOrder } from '../../shared/tenderProjection';
import { assertMoney } from '../../shared/money';
import { releaseBookingDates } from './availabilityWrites';
import { writeBooking } from './money';
import { queueCancellationEmail } from './stays';
import { refuse } from '../../shared/refuse';

/**
 * Refunds, cancellations and mistaken-entry corrections on a stay (see shared/bookingMoney.ts for the
 * shared rules). Recording a refund moves no money: staff return it themselves (in Stripe for
 * online payments) and record what they did. A refund never reopens a balance on a live stay.
 */

type ReadCtx = QueryCtx | MutationCtx;

type Booking = Doc<'bookings'>;

export type RefundInput = {
	amount: number;
	currency: string;
	method: Doc<'bookingRefunds'>['method'];
	reason: string;
	idempotencyKey: string;
	effectiveAt?: number;
	paymentId?: Id<'bookingPayments'>;
	orderId?: Id<'orders'>;
	/** Internal operation context for atomic cancellation-and-refund retries. */
	replayContext?: string;
};

/** At most this many rows of one booking's payments or refunds are read; far above any real stay. */
export const MAX_STAY_ROWS = 100;

const MAX_ORDER_LINES = 100;

export const NOTHING_TO_REFUND = 'Nothing is left to refund on this booking.';

/** A retried refund (same key) returns the first result; a key reused for something else is refused. */
function refundFingerprint(bookingId: Id<'bookings'>, input: RefundInput, actor: string) {
	return JSON.stringify([bookingId, input.amount, input.currency, input.method, input.reason.trim(), input.effectiveAt ?? null, input.paymentId ?? null, input.orderId ?? null, actor, input.replayContext ?? null]);
}

export async function refundReplay(ctx: ReadCtx, bookingId: Id<'bookings'>, input: RefundInput, actor: string) {
	const key = attemptKey(input.idempotencyKey);
	const existing = await ctx.db.query('bookingRefunds').withIndex('by_idempotencyKey', (q) => q.eq('idempotencyKey', key)).first();
	if (!existing) return null;
	const matches = existing.requestFingerprint === refundFingerprint(bookingId, input, actor);
	if (!matches) {
		refuse('refused', 'This refund attempt was already used for a different refund. Start the refund again.');
	}
	return existing;
}

/** The stay row an order charged, and what that order collected for it (its price less the deposit already paid). */
export async function orderStayCharge(ctx: ReadCtx, orderId: Id<'orders'>, bookingId: Id<'bookings'>) {
	const rows = await ctx.db.query('orderLines').withIndex('by_orderId_and_kind', (q) => q.eq('orderId', orderId).eq('kind', 'booking')).take(MAX_ORDER_LINES);
	const line = rows.find((row) => row.bookingId === bookingId);
	if (line) return { line, charged: roundMoney(lineNet(line) - (line.deposit ?? 0)) };
	// A room row paid on the order and applied to the stay later (pos.linkPaidLine).
	const link = (await orderLineLinks(ctx, orderId, 'active')).find((row) => row.bookingId === bookingId);
	const linked = link ? await ctx.db.get(link.lineId) : null;
	return link && linked ? { line: linked, charged: link.amount } : null;
}

async function refundsForOrder(ctx: ReadCtx, orderId: Id<'orders'>, bookingId: Id<'bookings'>) {
	const rows = await ctx.db.query('bookingRefunds').withIndex('by_orderId', (q) => q.eq('orderId', orderId)).take(MAX_STAY_ROWS);
	return roundMoney(rows.filter((row) => row.bookingId === bookingId).reduce((sum, row) => sum + row.amount, 0));
}

/** The itemised payment an order settled for this stay, if the order was paid after payments were itemised. */
export async function orderStayPayment(ctx: ReadCtx, orderId: Id<'orders'>, bookingId: Id<'bookings'>) {
	// Use the link's exact payment, even after older link/unlink cycles fill the history page.
	const link = await activeSourceLink(ctx, { bookingId });
	if (link?.orderId === orderId && link.bookingPaymentId) return ctx.db.get(link.bookingPaymentId);
	const rows = await ctx.db.query('bookingPayments').withIndex('by_orderId', (q) => q.eq('orderId', orderId)).take(MAX_STAY_ROWS);
	// A row linked, unlinked and linked again leaves a cancelled payment beside the live one.
	return rows.find((row) => row.bookingId === bookingId && row.status === 'recorded') ?? rows.find((row) => row.bookingId === bookingId) ?? null;
}

/** Why a Stripe refund cannot be typed in by hand on a stay paid by Thai QR (cancelling without a refund still works). */
export const THAI_QR_STRIPE_REFUND = 'Thai QR refunds are made in Stripe and are recorded here automatically when Stripe confirms them. On a stay with a Thai QR payment, record only money returned another way, or cancel without a refund.';

/**
 * Records a refund of money kept on the stay. Validates the amount (whole satang, at most what is
 * refundable now), currency and any payment or order it refers to, then adds it to the booking's
 * refunded total. A cancelled stay refunded in full becomes `refunded`. The caller has checked the
 * revision and replay.
 */
export async function recordStayRefund(ctx: MutationCtx, booking: Booking, input: RefundInput, actor: string, tell?: boolean) {
	const key = attemptKey(input.idempotencyKey);
	const requestFingerprint = refundFingerprint(booking._id, input, actor);
	if (input.method === 'stripe' && await ctx.db.query('stripeRefundCharges').withIndex('by_bookingId', q => q.eq('bookingId', booking._id)).first()) {
		refuse('refused', 'Refund this in Stripe. It appears here by itself.');
	}
	if (input.method === 'stripe') {
		// W1a-2: every Thai QR refund reaches the stay from Stripe's refund events. A hand entry would be
		// counted again, and one Stripe never sends would hold back every later refund on the stay.
		const payments = await ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(201);
		if (payments.length > 200) refuse('refused', 'Review the complete payment history before recording this refund.');
		if (payments.some(p => p.tender === 'promptpay')) throw new ConvexError(THAI_QR_STRIPE_REFUND);
	}
	if (input.currency !== booking.currency) refuse('refused', `This booking is in ${booking.currency}; refund it in ${booking.currency}.`);
	assertMoney(input.amount, 'Refund');
	const reason = cleanReason(input.reason, 'Refund reason')!;
	const money = stayMoney(booking);
	if (money.refundable <= 0) {
		refuse('refused', money.refundContext === 'credit' && money.net > 0
			? 'The guest has paid no more than the stay costs. To refund money on a live stay, correct its price or cancel it first.'
			: NOTHING_TO_REFUND);
	}
	if (input.amount > money.net) refuse('refused', `At most ${money.net / 100} actual money remains to refund.`);
	if (input.amount > money.refundable) {
		refuse('refused', money.refundContext === 'credit'
			? `Only the credit of ${money.refundable / 100} can be refunded while the stay is live. Correct the price or cancel the booking to refund more.`
			: `At most ${money.refundable / 100} is left to refund.`);
	}

	let paymentId: Id<'bookingPayments'> | undefined;
	let orderId: Id<'orders'> | undefined;
 if (!input.paymentId && !input.orderId) {
  const financials = await stayFinancials(ctx, booking);
  if (!financials.complete) refuse('refused', 'Review the complete payment history before recording this refund.');
  const refundable = financials.payments.filter(p => p.refundable > 0);
  if (refundable.length !== 1) refuse('refused', 'Select the payment this refund returns.');
  input = { ...input, paymentId: refundable[0]._id };
 }
	if (input.paymentId) {
		const payment = await ctx.db.get(input.paymentId);
		if (!payment || payment.bookingId !== booking._id) refuse('refused', 'That payment belongs to another booking.');
		if (payment.status !== 'recorded') refuse('refused', 'That payment entry was cancelled as recorded in error, so it has nothing to refund.');
		if (booking.rangeOffer && payment.origin === 'online') refuse('refused', 'Refund this ranged payment through Stripe; the provider will reconcile the return.');
		const left = roundMoney(payment.amount - payment.refunded);
		if (input.amount > left) refuse('refused', `At most ${left} of that payment is left to refund.`);
		await ctx.db.patch(payment._id, { refunded: roundMoney(payment.refunded + input.amount) });
		paymentId = payment._id;
		orderId = payment.orderId;
		if (input.orderId && input.orderId !== orderId) refuse('refused', 'The selected payment belongs to a different receipt.');
	} else if (input.orderId) {
		const order = await ctx.db.get(input.orderId);
		if (!order || !isSettledOrder(order)) refuse('refused', 'Refer only to a paid order that charged this stay.');
		if (order.voidUnreceived) refuse('refused', 'That order was voided as recorded in error; no money was taken on it.');
		const charge = await orderStayCharge(ctx, order._id, booking._id);
		if (!charge) refuse('refused', 'That order did not charge this stay.');
		const itemised = await orderStayPayment(ctx, order._id, booking._id);
		if (!itemised) refuse('refused', 'Receipt has no recorded stay payment.');
		{
			if (itemised.status !== 'recorded' || input.amount > roundMoney(itemised.amount - itemised.refunded)) refuse('refused', 'This payment has insufficient refundable money.');
			await ctx.db.patch(itemised._id, { refunded: roundMoney(itemised.refunded + input.amount) });
			paymentId = itemised._id;
		}
		// Paid before payments were itemised: the order's own row says what it collected for the stay.
		const left = roundMoney(charge.charged - (await refundsForOrder(ctx, order._id, booking._id)));
		if (input.amount > left) refuse('refused', `At most ${Math.max(left, 0)} of what ${orderTitle(order.orderNumber)} took for this stay is left to refund.`);
		orderId = order._id;
	}

	const now = Date.now();
	const effectiveAt = effectiveTime(input.effectiveAt, now);
	const netAfter = roundMoney(money.net - input.amount);
	const refundId = await ctx.db.insert('bookingRefunds', {
		bookingId: booking._id, amount: input.amount, currency: booking.currency, method: input.method, reason,
		context: money.refundContext, ...(paymentId ? { paymentId } : {}), ...(orderId ? { orderId } : {}),
		effectiveAt, recordedAt: now, recordedBy: actor, idempotencyKey: key, requestFingerprint, netBefore: money.net, netAfter
	});
	const fullyRefunded = netAfter === 0 && booking.status === 'cancelled';
	const updated = await writeBooking(ctx, booking, {
		amountRefunded: roundMoney(money.refunded + input.amount),
		...(fullyRefunded ? { paymentStatus: 'refunded' as const, refundedAt: effectiveAt } : {})
	}, {
		actor, kind: 'refund_recorded', reason, effectiveAt,
		details: { refundId, amount: input.amount, method: input.method, context: money.refundContext, ...(paymentId ? { paymentId } : {}), ...(orderId ? { orderId } : {}) }
	}, { tell });
	// A refund of stay money taken on a receipt comes off that receipt's payer (writeBooking queued the guest).
	if (orderId) await markOrderValueStale(ctx, await ctx.db.get(orderId));
	await keepStayRefund(ctx, refundId);
	return { booking: updated, refundId };
}

/** Payments one save can give back. */
export const MAX_REFUND_ROWS = 10;

/** One refund for each payment that goes back, all or none. */
export async function recordStayRefunds(ctx: MutationCtx, booking: Booking, refunds: readonly RefundInput[], actor: string, tell?: boolean) {
	if (refunds.length > MAX_REFUND_ROWS) refuse('refused', `Give back at most ${MAX_REFUND_ROWS} payments at a time.`);
	let updated = booking;
	for (const refund of refunds) updated = (await recordStayRefund(ctx, updated, refund, actor, tell)).booking;
	return updated;
}

export type CancelInput = {
	actor: string;
	reason?: string;
	effectiveAt?: number;
	notifyGuest?: boolean;
	/** One for each payment that goes back. */
	refunds?: RefundInput[];
	/** The guest never came. */
	noShow?: boolean;
	/** A cleaned reason when an owner or manager cancels outside the cancellation policy. */
	policyException?: string;
	fullRangeRefund?: number;
	/** How long the guest's message stays unsent, while the cancellation can still be taken back. */
	wait?: number;
};

/**
 * Cancels the stay and releases its nights. Money already paid is kept unless a refund is given
 * (any part of it, in the same transaction). The guest is emailed only when notify resolves true.
 */
export async function cancelStayRecord(ctx: MutationCtx, booking: Booking, input: CancelInput) {
	if (booking.status === 'cancelled') {
		if (input.refunds?.length) refuse('refused', 'This booking is already cancelled. Record the refund on its own.');
		return booking;
	}
	if (booking.stayStatus) refuse('refused', booking.stayStatus === 'checked_in' ? 'The guest is checked in. Use Leaving early to end the stay sooner.' : 'The guest stayed and checked out, so this stay can’t be cancelled. Change its price to give money back.');
	if (input.noShow && !didNotArrive(booking, lateArrivalDay())) refuse('refused', 'A stay can be marked as a no-show from the day after its check-in day, from 06:00.');
	if (checkoutExpiresAt(booking) > Date.now()) {
		refuse('refused', 'The Stripe checkout is active. Wait for it to expire before cancelling.');
	}
	if (booking.activeTransferCheckId) throw new ConvexError(TRANSFER_CHECK_OPEN);
	const reason = cleanReason(input.reason, 'Reason', false);
	const effectiveAt = effectiveTime(input.effectiveAt);
	const money = stayMoney(booking);
	const notify = resolveNotify(input.notifyGuest, booking);
	const updated = await writeBooking(ctx, booking, {
		status: 'cancelled', cancelledAt: effectiveAt, cancelledBy: input.actor, cancelReason: reason, ...(input.noShow ? { noShow: true } : {}),
		rangeCancelRefundTarget: input.fullRangeRefund,
		...(input.policyException ? { cancellationException: { reason: input.policyException, by: input.actor, at: Date.now() } } : {})
	}, { actor: input.actor, kind: 'cancelled', reason, effectiveAt, details: { keptPaid: money.net, notifiedGuest: notify, ...(input.noShow ? { noShow: true } : {}) } });
	if (notify) await queueCancellationEmail(ctx, booking, input.wait);
	await releaseBookingDates(ctx, booking);
	return await recordStayRefunds(ctx, updated, input.refunds ?? [], input.actor, notify);
}

/** Why a recorded payment can't be cancelled as a mistake, or null. */
export function paymentCancelBlocker(booking: Booking, payment: Doc<'bookingPayments'>): string | null {
	if (payment.status !== 'recorded') return 'Already cancelled.';
	if (payment.origin === 'online') return 'Online payments are the provider’s record and are never undone here. Record a refund if money was returned.';
	if (payment.origin === 'pos') return 'This was paid on an order. If no money was received, void that order as recorded in error from its receipt.';
	if (payment.refunded > 0) return 'Part of this payment was refunded, so it was real money.';
	const money = stayMoney(booking);
	if (roundMoney(money.gross - payment.amount) < money.refunded) return 'Refunds on this stay would exceed what is left paid.';
	return null;
}

export function paymentAmendBlocker(payment: Doc<'bookingPayments'>): string | null {
	if (payment.status !== 'recorded') return 'This entry was cancelled.';
	if (payment.origin === 'online') return 'Online payments are the provider’s record and can’t be changed here.';
	if (payment.origin === 'pos') return 'This was paid on an order. Correct the tender or date on the order’s receipt.';
	return null;
}

export async function stayFinancials(ctx: ReadCtx, booking: Booking) {
	const money = stayMoney(booking);
	const [payments, refunds, chargedLines] = await Promise.all([
		ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', (q) => q.eq('bookingId', booking._id)).order('desc').take(MAX_STAY_ROWS),
		ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', (q) => q.eq('bookingId', booking._id)).order('desc').take(MAX_STAY_ROWS),
		ctx.db.query('orderLines').withIndex('by_bookingId', (q) => q.eq('bookingId', booking._id)).order('desc').take(MAX_STAY_ROWS)
	]);
	const orders = new Map<Id<'orders'>, Doc<'orders'> | null>();
	const orderOf = async (id: Id<'orders'>) => {
		if (!orders.has(id)) orders.set(id, await ctx.db.get(id));
		return orders.get(id) ?? null;
	};
	const orderRef = async (id: Id<'orders'> | undefined) => {
		if (!id) return null;
		const order = await orderOf(id);
		return order ? { _id: order._id, title: orderTitle(order.orderNumber), receiptNumber: order.receiptNumber, state: order.status, corrected: (order.correctionRevision ?? 0) > 0 } : null;
	};
	const waysBack = async (payment: Doc<'bookingPayments'>) => {
		const order = payment.orderId && payment.status === 'recorded' && payment.amount > payment.refunded ? await orderOf(payment.orderId) : null;
		return order ? await receiptWaysBack(ctx, order, roundMoney(payment.amount - payment.refunded)) : [];
	};
	const paymentRows = [];
	for (const payment of payments) {
		paymentRows.push({
			_id: payment._id, origin: payment.origin, amount: payment.amount, currency: payment.currency, method: payment.method,
			/** W1a-2: `promptpay` for Thai QR on Stripe, whose refunds only Stripe's refund events record. */
			tender: payment.tender,
			effectiveAt: payment.effectiveAt, recordedAt: payment.recordedAt, recordedBy: payment.recordedBy, note: payment.note,
			rangeRefund: payment.rangeRefund, priceStage: payment.priceStage,
			refunded: payment.refunded, refundable: payment.status === 'recorded' ? roundMoney(payment.amount - payment.refunded) : 0,
			status: payment.status, cancelReason: payment.cancelReason, cancelledAt: payment.cancelledAt, cancelledBy: payment.cancelledBy,
			amendedAt: payment.amendedAt, amendedBy: payment.amendedBy,
			order: await orderRef(payment.orderId),
			/** Paid on a bill: what is left of it, by the way it was paid there. */
			ways: await waysBack(payment),
			amendBlocker: paymentAmendBlocker(payment),
			cancelBlocker: paymentCancelBlocker(booking, payment)
		});
	}
	const refundRows = [];
	for (const refund of refunds) {
		refundRows.push({
			_id: refund._id, amount: refund.amount, currency: refund.currency, method: refund.method, reason: refund.reason, context: refund.context,
			effectiveAt: refund.effectiveAt, recordedAt: refund.recordedAt, recordedBy: refund.recordedBy,
			paymentId: refund.paymentId, order: await orderRef(refund.orderId),
			providerChargeId: refund.providerChargeId, providerRefundId: refund.providerRefundId, providerEventId: refund.providerEventId
		});
	}
	return {
		revision: bookingRevision(booking),
		money,
		payments: paymentRows,
		refunds: refundRows,
		/** Paid before payments were itemised (or by a path that recorded no row); shown, never invented as entries. */
		hasStripePayment: Boolean(booking.stripePaymentIntentId),
		complete: payments.length < MAX_STAY_ROWS && refunds.length < MAX_STAY_ROWS && chargedLines.length < MAX_STAY_ROWS
	};
}

/**
 * Shared by the parent-owned booking/POS mistaken-payment callers. A reversal moves no money;
 * if it leaves only fully refunded real payments, retain the actual latest refund business date.
 * Status/occupancy is deliberately absent: reversing a tender does not cancel a confirmed stay.
 */
export async function stayPaymentReversalPatch(ctx: ReadCtx, booking: Booking, remainingGross: number) {
  const money = stayMoney(booking);
  if (!Number.isFinite(remainingGross) || remainingGross < money.refunded) throw new ConvexError('Refunds exceed remaining paid money');
  const net = roundMoney(remainingGross - money.refunded);
  // A deposit before the final price, or part of the price, is not a paid stay (recordStayPayment keeps the same rule).
  const settled = net > 0 && !(booking.rangeOffer && !booking.rangeFinal) && stayMoney({ ...booking, amountPaid: remainingGross }).owed === 0;
  const fullyRefunded = net === 0 && booking.status === 'cancelled' && remainingGross > 0;
  let refundedAt = booking.refundedAt;
  if (fullyRefunded && refundedAt === undefined) {
    const refunds = await ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(MAX_STAY_ROWS + 1);
    if (refunds.length > MAX_STAY_ROWS) throw new ConvexError('Full refund history needs review before reversing this payment');
    if (!refunds.length) throw new ConvexError('Actual refund date is unknown; review this payment before reversing it');
    refundedAt = Math.max(...refunds.map(r => r.effectiveAt));
  }
  return {
    amountPaid: remainingGross,
    paymentStatus: settled ? 'paid' as const : fullyRefunded ? 'refunded' as const : 'pending' as const,
    paidAt: settled ? booking.paidAt : undefined,
    ...(fullyRefunded ? { refundedAt } : {})
  };
}
