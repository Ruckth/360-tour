import { ConvexError, type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { markBookingPaid } from '../../bookings/model';
import { captureAffiliateSnapshot, consumeOrderCoupon, syncAffiliateCredit } from '../../marketing/model';
import { recordAppointmentChange } from '../../services/model';
import { appendRecordHistory } from '../../settings/model';
import type { guestSaleSource, tenderProvider } from '../../shared/financeValidators';
import { lineNet, type Tender } from '../../shared/orderMath';
import { serviceReceiptShares } from '../../shared/serviceVat';
import { markCustomerValueStale } from './customerValueQueue';
import { issueMemberships } from './membershipModel';
import { orderLines } from './orderLines';
import { RECEIPT_COUNTER, isOpenOrder, nextCounter } from './orderLinks';
import { isSourceRow, sourceIssue } from './orderModel';
import { releaseOrderClaim } from './orderPaymentClaim';
import { assertCurrentPaymentSource, checkPaymentTotals, type checkPaymentCart } from './paymentReview';
import { guestLineProblem, openDeskInstruction, readOnlineAttempt } from './onlinePayment';
import { pendingApproval } from './staffApprovalState';

/**
 * W1b-1: one finishing step for every paid order. Endpoints authorize their caller; this posts the
 * money once with explicit evidence. A guest's online payment (gateway capture or staff-confirmed
 * transfer) re-checks its claim and the bill in the same transaction: it either posts the receipt
 * and its outbox rows, or opens exactly one refund for money the bill can no longer take.
 */

type TenderProvider = Infer<typeof tenderProvider>;
export type GuestSaleSource = Infer<typeof guestSaleSource>;

/** Who took the money. Staff till settlement keeps its own wrapper (commands/settleOrder.ts). */
export type PaymentActor =
  | { kind: 'cashier'; tokenIdentifier: string; email: string; tillId: Id<'tills'> }
  | { kind: 'gateway'; providerId: string; attemptKey: string }
  | { kind: 'transfer_checker'; tokenIdentifier: string; email: string; checkId: Id<'guestTransferChecks'> };

export type OrderSettlementResult =
  | { kind: 'settled'; receiptNumber: number; replayed: boolean }
  | { kind: 'refund_required'; settlementKey: string; reason: string };

/** A tender to post. An online tender names its rail (`provider`); till tenders have none. */
export type SaleTender = (Tender | { method: 'voucher'; voucherId: Doc<'vouchers'>['_id']; amount: number }) & { provider?: TenderProvider };

/**
 * The shared posting step: coupon, stays, appointments, tenders, receipt number, memberships, audit
 * and payer value, in the caller's transaction. Callers authorize and re-check the bill first (till
 * direct and attempt settlement in commands/settleOrder.ts, guest online payment in finishPaidOrder).
 * `actor.email` names who took the money: a staff email, or `system:<provider>` for a gateway.
 */
export async function writeOrderPayment(
  ctx: MutationCtx, order: Doc<'orders'>, cart: Pick<Awaited<ReturnType<typeof checkPaymentCart>>, 'lines' | 'totals' | 'customer' | 'appointment'>,
  tenders: SaleTender[], admin: Pick<StaffActor, 'email'>, options: { key: string; now: number; effectiveAt: number; notifyGuest?: boolean; paidShares?: number[]; vatBases?: number[]; settledRevision?: number; guestSale?: boolean },
) {
    const { key, now, effectiveAt, notifyGuest, paidShares, settledRevision } = options;
    const { lines, totals, customer } = cart;
    const receiptTax = serviceReceiptShares(options.vatBases ?? lines.map(lineNet));
		if (order.promotion) await consumeOrderCoupon(ctx, order._id, order.promotion);
		for (const [index, line] of lines.entries()) {
			if (!paidShares && isSourceRow(line)) assertCurrentPaymentSource(await sourceIssue(ctx, line), line);
			if (line.bookingId) {
				// Charged at the booked price, so what the stay still owed is what this order collected for it.
				await markBookingPaid(ctx, line.bookingId, 'pos', { actor: admin.email, effectiveAt, orderId: order._id, notifyGuest });
			}
			if (line.appointmentId && !line.coverage) {
				const appointment = (await cart.appointment(line.appointmentId))!;
				// The appointment keeps what was charged for it, after any discount or price change here.
				const amount = paidShares?.[index] ?? lineNet(line);
				await recordAppointmentChange(ctx, appointment, { paymentStatus: 'paid', receiptVatShare: receiptTax[index], price: amount, amountPaid: amount, amountRefunded: 0, paidAt: effectiveAt, paidBy: admin.email }, { actor: admin.email, kind: 'payment', reason: 'Paid at checkout', effectiveAt });
			}
		}
		// The receipt prints each therapist's name as it is now; a later rename doesn't rewrite it.
		for (const line of lines) {
			if (!line.staffId) continue;
			const person = await ctx.db.get(line.staffId);
			await ctx.db.patch(line._id, { staffName: person?.name ?? 'Former staff member' });
		}
		for (const tender of tenders) {
			await ctx.db.insert('orderPayments', { orderId: order._id, ...tender, idempotencyKey: key, createdBy: admin.email, createdAt: now, effectiveAt });
		}
		const collected = paidShares?.reduce((sum, amount) => sum + amount, 0) ?? totals.due;
		const receiptNumber = await nextCounter(ctx, RECEIPT_COUNTER);
		const linkedBooking = order.bookingId ? await ctx.db.get(order.bookingId) : null;
		const affiliateProperty = linkedBooking ? await ctx.db.get(linkedBooking.propertyId) : null;
		const affiliateSnapshot = await captureAffiliateSnapshot(ctx, {linkId: order.promotion?.viaLinkId, couponId: order.promotion?.couponId, propertySlug: affiliateProperty?.slug, guestEmail: customer?.email, staff: !options.guestSale});
		// The receipt names who it was issued to as they were then; later profile edits don't change it.
		const customerSnapshot = customer
			? { name: customer.name, phone: customer.phone, email: customer.email }
			: undefined;
		// A membership sold here starts now, for the payer (Customers Phase 4d).
		await issueMemberships(ctx, order, lines, admin, now);
		await ctx.db.patch(order._id, {
			status: 'paid', affiliateSnapshot, receiptNumber, settleKey: key, total: collected + totals.deposit, due: 0, customerSnapshot, paidAt: now, paidBy: admin.email, updatedAt: now,
			paymentEffectiveAt: effectiveAt, ...(settledRevision !== undefined ? { settledRevision } : {}), ...(paidShares ? { vatVersion: 2, activeAttemptId: undefined } : {}), ...(customer ? { customerRevisionAtPayment: customer.revision ?? 0 } : {})
		});
		if (!paidShares) await syncAffiliateCredit(ctx, {orderId: order._id}, admin.email);
		await ctx.db.insert('orderAudit', { orderId: order._id, at: now, actor: admin.email, kind: 'paid', toPrice: collected });
		// The payer's value is recomputed after this transaction; each stay's guest was queued by its stay payment (writeBooking).
		await markCustomerValueStale(ctx, [order.customerId]);
		// A fee is noted on its appointment's history; the appointment itself (status, payment) is unchanged.
		for (const line of lines) {
			if (!line.fee || !line.feeAppointmentId) continue;
			await appendRecordHistory(ctx, {
				entityType: 'appointment', entityId: line.feeAppointmentId, actor: admin.email, kind: 'fee_charged', effectiveAt,
				...(line.fee.reason ? { reason: line.fee.reason } : {}),
				after: { feeKind: line.fee.kind, amount: lineNet(line), currency: line.currency, orderId: order._id, receiptNumber }
			});
		}
		return { receiptNumber, replayed: false };
}

type Attempt = Doc<'onlinePaymentAttempts'>;

/** The rail that may finish this attempt: its own gateway, or staff confirming its own transfer check. */
function actorFor(attempt: Attempt, actor: PaymentActor) {
  if (actor.kind === 'gateway' && attempt.method !== 'transfer' && actor.providerId === attempt.providerId && actor.attemptKey === attempt.attemptKey) {
    return `system:${actor.providerId}`;
  }
  if (actor.kind === 'transfer_checker' && attempt.method === 'transfer' && (!attempt.transferCheckId || attempt.transferCheckId === actor.checkId)) {
    return actor.email;
  }
  throw new ConvexError({ code: 'payment_actor_mismatch', message: 'This payment cannot be finished from here.' });
}

const refusal = (reason: string) => ({ ok: false as const, reason });

/** Why the bill can no longer take this money, or its checked rows and totals. Reads only. */
async function settlementProblem(ctx: MutationCtx, order: Doc<'orders'>, attempt: Attempt, money: { amountMinor: number; currency: string }) {
  if (order.settleKey === attempt.attemptKey) return refusal('duplicate_capture');
  if (money.amountMinor !== attempt.quote.amountMinor || money.currency !== attempt.quote.currency) return refusal('amount_mismatch');
  if (!isOpenOrder(order)) return refusal('order_closed');
  if (order.activeAttemptId) return refusal('till_payment');
  // A released claim (our hold ended) can still complete when nothing else took the bill since.
  if (order.activeOnlineAttemptId && order.activeOnlineAttemptId !== attempt._id) return refusal('other_online_payment');
  if (order.revision !== attempt.quote.revision) return refusal('order_changed');
  if (await openDeskInstruction(ctx, order._id)) return refusal('desk_collecting');
  if (await pendingApproval(ctx, order._id)) return refusal('order_changed');
  const lines = await orderLines(ctx, order._id);
  if (!lines.length || lines.some(line => guestLineProblem(line))) return refusal('order_changed');
  try {
    for (const line of lines) if (isSourceRow(line)) assertCurrentPaymentSource(await sourceIssue(ctx, line), line);
    const totals = await checkPaymentTotals(ctx, order, lines, { revision: attempt.quote.revision, due: attempt.quote.amountMinor }, true);
    return { ok: true as const, lines, totals };
  } catch (error) {
    if (error instanceof ConvexError) return refusal('order_changed');
    throw error;
  }
}

/** The caller's source must be the one admitted with the attempt. */
function sameSource(a: GuestSaleSource, b: GuestSaleSource) {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'villa_menu' && b.kind === 'villa_menu') return a.tripBookingId === b.tripBookingId;
  if (a.kind === 'gift' && b.kind === 'gift') return a.offerVersion === b.offerVersion && a.giftOrderKey === b.giftOrderKey;
  return true;
}

