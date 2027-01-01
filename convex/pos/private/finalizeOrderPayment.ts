import { scheduleOrderCommission } from '../../services/model';
import { ConvexError, type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { markBookingPaid } from '../../bookings/model';
import { captureAffiliateSnapshot, consumeOrderCoupon, couponVersion, syncAffiliateCredit } from '../../marketing/model';
import { recordAppointmentChange, staffForLogin } from '../../services/model';
import { flags } from '../../lib/env';
import { isSellerLine } from '../../shared/staffPay/lines';
import { effectiveTime } from '../../shared/bookingMoney';
import type { guestSaleSource, tenderProvider } from '../../shared/financeValidators';
import { lineNet, lineVatBase, type Tender } from '../../shared/orderMath';
import { serviceReceiptShares } from '../../shared/serviceVat';
import { markCustomerValueStale } from './customerValueQueue';
import { issueMemberships } from './membershipModel';
import { RECEIPT_COUNTER, nextCounter } from './orderLinks';
import { isSourceRow, orderInviteProblem, sourceIssue } from './orderModel';
import { releaseOrderClaim } from './orderPaymentClaim';
import { assertCurrentPaymentSource, checkPaymentTotals, type checkPaymentCart } from './paymentReview';
import { guestPayableLines, readOnlineAttempt, sameSource } from './onlinePayment';
import { pendingApproval } from './staffApprovalState';
import { appendRecordHistory, firstRecordActor } from '../../audit/model';
import { orderAllows } from './orderStates';
import { keepOrderPayment } from './paperSnapshots';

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
 * Staff pay: whose login a sold row nobody picked is credited to. The till passes the login taking
 * the money (its token, as the till's "(default)" shows it); a desk bill the guest pays later passes
 * the bill's creator (its email). A guest's own sale (villa menu, gift) passes none.
 */
export type DefaultSeller = { tokenIdentifier: string } | { email: string; deskOrderId?: Id<'orders'> };

/**
 * Credits sold rows without a seller to the staff member linked to `who`. Nobody linked (or a
 * `system:` actor): the rows stay without a seller. Never throws: a payment never fails on this.
 */
export async function fillDefaultSellers(ctx: MutationCtx, lines: Doc<'orderLines'>[], who: DefaultSeller) {
  try {
    const open = lines.filter(line => isSellerLine(line) && !line.sellerId);
    if (!open.length) return;
    // A guest reservation can have an empty system-created order before anyone builds the desk bill.
    // Only the desk_bill path supplies deskOrderId. Guest purchases never enter this fallback.
    if ('email' in who && who.deskOrderId && /^(system:|guest:|guest$|guest-account:)/.test(who.email)) {
      const builder = await firstRecordActor(ctx, 'order', who.deskOrderId, 'line_added');
      if (!builder) return;
      who = { email: builder };
    }
    const seller = await staffForLogin(ctx, who);
    if (!seller) return;
    for (const line of open) {
      await ctx.db.patch(line._id, { sellerId: seller._id });
      line.sellerId = seller._id;
    }
  } catch (error) {
    console.error('Staff pay: default seller skipped', error);
  }
}

/**
 * The shared posting step: coupon, stays, appointments, tenders, receipt number, memberships, audit
 * and payer value, in the caller's transaction. Callers authorize and re-check the bill first (the
 * till's settlement in commands/settleOrder.ts, guest online payment in finishPaidOrder).
 * `actor.email` names who took the money: a staff email, or `system:<provider>` for a gateway.
 */
export async function writeOrderPayment(
  ctx: MutationCtx, order: Doc<'orders'>, cart: Pick<Awaited<ReturnType<typeof checkPaymentCart>>, 'lines' | 'totals' | 'customer' | 'appointment'>,
  tenders: SaleTender[], admin: Pick<StaffActor, 'email'>, options: { key: string; now: number; effectiveAt: number; notifyGuest?: boolean; paidShares?: number[]; vatBases?: number[]; vatLater?: boolean[]; settledRevision?: number; guestSale?: boolean; defaultSeller?: DefaultSeller; paidAtBranchId?: Id<'branches'> },
) {
    const { key, now, effectiveAt, notifyGuest, paidShares, settledRevision } = options;
    const { lines, totals, customer } = cart;
    const receiptTax = serviceReceiptShares(lines.map((line, index) => line.coverage ? 0 : options.vatBases?.[index] ?? lineVatBase(line)));
		/** What the add-on rows of a visit take here, kept on the visit beside what its massage takes. */
		const addOnsCharged = (visit: Doc<'orderLines'>) => {
			const rows = lines.flatMap((line, index) => line.addOnAppointmentId && line.addOnAppointmentId === visit.appointmentId ? [{ amount: paidShares?.[index] ?? lineNet(line), vat: receiptTax[index] }] : []);
			return rows.length ? { addOnsBilled: rows.reduce((sum, row) => sum + row.amount, 0), addOnsRefunded: 0, addOnsVat: rows.reduce((sum, row) => sum + row.vat, 0) } : null;
		};
		if (order.promotion) await consumeOrderCoupon(ctx, order._id, order.promotion);
		// Every row before the first is written: a massage paid below would make its own add-on rows read as paid already.
		if (!paidShares) for (const line of lines) if (isSourceRow(line)) assertCurrentPaymentSource(await sourceIssue(ctx, line), line);
		for (const [index, line] of lines.entries()) {
			if (line.bookingId) {
				// Charged at the booked price, so what the stay still owed is what this order collected for it.
				await markBookingPaid(ctx, line.bookingId, 'pos', { actor: admin.email, effectiveAt, orderId: order._id, notifyGuest });
			}
			if (line.appointmentId && !line.coverage) {
				const appointment = (await cart.appointment(line.appointmentId))!;
				// The appointment keeps what was charged for it, after any discount or price change here.
				const amount = paidShares?.[index] ?? lineNet(line);
				await recordAppointmentChange(ctx, appointment, { paymentStatus: 'paid', receiptVatShare: receiptTax[index], price: amount, amountPaid: amount, amountRefunded: 0, paidAt: effectiveAt, paidBy: admin.email, ...addOnsCharged(line) }, { actor: admin.email, kind: 'payment', reason: 'Paid at checkout', effectiveAt });
			} else if (line.appointmentId) {
				// A package session pays for the massage; its add-ons are paid here.
				const charged = addOnsCharged(line), appointment = charged && await ctx.db.get(line.appointmentId);
				if (appointment) await recordAppointmentChange(ctx, appointment, charged, { actor: admin.email, kind: 'payment', reason: 'Add-ons paid at checkout', effectiveAt, details: [{ field: 'addOnsPrice', from: null, to: charged.addOnsBilled }] });
			}
		}
		if (flags.staffPay() && options.defaultSeller) await fillDefaultSellers(ctx, lines, options.defaultSeller);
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
		const tripBooking = order.tripBookingId
			? (order.tripBookingId === order.bookingId ? linkedBooking : await ctx.db.get(order.tripBookingId))
			: null;
		const tripBookingCode = tripBooking
			? (tripBooking.confirmationCode ?? `${tripBooking.checkIn} → ${tripBooking.checkOut}`)
			: undefined;
		const affiliateProperty = linkedBooking ? await ctx.db.get(linkedBooking.propertyId) : null;
		// A friend offer still on the order names its inviter, re-checked for this guest at payment.
		const promotion = order.promotion;
		const invite = promotion?.invite && !promotion.problem ? promotion.invite : undefined;
		const inviteCheck = invite ? await orderInviteProblem(ctx, order, invite, await couponVersion(ctx, promotion!.couponId, promotion!.couponVersion)) : null;
		const affiliateSnapshot = await captureAffiliateSnapshot(ctx, {
			linkId: order.promotion?.viaLinkId, couponId: order.promotion?.couponId, propertySlug: affiliateProperty?.slug, guestEmail: customer?.email, staff: !options.guestSale,
			...(customer?.phone ? { guestPhone: customer.phone } : {}),
			...(invite ? { invite: { ...invite, eligible: !inviteCheck, ...(inviteCheck ? { reason: inviteCheck.code } : {}) } } : {}),
		});
		// The receipt names who it was issued to as they were then; later profile edits don't change it.
		const customerSnapshot = customer
			? { name: customer.name, phone: customer.phone, email: customer.email }
			: undefined;
		// A membership sold here starts now, for the payer (Customers Phase 4d).
		await issueMemberships(ctx, order, lines, admin, now);
		await ctx.db.patch(order._id, {
			status: 'paid', enteredVouchers: undefined, affiliateSnapshot, receiptNumber, settleKey: key, total: collected + totals.deposit, due: 0, customerSnapshot, paidAt: now, paidBy: admin.email, updatedAt: now,
			paymentEffectiveAt: effectiveAt, ...(tripBookingCode ? { tripBookingCode } : {}), ...(settledRevision !== undefined ? { settledRevision } : {}), ...(options.paidAtBranchId ? { paidAtBranchId: options.paidAtBranchId } : {}), ...(paidShares ? { vatVersion: 2, activeAttemptId: undefined } : {}), ...(customer ? { customerRevisionAtPayment: customer.revision ?? 0 } : {})
		});
		if (!paidShares) await syncAffiliateCredit(ctx, {orderId: order._id}, admin.email);
		await scheduleOrderCommission(ctx, order._id, effectiveAt, 'paid', admin.email);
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
		await keepOrderPayment(ctx, order, { lines, tenders, receiptNumber, key, at: effectiveAt, by: admin.email, customer: customerSnapshot ?? null, paidShares, vatBases: options.vatBases, vatLater: options.vatLater });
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
  if (!orderAllows('pay', order.status)) return refusal('order_closed');
  if (order.activeAttemptId) return refusal('till_payment');
  // A released claim (our hold ended) can still complete when nothing else took the bill since.
  if (order.activeOnlineAttemptId && order.activeOnlineAttemptId !== attempt._id) return refusal('other_online_payment');
  if (order.revision !== attempt.quote.revision) return refusal('order_changed');
  if (await pendingApproval(ctx, order._id)) return refusal('order_changed');
  try {
    // Everything writeOrderPayment would refuse is checked here, so captured money becomes a refund, never a failed post.
    const lines = await guestPayableLines(ctx, order);
    const totals = await checkPaymentTotals(ctx, order, lines, { revision: attempt.quote.revision, due: attempt.quote.amountMinor });
    return { ok: true as const, lines, totals };
  } catch (error) {
    if (error instanceof ConvexError) return refusal('order_changed');
    throw error;
  }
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
  const captureId = input.capture?.providerCaptureId?.trim() || undefined;
  // The same money again: this attempt's own capture, or a capture id the ledger already holds.
  if (order.settleKey === attempt.attemptKey && order.receiptNumber !== undefined && order.status !== 'draft' &&
    (!captureId || captureId === attempt.providerCaptureId)) {
    return { kind: 'settled', receiptNumber: order.receiptNumber, replayed: true };
  }
  const providerId = attempt.providerId ?? 'transfer';
  if (captureId) {
    // A capture id is the provider's own: it replays only on the order it paid. On another order it is
    // refused, never refunded, since that money already settled the first order.
    const posted = await ctx.db.query('orderPayments')
      .withIndex('by_provider_providerId_and_providerCaptureId', q => q.eq('provider.providerId', providerId).eq('provider.providerCaptureId', captureId)).first();
    if (posted && posted.orderId !== order._id) {
      throw new ConvexError({ code: 'capture_conflict', message: 'This payment capture was already recorded on another order.' });
    }
    if (posted && order.receiptNumber !== undefined) return { kind: 'settled', receiptNumber: order.receiptNumber, replayed: true };
  }
  const refundKey = `${attempt.attemptKey}:${captureId ?? 'capture'}`;
  const refunding = await ctx.db.query('onlineRefunds').withIndex('by_refundKey', q => q.eq('refundKey', refundKey)).first();
  if (refunding) return { kind: 'refund_required', settlementKey: attempt.attemptKey, reason: refunding.reason };
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) throw new ConvexError({ code: 'invalid_amount', message: 'Invalid payment amount.' });
  const now = Date.now();
  // A provider time is a whole millisecond timestamp; one from the future is when we heard of it.
  if (!Number.isSafeInteger(input.collectedAt)) throw new ConvexError({ code: 'invalid_time', message: 'Invalid payment time.' });
  const effectiveAt = effectiveTime(Math.min(input.collectedAt, now), now);
  const checked = await settlementProblem(ctx, order, attempt, input);
  const refs = {
    ...(input.capture?.providerObjectId ? { providerObjectId: input.capture.providerObjectId } : {}),
    ...(captureId ? { providerCaptureId: captureId } : {}),
    // The first transfer check that finished this attempt is the only one that can replay it.
    ...(input.actor.kind === 'transfer_checker' && !attempt.transferCheckId ? { transferCheckId: input.actor.checkId } : {}),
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
    providerId, attemptKey: attempt.attemptKey, ...refs, ...(attempt.transferCheckId ? { transferCheckId: attempt.transferCheckId } : {}),
  };
  // Staff pay: a desk bill built at the till credits its creator, whoever finishes it (gateway or
  // transfer check). A guest's own sale (villa menu, gift) has no seller to default to.
  const deskBill = attempt.source.kind === 'desk_bill' && !order.guestSource;
  const result = await writeOrderPayment(ctx, order, { ...checked, customer, appointment: id => ctx.db.get(id) },
    [{ method: attempt.method, amount: input.amountMinor, provider }], { email: actorEmail }, {
      key: attempt.attemptKey, now, effectiveAt, notifyGuest: false, settledRevision: order.revision, guestSale: true,
      ...(deskBill ? { defaultSeller: { email: order.createdBy, deskOrderId: order._id } } : {}),
    });
  await releaseOrderClaim(ctx, order._id, attempt._id);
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
