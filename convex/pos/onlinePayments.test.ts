// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import type { Id } from '../_generated/dataModel';
import { api } from '../_generated/api';
import schema from '../schema';
import { asTestOwner } from '../testing/staff.test-support';
import { holdForTransferCheck } from '../testing/transferCheck.test-support';
import { closeOnlineAttemptUnpaid, reserveOnlineAttempt, type GuestPayChoice } from './private/onlinePayment';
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

it('finishes a guest transfer only through staff confirmation of its check, as a transfer tender', async () => {
  const { t, orderId } = await fixture();
  const checkId = await t.run(async ctx => {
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
  await reserve(t, orderId, { choice: { method: 'transfer', providerId: null, mode: 'hosted' } });
  await expect(finish(t, orderId)).rejects.toThrow(/cannot be finished from here/);
  const checker: PaymentActor = { kind: 'transfer_checker', tokenIdentifier: 'owner', email: 'owner@example.com', checkId };
  await expect(finish(t, orderId, { actor: checker, capture: undefined })).resolves.toMatchObject({ kind: 'settled', receiptNumber: 1 });
  const [payment] = await t.run(ctx => ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', orderId)).collect());
  expect(payment).toMatchObject({ method: 'transfer', createdBy: 'owner@example.com', provider: { providerId: 'transfer', transferCheckId: checkId } });
});
