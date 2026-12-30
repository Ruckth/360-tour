import { internal } from '../../_generated/api';
import { APPOINTMENT_HOLD_MS, appointmentHoldExpiresAt, serviceCheckoutExpiresAt } from '../../shared/serviceRange';
import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { includedServiceVat } from '../../shared/serviceVat';
import { attemptKey, cleanReason, effectiveTime } from '../../shared/bookingMoney';
import { demoCode } from '../../shared/codes';
import { MANUAL_PAYMENT_METHODS } from '../../shared/financeValidators';
import { sourceLineLinks, assertExistingMoneyFlow, assertNotOnOpenOrder, keepEntryCorrection, keepVisitPayment, keepVisitRefund, markOrderValueStale, openOrderCharging, receiptPaidBy, receiptWaysBack, usesReturnItems, visitSession } from '../../pos/model';
import { appointmentMoney } from '../../shared/appointmentMoney';
import { lineNet, roundMoney } from '../../shared/orderMath';
import { assertMoney } from '../../shared/money';
import { syncAffiliateCredit } from '../../marketing/model';
import { assertFresh, recordAppointmentChange, type AppointmentPatch } from './appointmentChanges';
import { currentServiceDepositOffer } from './serviceCatalog';
import { assertVisitReturnAvailable } from './visitReturnGuard';
import { refuse } from '../../shared/refuse';
import { appointmentAddOnsTotal, visitCost, visitReceived } from '../../shared/serviceAddOns';

export { appointmentMoney };

type Appointment = Doc<'appointments'>;

type ReadCtx = QueryCtx | MutationCtx;

const LIMIT = 200;

export function fullyRefundedAppointment(a: Appointment, netAfter: number) {
  // A full discount settles the service at zero. Returning its surplus only clears the deposit.
  const settledAtZero = a.rangeFinal && a.price === 0 && a.paymentStatus === 'paid'
    && a.status !== 'cancelled' && a.status !== 'no_show';
  return netAfter === 0 && !settledAtZero;
}

async function rows(ctx: ReadCtx, a: Appointment) {
  const [payments, refunds, lines] = await Promise.all([
    ctx.db.query('appointmentPayments').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', a._id)).take(LIMIT + 1),
    ctx.db.query('appointmentRefunds').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', a._id)).take(LIMIT + 1),
    ctx.db.query('orderLines').withIndex('by_appointmentId', q => q.eq('appointmentId', a._id)).take(LIMIT + 1)
  ]);
  if ([payments, refunds, lines].some(r => r.length > LIMIT)) refuse('refused', 'Too many financial entries to safely correct this appointment. Ask support to review it.');
  // Money an order took for it: a row charged at checkout, or a paid service row linked later (pos.linkPaidLine).
  const charges: Array<{ orderId: Id<'orders'>; charged: number }> = lines
    .filter(line => !line.coverage?.useId || line.coverage.useId === a.coverage?.useId)
    .map(line => ({ orderId: line.orderId, charged: lineNet(line) }));
  for (const link of await sourceLineLinks(ctx, { appointmentId: a._id }, 'active')) {
    if (link.amount !== 0 || a.coverage) charges.push({ orderId: link.orderId, charged: link.amount });
  }
  const orders = [], receipts: Doc<'orders'>[] = [];
  for (const charge of charges) {
    const order = await ctx.db.get(charge.orderId);
    if (!order || (order.status !== 'paid' && order.status !== 'void') || order.voidUnreceived) continue;
    receipts.push(order);
    orders.push({ orderId: order._id, receiptNumber: order.receiptNumber, charged: charge.charged, refundable: Math.max(0, roundMoney(charge.charged - refunds.filter(r => r.orderId === order._id).reduce((sum, r) => sum + r.amount, 0))) });
  }
  return { payments, refunds, orders, receipts };
}

/**
 * The deposit a guest can pay now, as the appointment pay page states it: nothing once the hold lapsed or
 * the service stopped taking deposits, and today's deposit unless a checkout already froze the reviewed one.
 */
export async function guestDepositDue(ctx: QueryCtx, a: Appointment, now: number) {
  if (!appointmentMoney(a).depositDue || a.paymentStatus !== 'unpaid' || now >= appointmentHoldExpiresAt(a)) return 0;
  const frozen = a.rangeReview && serviceCheckoutExpiresAt(a) > now;
  return (frozen ? a.rangeOffer : await currentServiceDepositOffer(ctx, a))?.dueNow ?? 0;
}

