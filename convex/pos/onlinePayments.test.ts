// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it, vi } from 'vitest';
import type { Doc, Id } from '../_generated/dataModel';
import { api, internal } from '../_generated/api';
import schema from '../schema';
import { resortTodayIso } from '../shared/time';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { holdForTransferCheck } from '../testing/transferCheck.test-support';
import {
  closeOnlineAttemptUnpaid, markOrderTransferSent, orderPayChoices, reserveOnlineAttempt, startOrderTransfer, type GuestPayChoice,
} from './private/onlinePayment';
import { finishPaidOrder, type PaymentActor } from './private/finalizeOrderPayment';

const modules = import.meta.glob('/convex/**/*.ts');
const CARD: GuestPayChoice = { method: 'card', providerId: 'stripe', mode: 'hosted' };
const GIFT = { kind: 'gift' as const, offerVersion: 1, giftOrderKey: 'gift-order-1' };
const STRIPE: PaymentActor = { kind: 'gateway', providerId: 'stripe', attemptKey: 'guest-attempt-1' };

async function fixture({ on = true } = {}) {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner', name: 'Desk Owner' });
  const { orderId } = await owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Sunset dinner', price: 60000 } });
  await setSwitch(t, on);
  return { t, owner, orderId };
}

type T = Awaited<ReturnType<typeof fixture>>['t'];

async function setSwitch(t: T, guestOrderPay: boolean) {
  await t.run(async ctx => {
    const row = await ctx.db.query('siteSettings').withIndex('by_key', q => q.eq('key', 'default')).unique();
    const guestPaymentConfig = { revision: 1, guestOrderPay, updatedAt: 1, updatedByEmail: 'owner@example.com' };
    if (row) await ctx.db.patch(row._id, { guestPaymentConfig });
    else await ctx.db.insert('siteSettings', { key: 'default', guestPaymentConfig, updatedAt: 1, updatedByEmail: 'owner@example.com' });
  });
}

const reserve = (t: T, orderId: Id<'orders'>, overrides: Partial<Parameters<typeof reserveOnlineAttempt>[1]> = {}) =>
  t.run(ctx => reserveOnlineAttempt(ctx, {
    orderId, attemptKey: 'guest-attempt-1', choice: CARD, saleOrigin: 'guest_web', locale: 'th', source: GIFT,
    holdUntil: Date.now() + 30 * 60_000, ...overrides,
  }));

const finish = (t: T, orderId: Id<'orders'>, overrides: Partial<Parameters<typeof finishPaidOrder>[1]> = {}) =>
  t.run(ctx => finishPaidOrder(ctx, {
    orderId, claimKey: 'guest-attempt-1', source: GIFT, actor: STRIPE, amountMinor: 60000, currency: 'THB',
    collectedAt: Date.now(), capture: { providerObjectId: 'cs_1', providerCaptureId: 'pi_1' }, ...overrides,
  }));

it('admits only with the switch on, freezes the server amount and keeps one claim per bill', async () => {
  const { t, orderId } = await fixture({ on: false });
  await expect(reserve(t, orderId)).rejects.toThrow(/switched off/);
  await setSwitch(t, true);
  const { attempt, replayed } = await reserve(t, orderId, { locale: 'xx' });
  expect(replayed).toBe(false);
  expect(attempt).toMatchObject({ state: 'reserved', guestLocale: 'en', quote: { amountMinor: 60000, currency: 'THB' } });
  const order = await t.run(ctx => ctx.db.get(orderId));
  expect(order).toMatchObject({ activeOnlineAttemptId: attempt._id, saleOrigin: 'guest_web', guestLocale: 'en', guestSource: GIFT });
  await expect(reserve(t, orderId, { attemptKey: 'guest-attempt-2' })).rejects.toThrow(/already in progress/);
  // Off stops new attempts only: the started one still replays and finishes.
  await setSwitch(t, false);
  await expect(reserve(t, orderId)).resolves.toMatchObject({ replayed: true, attempt: { _id: attempt._id } });
  await expect(reserve(t, orderId, { choice: { method: 'promptpay', providerId: 'stripe', mode: 'hosted' } })).rejects.toThrow(/key was already used/);
  await expect(finish(t, orderId)).resolves.toEqual({ kind: 'settled', receiptNumber: 1, replayed: false });
});