function workKind(line: Doc<'orderLines'>): Doc<'paidOrderEvents'>['workKind'] {
  if (line.fee) return 'fee';
  if (line.kind === 'appointment' || line.appointmentId) return 'appointment';
  return line.kind === 'service' ? 'service' : 'item';
}

/**
 * Finishes a guest's online payment of an order. Replays return the first result: the same claim
 * key, or a capture id the ledger already holds. Money that arrives after the bill changed, closed
 * or went to another payment (also after our hold ended) opens one refund row and releases the
 * claim; the caller alerts staff and drives the refund.
 */
export async function finishPaidOrder(ctx: MutationCtx, input: {
  orderId: Id<'orders'>; claimKey: string; source: GuestSaleSource; actor: PaymentActor;
  amountMinor: number; currency: string; collectedAt: number;
  capture?: { providerObjectId?: string; providerCaptureId?: string };
}): Promise<OrderSettlementResult> {
  const attempt = await readOnlineAttempt(ctx, input.claimKey);
  if (!attempt || attempt.orderId !== input.orderId) throw new ConvexError({ code: 'attempt_missing', message: 'This payment was not found.' });
  const actorEmail = actorFor(attempt, input.actor);
  if (!sameSource(attempt.source, input.source)) throw new ConvexError({ code: 'payment_source_mismatch', message: 'This payment is for another sale.' });
  const order = (await ctx.db.get(attempt.orderId))!;
  const captureId = input.capture?.providerCaptureId;
  // The same money again: this attempt's own capture, or a capture id the ledger already holds.
  if (order.settleKey === attempt.attemptKey && order.receiptNumber !== undefined && order.status !== 'draft' &&
    (!captureId || captureId === attempt.providerCaptureId)) {
    return { kind: 'settled', receiptNumber: order.receiptNumber, replayed: true };
  }
  if (captureId) {
    const posted = await ctx.db.query('orderPayments').withIndex('by_provider_providerCaptureId', q => q.eq('provider.providerCaptureId', captureId)).first();
    const paid = posted && await ctx.db.get(posted.orderId);
    if (paid?.receiptNumber !== undefined) return { kind: 'settled', receiptNumber: paid.receiptNumber, replayed: true };
  }
  const refundKey = `${attempt.attemptKey}:${captureId ?? 'capture'}`;
  const refunding = await ctx.db.query('onlineRefunds').withIndex('by_refundKey', q => q.eq('refundKey', refundKey)).first();
  if (refunding) return { kind: 'refund_required', settlementKey: attempt.attemptKey, reason: refunding.reason };
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) throw new ConvexError({ code: 'invalid_amount', message: 'Invalid payment amount.' });
  const now = Date.now();
  const checked = await settlementProblem(ctx, order, attempt, input);
  const refs = {
    ...(input.capture?.providerObjectId ? { providerObjectId: input.capture.providerObjectId } : {}),
    ...(captureId ? { providerCaptureId: captureId } : {}),
  };
  if (!checked.ok) {
    await ctx.db.insert('onlineRefunds', {
      refundKey, orderId: order._id, attemptId: attempt._id, method: attempt.method,
      ...(attempt.providerId ? { providerId: attempt.providerId } : {}), ...(captureId ? { providerCaptureId: captureId } : {}),
      // What actually arrived is what goes back; a transfer is returned by staff.
      amountMinor: input.amountMinor, currency: input.currency, reason: checked.reason,
      state: attempt.method === 'transfer' ? 'manual_required' : 'requested', createdAt: now, updatedAt: now,
    });
    // An attempt that already posted its receipt keeps it; an extra debit is only refunded.
    if (attempt.state !== 'captured') await ctx.db.patch(attempt._id, { state: 'paid_after_hold', closedReason: checked.reason, ...refs, updatedAt: now });
    await releaseOrderClaim(ctx, order._id, attempt._id);
    return { kind: 'refund_required', settlementKey: attempt.attemptKey, reason: checked.reason };
  }

  const customer = order.customerId ? await ctx.db.get(order.customerId) : null;
  const provider: TenderProvider = {
    providerId: attempt.providerId ?? 'transfer', attemptKey: attempt.attemptKey, ...refs,
    ...(attempt.transferCheckId ? { transferCheckId: attempt.transferCheckId } : input.actor.kind === 'transfer_checker' ? { transferCheckId: input.actor.checkId } : {}),
  };
  const result = await writeOrderPayment(ctx, order, { ...checked, customer, appointment: id => ctx.db.get(id) },
    [{ method: attempt.method, amount: input.amountMinor, provider }], { email: actorEmail }, {
      key: attempt.attemptKey, now, effectiveAt: Math.min(input.collectedAt, now), notifyGuest: false, settledRevision: order.revision, guestSale: true,
    });
  await ctx.db.patch(order._id, { activeOnlineAttemptId: undefined });
  await ctx.db.patch(attempt._id, { state: 'captured', receiptNumber: result.receiptNumber, ...refs, updatedAt: now });
  // The outbox shares this transaction: staff work for each paid deliverable, created once.
  for (const line of checked.lines) {
    await ctx.db.insert('paidOrderEvents', {
      settlementKey: attempt.attemptKey, deliverableKey: `line:${line._id}`, orderId: order._id, lineId: line._id,
      ...(attempt.branchId ? { branchId: attempt.branchId } : {}), saleOrigin: attempt.saleOrigin, source: attempt.source,
      receiptNumber: result.receiptNumber, workKind: workKind(line), state: 'pending', createdAt: now, updatedAt: now,
    });
  }
  return { kind: 'settled', receiptNumber: result.receiptNumber, replayed: false };
}