/** The add-ons paid on a receipt, each on its own row: they are given back there. */
async function billedAddOns(ctx: ReadCtx, a: Appointment) {
  if (a.addOnsBilled === undefined) return [];
  const lines = await ctx.db.query('orderLines').withIndex('by_addOnAppointmentId', q => q.eq('addOnAppointmentId', a._id)).take(LIMIT);
  return (await Promise.all(lines.map(async line => {
    const order = await ctx.db.get(line.orderId);
    if (!order || (order.status !== 'paid' && order.status !== 'void') || order.voidUnreceived) return [];
    const refunds = await ctx.db.query('orderRefunds').withIndex('by_lineId', q => q.eq('lineId', line._id)).take(LIMIT);
    return [{ lineId: line._id, orderId: order._id, receiptNumber: order.receiptNumber, name: line.name, charged: line.saleSnapshot?.paidShare ?? lineNet(line), returned: refunds.reduce((sum, refund) => sum + refund.amount, 0) }];
  }))).flat();
}

export async function appointmentFinancials(ctx: ReadCtx, a: Appointment) {
  const { receipts, orders, ...data } = await rows(ctx, a);
  const paidBy = await Promise.all(receipts.map(async (order, index) => ({
    method: await receiptPaidBy(ctx, order),
    ways: await receiptWaysBack(ctx, order, orders[index].refundable),
    returnItems: await usesReturnItems(ctx, order),
  })));
  const money = appointmentMoney(a);
  const now = Date.now();
  const depositPending = money.depositDue > 0 && a.paymentStatus === 'unpaid' && !a.pendingReturn;
  const depositCheckoutActive = depositPending && now < serviceCheckoutExpiresAt(a);
  const payableDepositOffer = depositPending && !depositCheckoutActive && now < appointmentHoldExpiresAt(a)
    ? await currentServiceDepositOffer(ctx, a)
    : undefined;
  return {
    ...data,
    /** `method`: how the receipt was paid, for its refund to start on; `ways`: what is left of it, by the way it was paid. `returnItems`: it goes back only there. */
    orders: orders.map((order, index) => ({ ...order, ...paidBy[index] })),
    /** The package session that paid for it. */
    session: await visitSession(ctx, a),
    /** All that was taken for the visit, its add-ons on a bill with it; `money` is what goes back from here. */
    received: visitReceived(a),
    addOns: await billedAddOns(ctx, a),
    money: { ...money, depositDue: payableDepositOffer?.dueNow ?? 0 },
    depositCheckoutActive,
    ...(payableDepositOffer ? { payableDepositOffer } : {}),
    // The open POS order charging this appointment: its service and add-ons change there, not on the sheet.
    openOrderNumber: (await openOrderCharging(ctx, { appointmentId: a._id }))?.orderNumber ?? null,
    revision: a.revision ?? 0,
  };
}

async function write(ctx: MutationCtx, a: Appointment, patch: Omit<AppointmentPatch, 'status'>, actor: string, reason: string | undefined, effectiveAt: number, details?: Array<{ field: string; from: string | number | null; to: string | number | null }>) {
  await recordAppointmentChange(ctx, a, { ...patch, financialRevision: (a.financialRevision ?? 0) + 1 }, { actor, kind: 'payment', reason, effectiveAt, details });
}