it('locks the bill against staff edits, direct settlement and discard while a guest pays', async () => {
  const { t, owner, orderId } = await fixture();
  await reserve(t, orderId);
  const order = (await t.run(ctx => ctx.db.get(orderId)))!;
  await expect(owner.mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Cake', price: 1000 } }))
    .rejects.toThrow(/paying this bill online/);
  await expect(owner.mutation(api.pos.commands.settleOrder.settleOrder, {
    orderId, idempotencyKey: 'desk-settle-1', expectedRevision: order.revision, expectedDue: 60000, tenders: [{ method: 'cash', amount: 60000 }],
  })).rejects.toThrow(/paying this bill online/);
  await expect(owner.mutation(api.pos.commands.discardOrder.discardOrder, { orderId, reason: 'Guest left', expectedRevision: order.revision, idempotencyKey: 'discard-online-1' }))
    .rejects.toThrow(/paying this bill online/);
  expect(await t.run(ctx => ctx.db.get(orderId))).toMatchObject({ status: 'draft', revision: order.revision, total: 60000 });
});

it('refuses stay charges and goods until their own pay rules land', async () => {
  const { t, orderId } = await fixture();
  await t.run(async ctx => {
    const line = (await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', orderId)).first())!;
    const { _id, _creationTime, ...fields } = line;
    void _id; void _creationTime;
    await ctx.db.insert('orderLines', { ...fields, kind: 'room', name: 'Villa night' });
  });
  await expect(reserve(t, orderId)).rejects.toThrow(/stay on its own pay page/);
  expect(await t.run(ctx => ctx.db.query('onlinePaymentAttempts').first())).toBeNull();
  expect((await t.run(ctx => ctx.db.get(orderId)))?.activeOnlineAttemptId).toBeUndefined();
});

it('posts a gateway capture once with its provenance and outbox, and replays later events', async () => {
  const { t, orderId } = await fixture();
  const { attempt } = await reserve(t, orderId);
  await expect(finish(t, orderId, { actor: { ...STRIPE, providerId: 'beam' } })).rejects.toThrow(/cannot be finished from here/);
  await expect(finish(t, orderId, { source: { kind: 'desk_bill' } })).rejects.toThrow(/another sale/);
  await expect(finish(t, orderId)).resolves.toEqual({ kind: 'settled', receiptNumber: 1, replayed: false });
  await expect(finish(t, orderId)).resolves.toEqual({ kind: 'settled', receiptNumber: 1, replayed: true });
  const state = await t.run(async ctx => ({
    order: await ctx.db.get(orderId),
    attempt: await ctx.db.get(attempt._id),
    payments: await ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', orderId)).collect(),
    events: await ctx.db.query('paidOrderEvents').withIndex('by_orderId', q => q.eq('orderId', orderId)).collect(),
  }));
  expect(state.order).toMatchObject({ status: 'paid', receiptNumber: 1, settleKey: 'guest-attempt-1', paidBy: 'system:stripe', due: 0 });
  expect(state.order?.activeOnlineAttemptId).toBeUndefined();
  expect(state.attempt).toMatchObject({ state: 'captured', receiptNumber: 1, providerCaptureId: 'pi_1' });
  expect(state.payments).toMatchObject([{ method: 'card', amount: 60000, provider: { providerId: 'stripe', attemptKey: 'guest-attempt-1', providerCaptureId: 'pi_1' } }]);
  expect(state.events).toMatchObject([{ settlementKey: 'guest-attempt-1', workKind: 'item', receiptNumber: 1, saleOrigin: 'guest_web', state: 'pending' }]);
  // A second debit on the same attempt (a reused QR) is never posted twice: it becomes one refund.
  const extra = { capture: { providerObjectId: 'cs_1', providerCaptureId: 'pi_2' } };
  await expect(finish(t, orderId, extra)).resolves.toEqual({ kind: 'refund_required', settlementKey: 'guest-attempt-1', reason: 'duplicate_capture' });
  await expect(finish(t, orderId, extra)).resolves.toMatchObject({ kind: 'refund_required', reason: 'duplicate_capture' });
  expect(await t.run(ctx => ctx.db.query('onlineRefunds').collect())).toMatchObject([{ providerCaptureId: 'pi_2', amountMinor: 60000 }]);
  expect(await t.run(ctx => ctx.db.get(attempt._id))).toMatchObject({ state: 'captured', providerCaptureId: 'pi_1' });
  expect(await t.run(ctx => ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', orderId)).collect())).toHaveLength(1);
});

it('turns money the bill cannot take into exactly one refund and frees the bill', async () => {
  const { t, owner, orderId } = await fixture();
  await reserve(t, orderId);
  const short = { amountMinor: 59000 };
  await expect(finish(t, orderId, short)).resolves.toEqual({ kind: 'refund_required', settlementKey: 'guest-attempt-1', reason: 'amount_mismatch' });
  await expect(finish(t, orderId, short)).resolves.toMatchObject({ kind: 'refund_required', reason: 'amount_mismatch' });
  const refunds = await t.run(ctx => ctx.db.query('onlineRefunds').collect());
  expect(refunds).toMatchObject([{ amountMinor: 59000, state: 'requested', providerCaptureId: 'pi_1', reason: 'amount_mismatch' }]);
  expect(await t.run(ctx => ctx.db.get(orderId))).toMatchObject({ status: 'draft' });
  // The bill is free again for the desk.
  await expect(owner.mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Cake', price: 1000 } })).resolves.toBeTruthy();
});

it('completes late money on an unchanged bill and refunds it once the bill changed', async () => {
  const { t, orderId } = await fixture();
  await reserve(t, orderId);
  await expect(t.run(ctx => closeOnlineAttemptUnpaid(ctx, 'guest-attempt-1', 'hold_ended'))).resolves.toBe(true);
  expect((await t.run(ctx => ctx.db.get(orderId)))?.activeOnlineAttemptId).toBeUndefined();
  await expect(finish(t, orderId)).resolves.toMatchObject({ kind: 'settled', replayed: false });

  const second = await fixture();
  await reserve(second.t, second.orderId);
  await second.t.run(ctx => closeOnlineAttemptUnpaid(ctx, 'guest-attempt-1', 'hold_ended'));
  await second.owner.mutation(api.pos.commands.addItem.addItem, { orderId: second.orderId, item: { kind: 'extra', name: 'Cake', price: 1000 } });
  await expect(finish(second.t, second.orderId)).resolves.toMatchObject({ kind: 'refund_required', reason: 'order_changed' });
  expect(await second.t.run(ctx => ctx.db.query('onlineRefunds').collect())).toHaveLength(1);
});

/** A staff transfer check (on a stay, as W1a holds them). */
async function transferCheck(t: T) {
  return await t.run(async ctx => {
    const propertyId = await ctx.db.insert('properties', {
      slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 30000, currency: 'THB', maxGuests: 4,
      bedrooms: 2, bathrooms: 2, area: 100, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
    });
    const bookingId = await ctx.db.insert('bookings', {
      propertyId, guestName: 'Guest', guestPhone: '0812345678', guestPhoneDigits: '0812345678', checkIn: '2026-11-01', checkOut: '2026-11-03',
      guests: 2, nights: 2, subtotal: 60000, discountAmount: 0, total: 60000, amountPaid: 0, amountRefunded: 0,
      currency: 'THB', paymentStatus: 'pending', confirmationCode: 'STAY', accessToken: 'test-only', status: 'confirmed', createdAt: Date.now(),
    });
    return await holdForTransferCheck(ctx, bookingId);
  });
}

it('finishes a guest transfer only through staff confirmation of its check, as a transfer tender', async () => {
  const { t, orderId } = await fixture();
  const checkId = await transferCheck(t);
  await reserve(t, orderId, { choice: { method: 'transfer', providerId: null, mode: 'hosted' } });
  await expect(finish(t, orderId)).rejects.toThrow(/cannot be finished from here/);
  const checker: PaymentActor = { kind: 'transfer_checker', tokenIdentifier: 'owner', email: 'owner@example.com', checkId };
  await expect(finish(t, orderId, { actor: checker, capture: undefined })).resolves.toMatchObject({ kind: 'settled', receiptNumber: 1 });
  const [payment] = await t.run(ctx => ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', orderId)).collect());
  expect(payment).toMatchObject({ method: 'transfer', createdBy: 'owner@example.com', provider: { providerId: 'transfer', transferCheckId: checkId } });
});

const addOrder = async (owner: Awaited<ReturnType<typeof fixture>>['owner'], name = 'Spa lunch') =>
  (await owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name, price: 60000 } })).orderId;
const gatewayFor = (attemptKey: string, providerId = 'stripe'): PaymentActor => ({ kind: 'gateway', providerId, attemptKey });

it('replays a capture id only on the order it paid, within its own provider', async () => {
  const { t, owner, orderId } = await fixture();
  await reserve(t, orderId);
  await expect(finish(t, orderId, { capture: { providerCaptureId: 'pi_shared' } })).resolves.toMatchObject({ kind: 'settled', receiptNumber: 1 });
  // The same Stripe capture reported for another bill is refused, not settled with the first bill's receipt.
  const other = await addOrder(owner);
  await reserve(t, other, { attemptKey: 'guest-attempt-B' });
  await expect(finish(t, other, { claimKey: 'guest-attempt-B', actor: gatewayFor('guest-attempt-B'), capture: { providerCaptureId: 'pi_shared' } }))
    .rejects.toThrow(/already recorded on another order/);
  const locked = (await t.run(ctx => ctx.db.get(other)))!;
  expect(locked).toMatchObject({ status: 'draft' });
  expect(locked.receiptNumber).toBeUndefined();
  expect(locked.activeOnlineAttemptId).toBeDefined();
  // Capture ids are each provider's own: the same text from Beam is a different payment.
  const beam = await addOrder(owner, 'Boat trip');
  await reserve(t, beam, { attemptKey: 'guest-attempt-C', choice: { method: 'card', providerId: 'beam', mode: 'hosted' } });
  await expect(finish(t, beam, { claimKey: 'guest-attempt-C', actor: gatewayFor('guest-attempt-C', 'beam'), capture: { providerCaptureId: 'pi_shared' } }))
    .resolves.toEqual({ kind: 'settled', receiptNumber: 2, replayed: false });
});

it('refuses a cashier approval request on a bill a guest is paying, so the payment is not refunded', async () => {
  const { t, orderId } = await fixture();
  await t.run(async ctx => ctx.db.insert('staffGrants', {
    branchIds: [await seedTestBranch(ctx)], role: 'cashier', email: 'cashier@example.com', tokenIdentifier: 'cashier',
    createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
  }));
  const cashier = t.withIdentity({ email: 'cashier@example.com', emailVerified: true, tokenIdentifier: 'cashier' });
  await reserve(t, orderId);
  await expect(cashier.mutation(api.pos.staffApprovals.create, {
    orderId, payload: { kind: 'customPrice', action: 'addCustomItem', name: 'Water', price: 5000 }, reason: 'Add water',
  })).rejects.toThrow(/paying this bill online/);
  expect(await t.run(ctx => ctx.db.query('staffApprovalRequests').first())).toBeNull();
  await expect(finish(t, orderId)).resolves.toMatchObject({ kind: 'settled', replayed: false });
});

/** Turns the fixture's row into an unpaid massage visit, as attaching one would (same price). */
async function asVisit(t: T, orderId: Id<'orders'>, visit: Partial<Doc<'appointments'>> = {}) {
  return await t.run(async ctx => {
    const now = Date.now();
    const staffId = await ctx.db.insert('staff', { name: 'Nok', role: 'Therapist', color: '#abc', workingHours: [], breaks: [], status: 'active', createdAt: now, updatedAt: now });
    const serviceId = await ctx.db.insert('services', {
      slug: 'massage', name: 'Massage', description: '', category: 'Spa', durationMin: 60, bufferMin: 0,
      price: 60000, currency: 'THB', staffIds: [staffId], status: 'active', createdAt: now, updatedAt: now,
    });
    const appointmentId = await ctx.db.insert('appointments', {
      serviceId, staffId, guestName: 'Guest', guestPhone: '', guestPhoneDigits: '', status: 'booked', paymentStatus: 'unpaid',
      serviceNameSnapshot: 'Massage', staffNameSnapshot: 'Nok', start: now, end: now + 3_600_000, blockedUntil: now + 3_600_000,
      source: 'admin', price: 60000, currency: 'THB', confirmationCode: 'VISIT-1', accessToken: 'test-only', createdAt: now, amountPaid: 0, amountRefunded: 0, ...visit,
    });
    const line = (await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', orderId)).first())!;
    await ctx.db.patch(line._id, { kind: 'appointment', appointmentId, staffId, serviceId, startAt: now, durationMin: 60, name: 'Massage', unitPrice: 60000, catalogUnitPrice: 60000 });
    return { appointmentId, serviceId, lineId: line._id };
  });
}

const holdReturn = (t: T, orderId: Id<'orders'>, appointmentId: Id<'appointments'>) => t.run(async ctx => {
  const returnId = await ctx.db.insert('orderReturns', {
    orderId, key: 'return-1', fingerprint: 'f', parts: [], effectsApplied: [], claims: [], voucherCredits: [],
    status: 'authorized', operator: 'owner', tillId: 'till', operatorRevision: 0, reason: 'Guest returned', createdAt: Date.now(),
  });
  await ctx.db.patch(appointmentId, { pendingReturn: { returnId, remaining: 60000 } });
});

it('refuses a visit with a return in progress at admission, and refunds instead of failing after capture', async () => {
  const { t, orderId } = await fixture();
  const { appointmentId } = await asVisit(t, orderId);
  await holdReturn(t, orderId, appointmentId);
  await expect(reserve(t, orderId)).rejects.toThrow(/Return in progress/);
  await t.run(ctx => ctx.db.patch(appointmentId, { pendingReturn: undefined }));
  await reserve(t, orderId);
  // The return starts after the guest was admitted: the captured money becomes one refund and the bill is freed.
  await holdReturn(t, orderId, appointmentId);
  await expect(finish(t, orderId)).resolves.toEqual({ kind: 'refund_required', settlementKey: 'guest-attempt-1', reason: 'order_changed' });
  expect(await t.run(ctx => ctx.db.query('onlineRefunds').collect())).toMatchObject([{ reason: 'order_changed', amountMinor: 60000 }]);
  const order = (await t.run(ctx => ctx.db.get(orderId)))!;
  expect(order.status).toBe('draft');
  expect(order.activeOnlineAttemptId).toBeUndefined();
  expect(await t.run(ctx => ctx.db.get(appointmentId))).toMatchObject({ paymentStatus: 'unpaid' });
});

it('refuses a walk-in service that switched to ranged pricing, before and after admission', async () => {
  const { t, orderId } = await fixture();
  const { serviceId, lineId } = await asVisit(t, orderId);
  await t.run(ctx => ctx.db.patch(lineId, { kind: 'service', appointmentId: undefined, staffId: undefined, startAt: undefined }));
  await reserve(t, orderId);
  const ranged = () => t.run(ctx => ctx.db.patch(serviceId, {
    options: [{ durationMin: 60, price: 60000, rangedPrice: { minimum: 50000, maximum: 70000, deposit: 10000, conditions: 'Reviewed with the guest' } }],
  }));
  await ranged();
  await expect(finish(t, orderId)).resolves.toMatchObject({ kind: 'refund_required', reason: 'order_changed' });
  expect(await t.run(ctx => ctx.db.query('orderPayments').collect())).toHaveLength(0);
  await expect(reserve(t, orderId, { attemptKey: 'guest-attempt-2' })).rejects.toThrow(/now uses ranged pricing/);
});

it('refuses a payer merged away, before and after admission', async () => {
  const { t, owner, orderId } = await fixture();
  const customerId = await t.run(ctx => ctx.db.insert('customers', { name: 'Guest', email: 'g@example.com', emailNormalized: 'g@example.com', revision: 0, createdBy: 'owner', createdAt: 1, updatedAt: 1 }));
  await owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId });
  await reserve(t, orderId);
  const mergeAway = () => t.run(async ctx => {
    const into = await ctx.db.insert('customers', { name: 'Kept', email: 'k@example.com', emailNormalized: 'k@example.com', revision: 0, createdBy: 'owner', createdAt: 1, updatedAt: 1 });
    await ctx.db.patch(customerId, { mergedInto: into });
  });
  await mergeAway();
  await expect(finish(t, orderId)).resolves.toMatchObject({ kind: 'refund_required', reason: 'order_changed' });
  await expect(reserve(t, orderId, { attemptKey: 'guest-attempt-2' })).rejects.toThrow(/being updated/);
});

it('lets only the first transfer check that finished a transfer replay it', async () => {
  const { t, orderId } = await fixture();
  const checkA = await transferCheck(t);
  const checkB = await t.run(async ctx => {
    const { _id, _creationTime, ...check } = (await ctx.db.get(checkA))!;
    void _id; void _creationTime;
    return await ctx.db.insert('guestTransferChecks', { ...check, attemptKey: 'another-check' });
  });
  await reserve(t, orderId, { choice: { method: 'transfer', providerId: null, mode: 'hosted' } });
  const checker = (checkId: Id<'guestTransferChecks'>): PaymentActor => ({ kind: 'transfer_checker', tokenIdentifier: 'owner', email: 'owner@example.com', checkId });
  await expect(finish(t, orderId, { actor: checker(checkA), capture: undefined })).resolves.toEqual({ kind: 'settled', receiptNumber: 1, replayed: false });
  expect(await t.run(ctx => ctx.db.query('onlinePaymentAttempts').first())).toMatchObject({ transferCheckId: checkA });
  await expect(finish(t, orderId, { actor: checker(checkB), capture: undefined })).rejects.toThrow(/cannot be finished from here/);
  await expect(finish(t, orderId, { actor: checker(checkA), capture: undefined })).resolves.toEqual({ kind: 'settled', receiptNumber: 1, replayed: true });
});

it('refuses a reused payment key for another mode, origin or source', async () => {
  const { t, orderId } = await fixture();
  await reserve(t, orderId);
  await expect(reserve(t, orderId, { choice: { ...CARD, mode: 'desk_display' } })).rejects.toThrow(/key was already used/);
  await expect(reserve(t, orderId, { saleOrigin: 'guest_chat' })).rejects.toThrow(/key was already used/);
  await expect(reserve(t, orderId, { source: { kind: 'desk_bill' } })).rejects.toThrow(/key was already used/);
  await expect(reserve(t, orderId, { source: { ...GIFT, giftOrderKey: 'gift-order-2' } })).rejects.toThrow(/key was already used/);
  await expect(reserve(t, orderId)).resolves.toMatchObject({ replayed: true });
});

it('refuses a payment time that is not a real timestamp', async () => {
  const { t, orderId } = await fixture();
  await reserve(t, orderId);
  for (const collectedAt of [Number.NaN, 1.5, 0, -1]) await expect(finish(t, orderId, { collectedAt })).rejects.toThrow(/Invalid payment time|Invalid effective date/);
  expect(await t.run(ctx => ctx.db.get(orderId))).toMatchObject({ status: 'draft' });
  // A provider clock ahead of ours is recorded as now.
  await expect(finish(t, orderId, { collectedAt: Date.now() + 86_400_000 })).resolves.toMatchObject({ kind: 'settled' });
  const order = (await t.run(ctx => ctx.db.get(orderId)))!;
  expect(order.paymentEffectiveAt).toBeLessThanOrEqual(Date.now());
});

it('shows a bill a guest is paying as a payment to check, not one to chase', async () => {
  const { t, owner, orderId } = await fixture();
  const customerId = await t.run(ctx => ctx.db.insert('customers', { name: 'Guest', email: 'g@example.com', emailNormalized: 'g@example.com', revision: 0, createdBy: 'owner', createdAt: 1, updatedAt: 1 }));
  await owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId });
  const unpaid = () => owner.query(api.pos.customerHistory.customerUnpaid, { customerId, today: resortTodayIso() });
  expect(await unpaid()).toMatchObject({ total: 60000, bills: [{ state: 'due' }] });
  await reserve(t, orderId);
  expect(await unpaid()).toMatchObject({ total: 0, checkPayment: 1, bills: [{ state: 'checkPayment' }] });
  expect(await t.run(ctx => ctx.db.query('customerChase').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique())).toMatchObject({ stale: true });
  await t.run(ctx => closeOnlineAttemptUnpaid(ctx, 'guest-attempt-1', 'hold_ended'));
  expect(await unpaid()).toMatchObject({ total: 60000, bills: [{ state: 'due' }] });
});

