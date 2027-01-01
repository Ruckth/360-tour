// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it, vi } from 'vitest';
import type { Doc, Id } from '../_generated/dataModel';
import { api, internal } from '../_generated/api';
import schema from '../schema';
import { resortTodayIso } from '../shared/time';
import { insertFixture } from '../testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { holdForTransferCheck } from '../testing/transferCheck.test-support';
import {
  closeOnlineAttemptUnpaid, markOrderTransferSent, orderPayChoices, reserveOnlineAttempt, startOrderTransfer, type GuestPayChoice,
} from './private/onlinePayment';
import { finishPaidOrder, type PaymentActor } from './private/finalizeOrderPayment';
import { issueGuestPayGrant, payTokenHash } from './guestPay';
import { takePayment } from '../testing/takePayment.test-support';

// Guests are offered card here; who is offered it is guestCard.test.ts.
vi.mock('../bookings/payments/config', async original => ({ ...await original<typeof import('../bookings/payments/config')>(), cardOfferedTo: async () => true }));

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
  await expect(takePayment(owner, {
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

/** A product row as the till adds it; guests' online and transfer payments never take one. */
const addProductRow = (t: T, orderId: Id<'orders'>) => t.run(async ctx => {
  const line = (await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', orderId)).first())!;
  const { _id, _creationTime, ...fields } = line;
  void _id; void _creationTime;
  await ctx.db.insert('orderLines', { ...fields, kind: 'product', name: 'Straw beach hat' });
});

it('never sells goods through a guest payment: refused before money, refunded after, no stock written', async () => {
  const before = await fixture();
  await addProductRow(before.t, before.orderId);
  await expect(reserve(before.t, before.orderId)).rejects.toMatchObject({ data: { code: 'item_not_online' } });
  await expect(reserve(before.t, before.orderId, { choice: { method: 'transfer', providerId: null, mode: 'hosted' } }))
    .rejects.toMatchObject({ data: { code: 'item_not_online' } });

  // A product row that reached the bill after admission: the captured money is refunded, never posted.
  const after = await fixture();
  await reserve(after.t, after.orderId);
  await addProductRow(after.t, after.orderId);
  await expect(finish(after.t, after.orderId)).resolves.toMatchObject({ kind: 'refund_required', reason: 'order_changed' });
  expect(await after.t.run(async ctx => ({
    movements: await ctx.db.query('stockMovements').collect(), exceptions: await ctx.db.query('stockExceptions').collect(),
  }))).toEqual({ movements: [], exceptions: [] });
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
    events: await ctx.db.query('paidOrderEvents').filter(q => q.eq(q.field('orderId'), orderId)).collect(),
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

it('refunds late money on a bill the till is taking payment for, and leaves that payment alone', async () => {
  const { t, owner, orderId } = await fixture();
  await reserve(t, orderId);
  await t.run(ctx => closeOnlineAttemptUnpaid(ctx, 'guest-attempt-1', 'hold_ended'));
  const deviceKey = 'late-money-payment-device-01';
  const { tillId } = await owner.mutation(api.commerce.tills.acknowledge, { deviceKey });
  const order = (await t.run(ctx => ctx.db.get(orderId)))!;
  await expect(owner.mutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, {
    orderId, tillId, tabKey: 'late-money-tab-position', load: { tillId, deviceKey }, clientKey: 'late-money-till-payment', expectedRevision: order.revision, expectedDue: order.due,
    businessDate: resortTodayIso(), customers: [], vouchers: [], legs: [{ key: 'card', method: 'card', amount: order.due }],
  })).resolves.toMatchObject({ status: 'ready' });
  const { activeAttemptId } = (await t.run(ctx => ctx.db.get(orderId)))!;
  expect(activeAttemptId).toBeDefined();

  await expect(finish(t, orderId)).resolves.toMatchObject({ kind: 'refund_required', reason: 'till_payment' });
  expect(await t.run(ctx => ctx.db.query('onlineRefunds').collect())).toMatchObject([{ reason: 'till_payment', amountMinor: 60000 }]);
  expect(await t.run(ctx => ctx.db.get(orderId))).toMatchObject({ status: 'draft', activeAttemptId });
  expect(await t.run(ctx => ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', orderId)).collect())).toEqual([]);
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

// --- W1b-3: private guest pay page grants, low-information projection, switch-off drain, provider return & fallback ---

async function payPageFixture() {
  const f = await transferFixture();
  await f.t.run(async ctx => {
    const order = (await ctx.db.get(f.orderId))!;
    if (order.customerId) await ctx.db.patch(order.customerId, { name: 'Maya Chen' });
  });
  const setPayPages = async (guestPayPages: boolean) => {
    const { revision } = await f.owner.query(api.settings.guestPayments.get, {});
    await f.owner.mutation(api.settings.guestPayments.update, { expectedRevision: revision, guestPayPages });
  };
  await setPayPages(true);
  const issue = (orderId = f.orderId, expiresAt?: number) =>
    f.t.run(ctx => issueGuestPayGrant(ctx, { orderId, saleOrigin: 'guest_web', source: GIFT, actor: 'system:test', expiresAt }));
  return { ...f, setPayPages, issue };
}

it('W1b-3: gates pay grants behind guestPayPages, fails closed on invalid/revoked/expired tokens, and returns low-information pay-only view', async () => {
  const f = await payPageFixture();
  await f.setPayPages(false);
  expect(await f.issue()).toBeNull();

  await f.setPayPages(true);
  const first = (await f.issue())!;
  expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  // Raw secret is never stored in guestPayGrants; only its hash is persisted.
  const stored = await f.t.run(ctx => ctx.db.get(first.grantId));
  expect(stored?.tokenHash).toBeTruthy();
  expect(stored?.tokenHash).not.toBe(first.token);

  // Reissuing replaces the previous bill_pay grant in the same transaction.
  const second = (await f.issue())!;
  expect(second.version).toBe(2);
  expect(await f.t.query(api.pos.guestPay.view, { token: first.token })).toEqual({ state: 'unavailable' });
  expect(await f.t.query(api.pos.guestPay.view, { token: 'malformed-token' })).toEqual({ state: 'unavailable' });
  expect(await f.t.query(api.pos.guestPay.view, { token: 'A'.repeat(43) })).toEqual({ state: 'unavailable' });

  const view = await f.t.query(api.pos.guestPay.view, { token: second.token, locale: 'th' });
  expect(view.state).toBe('ok');
  if (view.state !== 'ok') throw new Error('expected ok view');
  expect(view).toMatchObject({
    scope: 'bill_pay',
    dueMinor: 60000,
    currency: 'THB',
    locale: 'th',
    payerFirstName: 'Maya',
    phase: 'ready',
    choices: [{ method: 'transfer', providerId: null, mode: 'embedded' }],
  });
  expect(view.lines).toEqual([{ key: 'line-0', kind: 'extra', label: 'Sunset dinner', qty: 1, amountMinor: 60000 }]);
  // Payer/contact restricted: no full name, email, phone, orderId, or customerId leaks into the response.
  const serialized = JSON.stringify(view);
  expect(serialized).not.toContain('Chen');
  expect(serialized).not.toContain('mia@example.com');
  expect(serialized).not.toContain('0812345678');
  expect(serialized).not.toContain(f.orderId);

  // Revoking via operator lever closes live grants immediately.
  expect(await f.t.mutation(internal.pos.guestPay.revokePayGrants, { orderId: f.orderId })).toEqual({ revoked: 1 });
  expect(await f.t.query(api.pos.guestPay.view, { token: second.token })).toEqual({ state: 'unavailable' });

  // Expired grants fail closed and are purged by purgeExpiredPayGrants.
  const expired = (await f.issue(f.orderId, Date.now() + 1000))!;
  await f.t.run(ctx => ctx.db.patch(expired.grantId, { expiresAt: Date.now() - 1 }));
  expect(await f.t.query(api.pos.guestPay.view, { token: expired.token })).toEqual({ state: 'unavailable' });
  expect(await f.t.mutation(internal.pos.guestPay.purgeExpiredPayGrants, {})).toEqual({ deleted: 1 });
});

it('W1b-3: switching guestPayPages off stops new attempts while keeping existing grants readable and started transfers finishable', async () => {
  vi.useFakeTimers();
  try {
    const f = await payPageFixture();
    const grant = (await f.issue())!;

    // Start a transfer while the switch is on (no internal checkId exposed to guests).
    const checkView = await f.t.mutation(api.pos.guestPay.startTransfer, { token: grant.token, attemptKey: 'gp-transfer-1', locale: 'en' });
    expect(checkView).toMatchObject({ state: 'reserved', amountMinor: 60000 });
    expect('checkId' in checkView).toBe(false);

    // Switch off guestPayPages: existing grant still renders transfer instructions and can mark sent.
    await f.setPayPages(false);
    const waiting = await f.t.query(api.pos.guestPay.view, { token: grant.token });
    expect(waiting).toMatchObject({ state: 'ok', phase: 'waiting_transfer', choices: [] });
    const sent = await f.t.mutation(api.pos.guestPay.markTransferSent, { token: grant.token, attemptKey: 'gp-transfer-1' });
    expect(sent.state).toBe('submitted');

    // Cross-order isolation: another order's grant cannot touch this attempt.
    await f.setPayPages(true);
    const { orderId: otherOrderId } = await f.owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Tea', price: 20000 } });
    const otherGrant = (await f.issue(otherOrderId))!;
    await expect(f.t.mutation(api.pos.guestPay.markTransferSent, { token: otherGrant.token, attemptKey: 'gp-transfer-1' })).rejects.toThrow(/not found/);

    // Switch off again: otherOrderId cannot start a NEW transfer.
    await f.setPayPages(false);
    await expect(f.t.mutation(api.pos.guestPay.startTransfer, { token: otherGrant.token, attemptKey: 'gp-transfer-2' })).rejects.toThrow(/paused/);

    // Staff confirms the first transfer -> existing grant renders paid + receipt even with switch off.
    const attemptDoc = await f.t.run(ctx => ctx.db.query('onlinePaymentAttempts').withIndex('by_attemptKey', q => q.eq('attemptKey', 'gp-transfer-1')).unique());
    const storedCheck = await f.check(attemptDoc!.transferCheckId!);
    await f.owner.mutation(api.pos.commands.settleOrder.settleTransferCheck, {
      checkId: storedCheck._id, expectedBookingRevision: storedCheck.bookingRevision, amountMinor: 60000, creditReference: 'FT-W1B3-001', receivedAt: Date.now(),
    });
    const paidView = await f.t.query(api.pos.guestPay.view, { token: grant.token });
    expect(paidView).toMatchObject({ state: 'ok', phase: 'paid', choices: [], paid: { receiptNumber: 'R-000001', method: 'transfer' } });
  } finally {
    vi.useRealTimers();
  }
});

it('W1b-3: startGateway issues a narrow read-only provider_return grant (never leaking bill_pay token) and recovers pre-save webhook + payment_failed + safe fallback', async () => {
  vi.useFakeTimers();
  const fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
  try {
    vi.stubEnv('SITE_URL', 'https://resort.example');
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_gateway');
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_gateway');
    const f = await payPageFixture();
    const grant = (await f.issue())!;

    // 1. Hosted card start: Stripe receives a narrow provider_return URL, never the bill_pay token.
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ id: 'cs_w1b3_1', object: 'checkout.session', url: 'https://checkout.stripe.com/c/pay/cs_w1b3_1' }), { status: 200 }));
    const started = await f.t.action(api.pos.guestPay.startGateway, {
      token: grant.token, attemptKey: 'gp-card-1', method: 'card', mode: 'hosted', locale: 'th',
    });
    expect(started).toMatchObject({ state: 'presented', presentation: { kind: 'redirect', href: 'https://checkout.stripe.com/c/pay/cs_w1b3_1' } });
    // While hosted checkout is still presented, bill_pay link still offers fallback choices (e.g. bank transfer) so backing out doesn't lock the guest for 60m.
    const hostedOpenView = await f.t.query(api.pos.guestPay.view, { token: grant.token });
    if (hostedOpenView.state !== 'ok') throw new Error('expected ok hosted open view');
    expect(hostedOpenView.phase).toBe('processing');
    expect(hostedOpenView.choices.map(c => c.method).sort()).toEqual(['card', 'transfer']);
    const attempt = await f.t.run(ctx => ctx.db.query('onlinePaymentAttempts').withIndex('by_attemptKey', q => q.eq('attemptKey', 'gp-card-1')).unique());
    const returnUrl = attempt?.providerRequest?.input.returnUrl ?? '';
    expect(returnUrl).toMatch(/^https:\/\/resort\.example\/th\/pay\/[A-Za-z0-9_-]{43}$/);
    expect(returnUrl).not.toContain(grant.token);
    const returnToken = returnUrl.split('/').pop()!;

    // The narrow provider_return grant shows safe processing status and refuses mutations.
    const returnView = await f.t.query(api.pos.guestPay.view, { token: returnToken });
    expect(returnView).toMatchObject({ state: 'ok', scope: 'provider_return', phase: 'processing', choices: [] });
    await expect(f.t.mutation(api.pos.guestPay.startTransfer, { token: returnToken, attemptKey: 'gp-blocked-1' })).rejects.toThrow(/no longer works/);
    await expect(f.t.action(api.pos.guestPay.startGateway, { token: returnToken, attemptKey: 'gp-blocked-2', method: 'card', mode: 'hosted' })).rejects.toThrow(/no longer works/);

    // 2. Webhook-before-create-reply recovery: simulate processing with no presentation yet.
    await f.t.run(ctx => ctx.db.patch(attempt!._id, { state: 'processing', presentation: undefined }));
    const recovering = await f.t.query(api.pos.guestPay.view, { token: grant.token });
    expect(recovering).toMatchObject({
      state: 'ok', phase: 'processing', activeAttempt: { attemptKey: 'gp-card-1', presentation: null, recoveringPresentation: true },
    });

    // Once create reply is recovered, view refreshes with the presentation.
    await f.t.run(ctx => ctx.db.patch(attempt!._id, {
      state: 'presented',
      presentation: { kind: 'qr', data: '00020101021229370016A0000006770101110213010555512345053037645406600.005802TH6304ABCD', validUntil: Date.now() + 900_000 },
      method: 'promptpay',
      mode: 'embedded',
      providerObjectId: 'pi_w1b3_qr',
    }));
    const qrView = await f.t.query(api.pos.guestPay.view, { token: grant.token });
    expect(qrView).toMatchObject({
      state: 'ok', phase: 'processing', activeAttempt: { recoveringPresentation: false, presentation: { kind: 'qr' } },
    });
    // Conditional fallback choices (card + transfer) are projected while open embedded QR is presented.
    if (qrView.state !== 'ok') throw new Error('expected ok');
    expect(qrView.choices.map(c => c.method).sort()).toEqual(['card', 'transfer']);

    // 3. Safe fallback cancelOpenAttempt: cancels at Stripe and releases the bill (`switched_method` -> phase 'ready').
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'pi_w1b3_qr', object: 'payment_intent', status: 'requires_action' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'pi_w1b3_qr', object: 'payment_intent', status: 'canceled' }), { status: 200 }));
    expect(await f.t.action(api.pos.guestPay.cancelOpenAttempt, { token: grant.token, attemptKey: 'gp-card-1' })).toEqual({ status: 'released' });
    const afterSwitch = await f.t.query(api.pos.guestPay.view, { token: grant.token });
    expect(afterSwitch).toMatchObject({ state: 'ok', phase: 'ready', activeAttempt: null });

    // 4. Embedded Thai QR closed with payment_failed shows closed_unpaid + payment_failed reason + fresh choices.
    await f.t.run(ctx => ctx.db.patch(attempt!._id, { state: 'closed_unpaid', closedReason: 'payment_failed' }));
    const failedView = await f.t.query(api.pos.guestPay.view, { token: grant.token });
    expect(failedView).toMatchObject({ state: 'ok', phase: 'closed_unpaid', closedReason: 'payment_failed' });
    if (failedView.state === 'ok') expect(failedView.choices.length).toBeGreaterThan(0);

    // 5. Unsent transfer can be cancelled via cancelOpenAttempt, while a submitted transfer stays locked ('busy').
    await f.t.mutation(api.pos.guestPay.startTransfer, { token: grant.token, attemptKey: 'gp-tr-switch-1' });
    expect(await f.t.action(api.pos.guestPay.cancelOpenAttempt, { token: grant.token, attemptKey: 'gp-tr-switch-1' })).toEqual({ status: 'released' });
    await f.t.mutation(api.pos.guestPay.startTransfer, { token: grant.token, attemptKey: 'gp-tr-switch-2' });
    await f.t.mutation(api.pos.guestPay.markTransferSent, { token: grant.token, attemptKey: 'gp-tr-switch-2' });
    expect(await f.t.action(api.pos.guestPay.cancelOpenAttempt, { token: grant.token, attemptKey: 'gp-tr-switch-2' })).toEqual({ status: 'busy' });
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  }
});

it('W1b-3: blocks stay/room bills, revokes >5 provider_return grants, re-enables payment after late-money refund, and clears paid.method for till settlement', async () => {
  const f = await payPageFixture();

  // 1. Stay/room line refused at issue time and hidden in view (defence in depth).
  const { orderId: stayOrderId } = await f.owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Stay · Pool Villa', price: 150000 } });
  await f.t.run(async ctx => {
    const line = await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', stayOrderId)).first();
    await ctx.db.patch(line!._id, { kind: 'room' });
  });
  expect(await f.issue(stayOrderId)).toBeNull();

  const grant = (await f.issue())!;
  // If a stay line appears on an existing order with a live grant, view fails closed.
  const firstLine = await f.t.run(ctx => ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', f.orderId)).first());
  await f.t.run(ctx => ctx.db.patch(firstLine!._id, { kind: 'room', name: 'Stay · Tideglass Pool Residence' }));
  expect(await f.t.query(api.pos.guestPay.view, { token: grant.token })).toEqual({ state: 'unavailable' });
  await f.t.run(ctx => ctx.db.patch(firstLine!._id, { kind: 'extra', name: 'Sunset dinner' }));

  // 2. Revoking all grants for an order closes >5 provider_return grants, and reissuing bill_pay revokes older return grants too.
  const returnTokens: string[] = [];
  for (let i = 0; i < 7; i += 1) {
    const token = `R${String(i).padStart(42, 'a')}`;
    returnTokens.push(token);
    await f.t.run(async ctx => {
      const hash = await payTokenHash(token);
      await ctx.db.insert('guestPayGrants', {
        tokenHash: hash,
        scope: 'provider_return',
        obligationKind: 'order',
        orderId: f.orderId,
        attemptKey: `gp-ret-${i}`,
        saleOrigin: 'guest_web',
        source: { kind: 'desk_bill' },
        version: i + 1,
        issuedAt: Date.now(),
        issuedBy: `grant:v${grant.version}`,
        expiresAt: Date.now() + 60_000,
      });
    });
  }
  expect(await f.t.mutation(internal.pos.guestPay.revokePayGrants, { orderId: f.orderId })).toEqual({ revoked: 8 });
  for (const token of returnTokens) {
    expect(await f.t.query(api.pos.guestPay.view, { token })).toEqual({ state: 'unavailable' });
  }

  // 3. Settled late-money refund on a still-draft order still offers fresh choices so the bill can be paid again.
  const freshGrant = (await f.issue())!;
  const now = Date.now();
  await f.t.run(async ctx => {
    const attemptId = await ctx.db.insert('onlinePaymentAttempts', {
      attemptKey: 'late-refund-1',
      orderId: f.orderId,
      method: 'promptpay',
      mode: 'embedded',
      providerId: 'stripe',
      saleOrigin: 'guest_web',
      guestLocale: 'en',
      source: { kind: 'desk_bill' },
      quote: { amountMinor: 60000, currency: 'THB', revision: 1 },
      state: 'paid_after_hold',
      holdUntil: now - 60_000,
      createdAt: now - 120_000,
      updatedAt: now - 10_000,
    });
    await ctx.db.insert('onlineRefunds', {
      refundKey: 'ref-late-1',
      attemptId,
      orderId: f.orderId,
      method: 'promptpay',
      providerId: 'stripe',
      amountMinor: 60000,
      currency: 'THB',
      reason: 'paid_after_hold',
      state: 'settled',
      createdAt: now - 10_000,
      updatedAt: now - 5_000,
    });
  });
  const refundedDraftView = await f.t.query(api.pos.guestPay.view, { token: freshGrant.token });
  expect(refundedDraftView).toMatchObject({ state: 'ok', phase: 'refunded' });
  if (refundedDraftView.state === 'ok') expect(refundedDraftView.choices.map(c => c.method)).toEqual(['transfer']);

  // 4. Till settlement after a closed online attempt reports paid.method = null (not the closed online attempt's method).
  await f.t.run(async ctx => {
    await ctx.db.insert('onlinePaymentAttempts', {
      attemptKey: 'gp-closed-before-till',
      orderId: f.orderId,
      method: 'card',
      mode: 'hosted',
      providerId: 'stripe',
      saleOrigin: 'guest_web',
      guestLocale: 'en',
      source: { kind: 'desk_bill' },
      quote: { amountMinor: 60000, currency: 'THB', revision: 1 },
      state: 'closed_unpaid',
      closedReason: 'hold_ended',
      holdUntil: now - 5_000,
      createdAt: now - 6_000,
      updatedAt: now,
    });
    await ctx.db.patch(f.orderId, { status: 'paid', paidAt: now, receiptNumber: 77 });
  });
  const tillPaidView = await f.t.query(api.pos.guestPay.view, { token: freshGrant.token });
  expect(tillPaidView).toMatchObject({ state: 'ok', phase: 'paid', paid: { receiptNumber: 'R-000077', method: null } });
});

it('posts a massage and its add-ons once when their transfer is found', async () => {
  const f = await transferFixture();
  const id = await f.t.run(async ctx => {
    const serviceId = await ctx.db.insert('services', { slug: 'm', name: 'Massage', description: '', category: 'W', durationMin: 60, bufferMin: 0, price: 120050, currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1 });
    const staffId = await ctx.db.insert('staff', { name: 'T', role: 'T', color: '#abc', workingHours: [], breaks: [], status: 'active', createdAt: 1, updatedAt: 1 });
    const addOnId = await ctx.db.insert('serviceAddOns', { name: 'Stones', price: 30025, currency: 'THB', durationMin: 15, categories: ['W'], serviceIds: [], status: 'active', createdAt: 1, updatedAt: 1 });
    const start = Date.now() + 3600000;
    return await insertFixture(ctx, 'appointments', { serviceId, staffId, start, end: start + 1, blockedUntil: start + 1, guestName: 'O', guestPhone: '0800000000', price: 120050, currency: 'THB', addOns: [{ addOnId, name: 'Stones', minutes: 15, price: 30025 }], status: 'booked', paymentStatus: 'unpaid', source: 'admin', confirmationCode: 'V', accessToken: 'v', createdAt: 1 });
  });
  await f.owner.mutation(api.pos.commands.attach.attach, { orderId: f.orderId, appointmentId: id });
  const all = 60000 + 120050 + 30025, view = await f.begin(); expect(view.amountMinor).toBe(all);
  await f.sent(); const c = await f.check(view.checkId);
  const confirm = () => f.owner.mutation(api.pos.commands.settleOrder.settleTransferCheck, { checkId: view.checkId, expectedBookingRevision: c.bookingRevision, amountMinor: all, creditReference: 'FT 2612-0105-0009', receivedAt: Date.now() });
  await expect(confirm()).resolves.toMatchObject({ status: 'confirmed', replayed: false });
  await expect(confirm()).resolves.toMatchObject({ replayed: true });
  expect(await f.t.run(ctx => ctx.db.query('orderPayments').collect())).toMatchObject([{ amount: all }]);
  expect(await f.t.run(ctx => ctx.db.get(id))).toMatchObject({ paymentStatus: 'paid', amountPaid: 120050, addOnsBilled: 30025 });
});