export async function recordAppointmentPayment(ctx: MutationCtx, a: Appointment, input: {
  expectedRevision?: number; effectiveAt?: number; method?: Doc<'appointmentPayments'>['method']; idempotencyKey?: string;
}, actor: string) {
  if ((input.method !== undefined || input.idempotencyKey !== undefined) && (input.expectedRevision === undefined || !input.idempotencyKey || !input.method)) refuse('refused', 'Payment requires a reviewed revision, method and attempt key');
  const key = attemptKey(input.idempotencyKey ?? `manual-payment:${a._id}:${a.revision ?? 0}`);
  const replay = await ctx.db.query('appointmentPayments').withIndex('by_idempotencyKey', q => q.eq('idempotencyKey', key)).unique();
  if (replay) {
    if ((replay.kind ?? 'full') !== (a.rangeOffer ? 'balance' : 'full') || replay.appointmentId !== a._id || replay.method !== (input.method ?? 'unrecorded') || (input.effectiveAt !== undefined && replay.effectiveAt !== input.effectiveAt)) refuse('refused', 'Payment attempt key was already used for different details');
    return { paymentId: replay._id, replayed: true };
  }
  assertVisitReturnAvailable(a);
  if (input.expectedRevision !== undefined) assertFresh(a, input.expectedRevision);
  if (a.status === 'cancelled') refuse('refused', 'Cancelled appointment cannot be paid');
  if (serviceCheckoutExpiresAt(a) > Date.now()) {
    throw new ConvexError('Online checkout is in progress. Wait for it to finish or expire before taking payment at the desk.');
  }
  const money = appointmentMoney(a);
  if (a.rangeOffer) {
    if (!a.rangeFinal) {
      throw new ConvexError('Set the final price within the agreed range before taking the balance.');
    }
    if (a.paymentStatus !== 'unpaid' || money.refunded > 0) {
      refuse('refused', 'Only unpaid balances can be settled; refunded payments require the payment correction workflow');
    }
    if (money.owed <= 0) {
      throw new ConvexError('No balance remains on this appointment.');
    }
  } else if (a.paymentStatus !== 'unpaid' || money.refunded > 0) {
    refuse('refused', 'Only unpaid appointments can be marked paid; refunded payments require the payment correction workflow');
  }
  await assertNotOnOpenOrder(ctx, { appointmentId: a._id }, 'This appointment');
  // A paid POS source must never be relabelled as a manual entry after a mistaken status write.
  if ((await rows(ctx, a)).orders.length) refuse('refused', 'This appointment has receipt-owned money. Correct its receipt first.');
  // Its add-ons with it, whatever the visit's status: a no-show can still pay.
  const addOnsPaid = a.rangeOffer ? 0 : appointmentAddOnsTotal(a);
  const amount = a.rangeOffer ? money.owed : visitCost(a);
  assertMoney(amount);
  const effectiveAt = effectiveTime(input.effectiveAt);
  const kind = a.rangeOffer ? 'balance' as const : 'full' as const;
  const paymentId = await ctx.db.insert('appointmentPayments', {
    appointmentId: a._id, amount, currency: a.currency, method: input.method ?? 'unrecorded',
    origin: 'desk', kind, effectiveAt, recordedAt: Date.now(), recordedBy: actor, idempotencyKey: key, status: 'recorded', refunded: 0,
  });
  const totalPaid = a.rangeOffer ? roundMoney(money.gross + amount) : amount;
  await write(
    ctx,
    a,
    {
      paymentStatus: 'paid',
      receiptVatShare: includedServiceVat(visitCost(a)),
      amountPaid: totalPaid,
      ...(addOnsPaid ? { addOnsPaid } : {}),
      amountRefunded: money.refunded,
      paidAt: effectiveAt,
      paidBy: actor,
      refundedAt: undefined,
      ...(a.rangeOffer && !a.receiptNumber ? { receiptNumber: demoCode('SREC', a._id) } : {}),
    },
    actor,
    a.rangeOffer ? 'Final balance recorded at the desk' : 'Payment recorded at the desk',
    effectiveAt,
    [{ field: 'paymentId', from: null, to: paymentId }, { field: 'method', from: null, to: input.method ?? 'unrecorded' }],
  );
  await keepVisitPayment(ctx, paymentId);
  return { paymentId, replayed: false };
}