it('refuses an oversized bill or a row in another currency instead of quoting part of it', async () => {
  const { t, orderId } = await fixture();
  const copyLine = (count: number, patch: Partial<Doc<'orderLines'>> = {}) => t.run(async ctx => {
    const { _id, _creationTime, ...line } = (await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', orderId)).first())!;
    void _id; void _creationTime;
    for (let i = 0; i < count; i++) await ctx.db.insert('orderLines', { ...line, ...patch });
  });
  await copyLine(1, { currency: 'USD' });
  await expect(reserve(t, orderId)).rejects.toThrow(/only be paid at the front desk/);
  await t.run(async ctx => {
    const usd = (await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', orderId)).collect()).find(line => line.currency === 'USD')!;
    await ctx.db.delete(usd._id);
  });
  await copyLine(100);
  await expect(reserve(t, orderId)).rejects.toThrow(/only be paid at the front desk/);
  expect(await t.run(ctx => ctx.db.query('onlinePaymentAttempts').first())).toBeNull();
});

const ACCOUNT = { bankName: 'Kasikornbank', accountName: 'Resort Co., Ltd.', accountNumber: '123-4-56789-0', promptPayId: '0105555123450' };

/** A bill with a payer, guest bank transfer set up, and the guest online pay switch on. */
async function transferFixture() {
  const f = await fixture();
  await f.t.run(async ctx => {
    await seedTestBranch(ctx);
    const customerId = await ctx.db.insert('customers', {
      name: 'Mia', email: 'mia@example.com', emailNormalized: 'mia@example.com', phoneDigits: '0812345678', revision: 0, createdBy: 'owner', createdAt: 1, updatedAt: 1,
    });
    await ctx.db.patch(f.orderId, { customerId });
  });
  const { revision } = await f.owner.query(api.settings.guestPayments.get, {});
  await f.owner.mutation(api.settings.guestPayments.update, { expectedRevision: revision, transferAccount: ACCOUNT, stayGuestTransfer: true });
  const choices = async () => await f.t.run(async ctx => orderPayChoices(ctx, (await ctx.db.get(f.orderId))!, 60000));
  const begin = (attemptKey = 'guest-transfer-1') => f.t.run(ctx => startOrderTransfer(ctx, { orderId: f.orderId, attemptKey, saleOrigin: 'guest_web', locale: 'th', source: GIFT }));
  const sent = (attemptKey = 'guest-transfer-1') => f.t.run(ctx => markOrderTransferSent(ctx, attemptKey));
  const check = (checkId: Id<'guestTransferChecks'>) => f.t.run(ctx => ctx.db.get(checkId)).then(row => row!);
  return { ...f, choices, begin, sent, check };
}

it('offers a bill\'s transfer only with both switches on and a payer, and posts it through staff "Money found" once', async () => {
  vi.useFakeTimers();
  try {
    const f = await transferFixture();
    expect(await f.choices()).toEqual([{ method: 'transfer', providerId: null, mode: 'embedded' }]);
    const orderPay = (guestOrderPay: boolean) => f.t.run(async ctx => {
      const row = (await ctx.db.query('siteSettings').withIndex('by_key', q => q.eq('key', 'default')).unique())!;
      await ctx.db.patch(row._id, { guestPaymentConfig: { ...row.guestPaymentConfig!, guestOrderPay } });
    });
    await orderPay(false);
    expect(await f.choices()).toEqual([]);
    await expect(f.begin()).rejects.toThrow(/switched off/);
    await orderPay(true);

    const view = await f.begin();
    expect(view).toMatchObject({ amountMinor: 60000, currency: 'THB', state: 'reserved' });
    await expect(f.begin()).resolves.toMatchObject({ checkId: view.checkId, reference: view.reference });
    const reserved = await f.check(view.checkId);
    expect(reserved).toMatchObject({ orderId: f.orderId, attemptKey: 'guest-transfer-1', amountMinor: 60000, state: 'reserved' });
    expect(reserved.bookingId).toBeUndefined();
    const confirm = (extra: Record<string, unknown> = {}) => f.owner.mutation(api.pos.commands.settleOrder.settleTransferCheck, {
      checkId: view.checkId, expectedBookingRevision: reserved.bookingRevision, amountMinor: 60000, creditReference: 'FT 2612-0105-0001', receivedAt: Date.now(), ...extra,
    });
    await expect(confirm()).rejects.toThrow(/has not said this transfer was sent/);
    await expect(f.sent()).resolves.toMatchObject({ state: 'submitted' });
    await expect(confirm({ amountMinor: 59000 })).rejects.toThrow(/exact amount/);
    await expect(confirm({ expectedBookingRevision: reserved.bookingRevision + 1 })).rejects.toThrow(/bill changed/);
    await expect(confirm()).resolves.toMatchObject({ status: 'confirmed', orderId: f.orderId, receiptNumber: 1, replayed: false });
    await expect(confirm()).resolves.toMatchObject({ status: 'confirmed', receiptNumber: 1, replayed: true });
    expect(await f.t.run(ctx => ctx.db.get(f.orderId))).toMatchObject({ status: 'paid', due: 0 });
    expect(await f.t.run(ctx => ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', f.orderId)).collect()))
      .toMatchObject([{ method: 'transfer', amount: 60000, createdBy: 'owner@example.com', provider: { providerId: 'transfer', transferCheckId: view.checkId } }]);
    expect(await f.check(view.checkId)).toMatchObject({ state: 'confirmed', credit: { amountMinor: 60000 } });
  } finally {
    vi.useRealTimers();
  }
});

it('releases the bill when staff close its transfer check', async () => {
  vi.useFakeTimers();
  try {
    const f = await transferFixture();
    const view = await f.begin();
    await f.sent();
    await f.owner.mutation(api.bookings.transferChecks.release, { checkId: view.checkId, note: 'No money arrived' });
    expect(await f.check(view.checkId)).toMatchObject({ state: 'closed' });
    await f.t.mutation(internal.pos.onlinePayments.releaseClosedTransfer, { checkId: view.checkId });
    const attempt = await f.t.run(ctx => ctx.db.query('onlinePaymentAttempts').withIndex('by_attemptKey', q => q.eq('attemptKey', 'guest-transfer-1')).unique());
    expect(attempt).toMatchObject({ state: 'closed_unpaid' });
    expect(attempt?.closedReason).toMatch(/^transfer_/);
    expect((await f.t.run(ctx => ctx.db.get(f.orderId)))?.activeOnlineAttemptId).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});

it('keeps a bill\'s transfer on its own branch: another branch\'s bill is not offered it, and staff outside the bill\'s branch cannot settle or close it (MINOR-6)', async () => {
  vi.useFakeTimers();
  try {
    const f = await transferFixture();
    const { defaultBranch, otherBranch } = await f.t.run(async ctx => ({ defaultBranch: await seedTestBranch(ctx), otherBranch: await seedTestBranch(ctx, 'branch-b') }));
    await f.t.run(ctx => ctx.db.patch(f.orderId, { stockBranchId: otherBranch }));
    expect(await f.choices()).toEqual([]);
    await expect(f.begin()).rejects.toThrow(/not available for this bill/);

    await f.t.run(ctx => ctx.db.patch(f.orderId, { stockBranchId: defaultBranch }));
    const view = await f.begin();
    expect(await f.check(view.checkId)).toMatchObject({ branchId: defaultBranch });
    await f.sent();
    await f.owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'cashier@example.com', role: 'cashier', branchIds: [defaultBranch] });
    const cashier = f.t.withIdentity({ emailVerified: true, email: 'cashier@example.com', tokenIdentifier: 'cashier' });
    await cashier.mutation(api.auth.staffAccess.claimInvite, {});
    // The bill moved to a branch this cashier does not serve: its check is not theirs to settle or close.
    await f.t.run(ctx => ctx.db.patch(f.orderId, { stockBranchId: otherBranch }));
    const reserved = await f.check(view.checkId);
    const settle = (as: typeof cashier) => as.mutation(api.pos.commands.settleOrder.settleTransferCheck, {
      checkId: view.checkId, expectedBookingRevision: reserved.bookingRevision, amountMinor: 60000, creditReference: 'FT 2612-0105-0009', receivedAt: Date.now(),
    });
    await expect(settle(cashier)).rejects.toThrow(/not found/);
    await expect(cashier.mutation(api.bookings.transferChecks.release, { checkId: view.checkId })).rejects.toThrow(/not found/);
    expect(await f.check(view.checkId)).toMatchObject({ state: 'submitted' });
    await expect(settle(f.owner)).resolves.toMatchObject({ status: 'confirmed' });
  } finally {
    vi.useRealTimers();
  }
});