export async function recordAppointmentRefund(ctx: MutationCtx, a: Appointment, input: {
  expectedRevision?: number; amount?: number; currency?: string; method?: Exclude<Doc<'appointmentRefunds'>['method'], 'voucher'>; reason?: string;
  effectiveAt?: number; idempotencyKey?: string; paymentId?: Id<'appointmentPayments'>; orderId?: Id<'orders'>; pendingProvider?: boolean;
}, actor: string) {
  const modern = [input.amount, input.currency, input.method, input.reason, input.idempotencyKey, input.paymentId, input.orderId].some(value => value !== undefined);
  if (modern && (input.amount === undefined || input.expectedRevision === undefined || !input.idempotencyKey || !input.method || !input.reason || !input.currency)) refuse('refused', 'Refund requires revision, attempt key, currency, method and reason');
  const key = attemptKey(input.idempotencyKey ?? `manual-refund:${a._id}`);
  const replay = await ctx.db.query('appointmentRefunds').withIndex('by_idempotencyKey', q => q.eq('idempotencyKey', key)).unique();
  if (replay) {
    if (!modern && !input.idempotencyKey) refuse('refused', 'Only paid appointments can be refunded');
    if (replay.appointmentId !== a._id || (modern && (replay.amount !== input.amount || replay.currency !== input.currency || replay.method !== input.method || replay.reason !== input.reason?.trim() || replay.paymentId !== input.paymentId || replay.orderId !== input.orderId || (input.effectiveAt !== undefined && replay.effectiveAt !== input.effectiveAt)))) refuse('refused', 'Refund attempt key was already used for different details');
    return { refundId: replay._id, replayed: true };
  }
  assertVisitReturnAvailable(a);
  if (input.expectedRevision !== undefined) assertFresh(a, input.expectedRevision);
  const money = appointmentMoney(a);
  const amount = input.amount ?? money.net;
  const hasRefundableDeposit = Boolean(a.rangeOffer && money.net > 0);
  if (a.paymentStatus !== 'paid' && !hasRefundableDeposit) refuse('refused', 'Only paid appointments can be refunded');
  assertMoney(amount, 'Refund');
  if (amount > money.net) refuse('refused', `At most ${money.net / 100} is left to refund`);
  if (input.currency !== undefined && input.currency !== a.currency) refuse('refused', `Refund currency must be ${a.currency}`);
  if (input.paymentId && input.orderId) refuse('refused', 'Choose one source payment or receipt');
  const data = await rows(ctx, a);
  let orderId = input.orderId;
  let paymentId = input.paymentId;

  if (!modern && !orderId && !paymentId) {
    if (data.orders.length === 1) orderId = data.orders[0].orderId;
    else if (data.payments.filter(p => p.status === 'recorded').length === 1) paymentId = data.payments.find(p => p.status === 'recorded')!._id;
  }
  if (orderId) {
    if (input.pendingProvider) refuse('refused', 'Pending provider refunds require an online Stripe source payment');
    const source = data.orders.find(o => o.orderId === orderId);
    if (!source || amount > source.refundable) refuse('refused', 'Refund exceeds the actual money remaining on this receipt');
    // A commerce receipt's money goes back only through Return items; an open return blocks any refund (v27 Returns).
    const order = await ctx.db.get(orderId);
    if (order) await assertExistingMoneyFlow(ctx, order);
  } else if (paymentId) {
    const p = data.payments.find(p => p._id === paymentId);
    if (!p || p.status !== 'recorded' || amount > roundMoney(p.amount - p.refunded)) refuse('refused', 'Refund exceeds the actual money remaining on this payment');
    if (input.pendingProvider && (input.method !== 'stripe' || p.origin !== 'online')) {
      refuse('refused', 'Pending provider refunds require an online Stripe source payment');
    }
    await ctx.db.patch(p._id, { refunded: roundMoney(p.refunded + amount) });
  } else {
    if (data.orders.length || data.payments.some(p => p.status === 'recorded')) refuse('refused', 'Choose the payment or receipt this refund came from');
    refuse('refused', 'Choose the payment or receipt this refund came from');
  }
  const reason = cleanReason(input.reason ?? 'Full refund recorded at the desk', 'Refund reason')!;
  const effectiveAt = effectiveTime(input.effectiveAt);
  const netAfter = roundMoney(money.net - amount);
  const refundStatus = input.method === 'stripe' && input.pendingProvider ? 'pending' as const : 'recorded' as const;
  const refundId = await ctx.db.insert('appointmentRefunds', {
    appointmentId: a._id, amount, currency: a.currency, method: input.method ?? 'unrecorded', status: refundStatus,
    reason, effectiveAt, recordedAt: Date.now(), recordedBy: actor, idempotencyKey: key,
    ...(paymentId ? { paymentId } : {}), ...(orderId ? { orderId } : {}), netBefore: money.net, netAfter,
  });
  await write(ctx, a, { amountPaid: money.gross, amountRefunded: roundMoney(money.refunded + amount), ...(fullyRefundedAppointment(a, netAfter) ? { paymentStatus: 'refunded', refundedAt: effectiveAt } : {}) }, actor, reason, effectiveAt, [{ field: 'refundId', from: null, to: refundId }, { field: 'refundMethod', from: null, to: input.method ?? 'unrecorded' }, { field: 'refundAmount', from: null, to: amount }]);
  if (orderId) {
    await syncAffiliateCredit(ctx, {orderId}, actor);
    // A refund from a receipt comes off its payer's value.
    await markOrderValueStale(ctx, await ctx.db.get(orderId));
  }
  await keepVisitRefund(ctx, refundId);
  return { refundId, replayed: false };
}

export async function correctAppointmentPayment(ctx: MutationCtx, a: Appointment, input: {
  expectedRevision: number; paymentId: Id<'appointmentPayments'>; idempotencyKey: string; reason: string; action: 'amend' | 'cancel';
  method?: Doc<'appointmentPayments'>['method']; effectiveAt?: number;
}, actor: string) {
  const reason = cleanReason(input.reason)!;
  const key = attemptKey(input.idempotencyKey);
  const requestFingerprint = JSON.stringify({ appointmentId: a._id, paymentId: input.paymentId, action: input.action, reason, method: input.method ?? null, effectiveAt: input.effectiveAt ?? null });
  const replay = await ctx.db.query('appointmentPaymentCorrections').withIndex('by_idempotencyKey', q => q.eq('idempotencyKey', key)).unique();
  if (replay) {
    if (replay.actor !== actor || replay.requestFingerprint !== requestFingerprint) refuse('refused', 'Correction attempt key was already used for different details');
    return { replayed: true };
  }
  assertVisitReturnAvailable(a);
  assertFresh(a, input.expectedRevision);
  const data = await rows(ctx, a);
  if (data.orders.length) refuse('refused', 'Correct the tender/date or void an unreceived payment from the original order receipt');
  const payment = data.payments.find(p => p._id === input.paymentId);
  if (!payment || payment.status !== 'recorded') refuse('refused', 'Choose an active manual payment entry');
  if (payment.origin === 'online' || (payment.method !== 'unrecorded' && !MANUAL_PAYMENT_METHODS.some(method => method === payment.method))) {
    refuse('refused', 'Provider or receipt-owned money cannot be corrected as a manual payment');
  }
  const money = appointmentMoney(a);
  if (input.action === 'cancel') {
    if (payment.refunded > 0 || money.refunded > 0 || data.refunds.length || a.refundedAt !== undefined) refuse('refused', 'Refunded money cannot be cancelled as unreceived');
    await assertNotOnOpenOrder(ctx, { appointmentId: a._id }, 'This appointment');
    if (serviceCheckoutExpiresAt(a) > Date.now()) refuse('refused', 'Wait for the online checkout to finish or expire before correcting this payment');
    const remaining = money.gross - payment.amount;
    const otherPayments = data.payments.filter(entry => entry.status === 'recorded' && entry._id !== payment._id);
    const depositLeft = otherPayments.reduce((sum, entry) => sum + (entry.kind === 'deposit' ? entry.amount : 0), 0);
    if (remaining !== 0 && !(a.rangeOffer && payment.kind === 'balance' && remaining === depositLeft)) {
      refuse('refused', 'Other payments need review before reversing this entry');
    }
    const now = Date.now();
    const reopenedOffer = payment.kind === 'deposit' && a.status !== 'cancelled' && a.status !== 'no_show' ? a.rangeOffer : undefined;
    await ctx.db.patch(payment._id, { status: 'cancelled', cancelledAt: now, cancelledBy: actor, cancelReason: reason });
    await write(ctx, a, {
      paymentStatus: 'unpaid', amountPaid: remaining, amountRefunded: 0, paidAt: undefined, paidBy: undefined,
      ...(a.rangeOffer ? { receiptNumber: undefined, receiptVatShare: undefined } : {}),
      ...(payment.kind === 'deposit' ? { depositPaidAt: undefined } : {}),
      ...(reopenedOffer ? { rangeReview: undefined, rangeFinal: undefined, price: reopenedOffer.minimum, holdExpiresAt: now + APPOINTMENT_HOLD_MS } : {}),
    }, actor, reason, now);
    if (reopenedOffer && a.status === 'booked') {
      await ctx.scheduler.runAt(now + APPOINTMENT_HOLD_MS, internal.services.maintenance.expireAppointmentHold, { appointmentId: a._id });
    }
  } else {
    const effectiveAt = effectiveTime(input.effectiveAt ?? payment.effectiveAt);
    await ctx.db.patch(payment._id, { method: input.method ?? payment.method, effectiveAt, amendedAt: Date.now(), amendedBy: actor });
    await write(ctx, a, { ...(payment.kind === 'deposit' ? { depositPaidAt: effectiveAt } : { paidAt: effectiveAt }) }, actor, reason, effectiveAt, [{ field: 'method', from: payment.method, to: input.method ?? payment.method }, { field: 'paymentId', from: null, to: payment._id }]);
  }
  await ctx.db.insert('appointmentPaymentCorrections', { appointmentId: a._id, paymentId: input.paymentId, idempotencyKey: key, requestFingerprint, actor, recordedAt: Date.now(), reason });
  await keepEntryCorrection(ctx, payment, actor, reason);
  return { replayed: false };
}
