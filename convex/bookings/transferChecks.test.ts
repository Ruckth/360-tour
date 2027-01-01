// @vitest-environment edge-runtime

import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import schema from '../schema';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { getEffectiveSettings } from '../settings/model';
import { guestLocaleOf } from './private/bookingWrites';
import { bookingEmail } from './private/guestEmailLayout';
import { stayEmailFacts } from './private/stayEmailFacts';
import { resolveCommerceSettings } from '../commerce/model';
import { writeBooking } from './private/money';
import { blockBookingDates } from './private/availabilityWrites';
import { markOrderTransferSent, startOrderTransfer } from '../pos/private/onlinePayment';
import { takePayment } from '../testing/takePayment.test-support';

// Guests are offered card here; who is offered it is guestCard.test.ts.
vi.mock('./payments/config', async original => ({ ...await original<typeof import('./payments/config')>(), cardOfferedTo: async () => true }));

const modules = import.meta.glob('/convex/**/*.ts');
const start = Date.parse('2026-11-14T03:00:00Z');
const HOUR = 3_600_000;
let now = start;
beforeEach(() => {
  now = start;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(() => { vi.restoreAllMocks(); });

const ACCOUNT = { bankName: 'Kasikornbank', accountName: 'Resort Co., Ltd.', accountNumber: '123-4-56789-0', promptPayId: '0105555123450' };
const TOKEN = 'guest-link-token';

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
  const branchId = await t.run(ctx => seedTestBranch(ctx));
  const propertyId = await t.run(ctx => ctx.db.insert('properties', {
    slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 1_000_000, currency: 'THB', maxGuests: 4,
    bedrooms: 2, bathrooms: 2, area: 100, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
  }));
  const stay = (patch: Partial<Doc<'bookings'>> = {}) => t.run(ctx => ctx.db.insert('bookings', {
    propertyId, guestName: 'Mia', guestPhone: '0812345678', guestPhoneDigits: '0812345678', checkIn: '2026-12-01', checkOut: '2026-12-03',
    guests: 2, nights: 2, subtotal: 2_167_500, discountAmount: 0, total: 2_167_500, amountPaid: 0, amountRefunded: 0, currency: 'THB',
    paymentStatus: 'pending', status: 'pending', source: 'web', accessToken: TOKEN, createdAt: now, unpaidHoldExpiresAt: now + 2 * HOUR, ...patch,
  }));
  const get = <T extends 'bookings' | 'guestTransferChecks' | 'orders'>(id: Id<T>) => t.run(ctx => ctx.db.get(id)).then(row => row!);
  const settings = async (patch: Record<string, unknown>) => {
    const { revision } = await owner.query(api.settings.guestPayments.get, {});
    return owner.mutation(api.settings.guestPayments.update, { expectedRevision: revision, ...patch });
  };
  const turnOn = () => settings({ transferAccount: ACCOUNT, stayGuestTransfer: true });
  const begin = (bookingId: Id<'bookings'>) => t.mutation(api.bookings.transferChecks.startTransfer, { bookingId, accessToken: TOKEN });
  const sent = (bookingId: Id<'bookings'>, checkId: Id<'guestTransferChecks'>) => t.mutation(api.bookings.transferChecks.markTransferSent, { bookingId, accessToken: TOKEN, checkId });
  const confirm = async (checkId: Id<'guestTransferChecks'>, extra: Record<string, unknown> = {}, as = owner) => {
    const check = await get(checkId);
    const booking = await get(check.bookingId!);
    return as.mutation(api.pos.commands.settleOrder.settleTransferCheck, {
      checkId, expectedBookingRevision: booking.revision ?? 0, amountMinor: check.amountMinor, creditReference: 'FT 2611-1403-0001', receivedAt: now, ...extra,
    });
  };
  const sentCheck = async (bookingId: Id<'bookings'>) => {
    const view = await begin(bookingId);
    await sent(bookingId, view.checkId);
    return view.checkId;
  };
  // Every seeded deployment (prod included) runs its tills in payment attempts.
  const attemptsMode = () => t.run(ctx => ctx.db.insert('commerceSettings', { key: 'default', ...resolveCommerceSettings(null) }));
  /** The stay's paid total equals its recorded ledger rows. */
  const ledgerTotal = (bookingId: Id<'bookings'>) => t.run(async ctx => (await ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', bookingId)).collect())
    .filter(row => row.status === 'recorded').reduce((sum, row) => sum + row.amount, 0));
  return { t, owner, branchId, propertyId, stay, get, settings, turnOn, begin, sent, confirm, sentCheck, attemptsMode, ledgerTotal };
}

describe('guest payment settings', () => {
  it('keep every new way to pay off until the owner saves it on', async () => {
    const { owner, settings } = await setup();
    expect(await owner.query(api.settings.guestPayments.get, {})).toMatchObject({
      revision: 0, stayGuestTransfer: false, rememberGuestDetails: false, transferAccount: null, transferCheckHours: 24, readiness: { transfer: 'needs_account' },
    });
    await expect(settings({ stayGuestTransfer: true })).rejects.toThrow('Save the bank account');
    await expect(settings({ transferAccount: { ...ACCOUNT, promptPayId: '0105555123451' } })).rejects.toThrow('company tax ID');
    await expect(settings({ transferCheckHours: 25 })).rejects.toThrow('1–24 whole hours');
    await settings({ transferAccount: ACCOUNT });
    // Saving the account never turns transfer on by itself.
    expect(await owner.query(api.settings.guestPayments.get, {})).toMatchObject({ revision: 1, stayGuestTransfer: false, readiness: { transfer: 'off' }, transferAccount: { version: 1 } });
    await expect(owner.mutation(api.settings.guestPayments.update, { expectedRevision: 0, stayGuestTransfer: true })).rejects.toThrow('Payment settings changed');
    await settings({ stayGuestTransfer: true, transferAccount: ACCOUNT });
    expect(await owner.query(api.settings.guestPayments.get, {})).toMatchObject({ revision: 2, readiness: { transfer: 'on' }, transferAccount: { version: 1 } });
  });

  it('offers transfer with tills in payment attempts, and tells the owner when a missing branch keeps it from guests', async () => {
    const { t, owner, branchId, turnOn, attemptsMode } = await setup();
    await turnOn();
    await attemptsMode();
    expect((await owner.query(api.settings.guestPayments.get, {})).readiness.transfer).toBe('on');
    await t.run(async ctx => {
      for (const row of await ctx.db.query('commerceSettings').collect()) await ctx.db.delete(row._id);
      await ctx.db.delete(branchId);
    });
    expect((await owner.query(api.settings.guestPayments.get, {})).readiness.transfer).toBe('no_branch');
  });

  it('offers no transfer while the switch is off', async () => {
    const { t, stay, begin } = await setup();
    const bookingId = await stay();
    expect(await t.query(api.bookings.transferChecks.stayPayOptions, { bookingId, accessToken: TOKEN })).toEqual({
      transfer: { offered: false, blocker: 'off', check: null }, guestLocale: null,
      // W1a-2: no Stripe keys on this server, so neither card nor Thai QR is offered by Stripe.
      hosted: { card: true, promptpay: { offered: false, blocker: 'off' }, processing: false },
    });
    await expect(begin(bookingId)).rejects.toThrow('not available');
    await expect(t.query(api.bookings.transferChecks.stayPayOptions, { bookingId, accessToken: 'wrong' })).rejects.toThrow('Booking access denied');
  });

  it('keeps only supported booking languages', () => {
    expect(guestLocaleOf('th')).toBe('th');
    expect(guestLocaleOf('zh-CN')).toBe('zh-CN');
    expect(guestLocaleOf('pt')).toBeUndefined();
    expect(guestLocaleOf(undefined)).toBeUndefined();
  });
});

describe('guest bank transfer', () => {
  it('reserves the exact amount, freezes the check window once and posts to the stay when staff find the money, with tills in payment attempts', async () => {
    const { t, owner, stay, get, turnOn, begin, sent, confirm, attemptsMode, ledgerTotal } = await setup();
    await turnOn();
    await attemptsMode();
    const bookingId = await stay();
    expect((await t.query(api.bookings.transferChecks.stayPayOptions, { bookingId, accessToken: TOKEN })).transfer).toMatchObject({ offered: true, blocker: null });
    const view = await begin(bookingId);
    expect(view).toMatchObject({ state: 'reserved', amountMinor: 2_167_500, currency: 'THB', holdUntil: start + 2 * HOUR, receiptNumber: null, account: { promptPayId: ACCOUNT.promptPayId } });
    expect(view.reference).toMatch(/^T-[2-9A-HJKMNP-Z]{6}$/);
    expect(await begin(bookingId)).toEqual(view);
    await expect(confirm(view.checkId)).rejects.toThrow('has not said this transfer was sent');

    now += 30 * 60_000;
    const submitted = await sent(bookingId, view.checkId);
    expect(submitted).toMatchObject({ state: 'submitted', submittedAt: now, holdUntil: now + 24 * HOUR });
    now += HOUR;
    expect(await sent(bookingId, view.checkId)).toEqual(submitted);
    // Past the date hold, the open check still holds the stay's dates.
    now = start + 3 * HOUR;
    const waiting = await t.query(api.bookings.bookings.getById, { id: bookingId, accessToken: TOKEN });
    expect([waiting?.payState, waiting?.holdExpiresAt]).toEqual(['payable', undefined]);

    const receivedAt = now - HOUR;
    const result = await confirm(view.checkId, { receivedAt });
    expect(result).toEqual({ status: 'confirmed', orderId: null, receiptNumber: null, replayed: false });
    const booking = await get(bookingId);
    expect(booking).toMatchObject({ paymentStatus: 'paid', status: 'confirmed', amountPaid: 2_167_500 });
    expect(booking.activeTransferCheckId).toBeUndefined();
    // One ledger row through the stay's payment writer, carrying the bank credit; no till order.
    const payments = await t.run(ctx => ctx.db.query('bookingPayments').collect());
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({
      bookingId, amount: 2_167_500, origin: 'manual', method: 'transfer', effectiveAt: receivedAt, idempotencyKey: `transfer-check:${view.checkId}`,
      status: 'recorded', bankEvidence: { checkId: view.checkId, creditKey: 'FT261114030001', accountKey: '1234567890', receivedAt },
    });
    expect(await ledgerTotal(bookingId)).toBe(booking.amountPaid);
    expect(await t.run(ctx => ctx.db.query('orders').collect())).toEqual([]);
    expect(await t.run(ctx => ctx.db.query('orderPayments').collect())).toEqual([]);
    expect(await get(view.checkId)).toMatchObject({ state: 'confirmed', creditKey: 'FT261114030001', credit: { amountMinor: 2_167_500, receivedAt } });
    expect((await get(view.checkId)).orderId).toBeUndefined();
    expect((await t.query(api.bookings.transferChecks.stayPayOptions, { bookingId, accessToken: TOKEN })).transfer.check).toMatchObject({ state: 'confirmed', receiptNumber: booking.receiptNumber });
    expect(booking.receiptNumber).toMatch(/^REC/);
    expect(await t.query(api.bookings.bookings.getById, { id: bookingId, accessToken: TOKEN })).toMatchObject({ payState: 'settled' });
    expect((await owner.query(api.bookings.transferChecks.queue, {})).recent[0]).toMatchObject({ checkId: view.checkId, state: 'confirmed', obligation: 'stay' });
  });

  it('replays a lost settlement reply and never re-approves with another credit or amount', async () => {
    const { stay, get, turnOn, sentCheck, confirm, t, attemptsMode, ledgerTotal } = await setup();
    await turnOn();
    await attemptsMode();
    const bookingId = await stay();
    const checkId = await sentCheck(bookingId);
    const first = await confirm(checkId);
    expect(await confirm(checkId, { expectedBookingRevision: 99 })).toEqual({ ...first, replayed: true });
    await expect(confirm(checkId, { creditReference: 'FT-OTHER-0002' })).rejects.toThrow('already confirmed');
    await expect(confirm(checkId, { amountMinor: 2_167_400 })).rejects.toThrow('already confirmed');
    expect(await t.run(ctx => ctx.db.query('bookingPayments').collect())).toHaveLength(1);
    expect(await get(bookingId)).toMatchObject({ amountPaid: 2_167_500, paymentStatus: 'paid' });
    expect(await ledgerTotal(bookingId)).toBe(2_167_500);
  });

  it('refuses a credit that is not the exact amount, too early, in the future or for a changed stay', async () => {
    const { stay, get, turnOn, sentCheck, confirm } = await setup();
    await turnOn();
    const bookingId = await stay();
    const checkId = await sentCheck(bookingId);
    await expect(confirm(checkId, { amountMinor: 2_167_400 })).rejects.toThrow('exact amount');
    await expect(confirm(checkId, { receivedAt: start - HOUR })).rejects.toThrow('before the guest saw');
    await expect(confirm(checkId, { receivedAt: now + HOUR })).rejects.toThrow('cannot be in the future');
    await expect(confirm(checkId, { expectedBookingRevision: 3 })).rejects.toThrow('changed since you opened it');
    await expect(confirm(checkId, { creditReference: '#1' })).rejects.toThrow('4–64 letters or digits');
    expect(await get(bookingId)).toMatchObject({ paymentStatus: 'pending', activeTransferCheckId: checkId });
  });

  it('lets one bank credit pay only one stay, even from two tills', async () => {
    const { t, owner, branchId, stay, turnOn, sentCheck, confirm } = await setup();
    await turnOn();
    await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'cashier@example.com', role: 'cashier', branchIds: [branchId] });
    const cashier = t.withIdentity({ emailVerified: true, email: 'cashier@example.com', tokenIdentifier: 'cashier' });
    await cashier.mutation(api.auth.staffAccess.claimInvite, {});
    const first = await sentCheck(await stay());
    const second = await sentCheck(await stay({ guestPhone: '0899999999', guestPhoneDigits: '0899999999', guestName: 'Noah', checkIn: '2026-12-05', checkOut: '2026-12-07' }));
    await confirm(first, { creditReference: 'KB 7781 0001' });
    await expect(confirm(second, { creditReference: 'kb-7781-0001' }, cashier)).rejects.toThrow('already matched');
    await expect(confirm(second, { creditReference: 'KB 7781 0002' }, cashier)).resolves.toMatchObject({ status: 'confirmed' });
  });

  it('posts to the stay while it sits on an open till bill, and leaves the bill to the till (which can no longer charge the paid stay)', async () => {
    const { t, owner, stay, get, turnOn, sentCheck, confirm, ledgerTotal } = await setup();
    await turnOn();
    const bookingId = await stay({ status: 'confirmed', confirmationCode: 'CONF-1' });
    const { orderId } = await owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId });
    await owner.mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Water', price: 5_000 } });
    const checkId = await sentCheck(bookingId);
    expect((await get(checkId)).reference).toBe('CONF-1');
    expect(await confirm(checkId)).toMatchObject({ status: 'confirmed', orderId: null });
    expect(await get(bookingId)).toMatchObject({ paymentStatus: 'paid', amountPaid: 2_167_500 });
    expect(await ledgerTotal(bookingId)).toBe(2_167_500);
    const order = await get(orderId);
    expect(order).toMatchObject({ status: 'draft' });
    await expect(takePayment(owner, {
      orderId, idempotencyKey: 'pay-paid-stay', expectedDue: order.total, expectedRevision: order.revision, tenders: [{ method: 'cash', amount: order.total }],
    })).rejects.toThrow('paid since it was added');
    expect(await t.run(ctx => ctx.db.query('orderPayments').collect())).toEqual([]);
    expect(await ledgerTotal(bookingId)).toBe(2_167_500);
  });

  it('holds the stay against edits, cancels, other payments and the card while the check is open', async () => {
    const { t, owner, stay, get, turnOn, begin, sentCheck, confirm } = await setup();
    await turnOn();
    const bookingId = await stay({ status: 'confirmed' });
    const checkId = await sentCheck(bookingId);
    const booking = await get(bookingId);
    const waiting = 'A guest bank transfer is waiting';
    await expect(owner.mutation(api.bookings.commands.cancelStay.cancelStay, { bookingId, expectedRevision: booking.revision ?? 0, notifyGuest: false })).rejects.toThrow(waiting);
    await expect(owner.mutation(api.bookings.commands.recordPayment.recordPayment, {
      bookingId, expectedRevision: booking.revision ?? 0, expectedAmount: 2_167_500, method: 'cash', idempotencyKey: 'pay-0000001',
    })).rejects.toThrow(waiting);
    await expect(owner.mutation(api.bookings.commands.editBooking.editBooking, {
      bookingId, propertyId: booking.propertyId, checkIn: booking.checkIn, checkOut: booking.checkOut, guests: 3, guestName: booking.guestName,
      guestPhone: booking.guestPhone, guestEmail: booking.guestEmail, expectedRevision: booking.revision ?? 0,
    })).rejects.toThrow(waiting);
    await expect(owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId })).rejects.toThrow(waiting);
    // A sent transfer keeps the stay from the card until staff decide.
    await expect(t.mutation(internal.bookings.payments.stripe.beginCheckout, { bookingId, accessToken: TOKEN, siteUrl: 'https://example.com' })).rejects.toThrow('checking your bank transfer');
    await confirm(checkId);

    // An unsent transfer gives way when the guest chooses the card.
    const other = await stay({ status: 'confirmed', guestPhone: '0877777777', guestPhoneDigits: '0877777777' });
    const unsent = await begin(other);
    const { request } = await t.mutation(internal.bookings.payments.stripe.beginCheckout, { bookingId: other, accessToken: TOKEN, siteUrl: 'https://example.com' });
    expect(request).toMatchObject({ total: 2_167_500 });
    expect(await get(unsent.checkId)).toMatchObject({ state: 'closed', closeReason: 'card_chosen' });
    // A card checkout already started (even before Stripe answered) keeps transfer away.
    await expect(begin(other)).rejects.toThrow('card payment is open');
  });

  it('refuses staff confirmation while a card checkout create is in flight', async () => {
    const { t, stay, get, turnOn, sentCheck, confirm } = await setup();
    await turnOn();
    const bookingId = await stay();
    const checkId = await sentCheck(bookingId);
    await t.run(async ctx => {
      const booking = (await ctx.db.get(bookingId))!;
      await ctx.db.patch(bookingId, { checkoutRequest: {
        attempt: 1, expiresAt: now + HOUR, total: booking.total, currency: 'THB', checkIn: booking.checkIn, checkOut: booking.checkOut,
        propertyName: 'Villa', siteUrl: 'https://example.com', guestEmail: undefined,
      } });
    });
    await expect(confirm(checkId)).rejects.toThrow('card checkout open');
    expect(await get(checkId)).toMatchObject({ state: 'submitted' });
    expect(await get(bookingId)).toMatchObject({ activeTransferCheckId: checkId, paymentStatus: 'pending' });
  });

  it("closes the check instead of starting the staff window when the stay can no longer take the payment", async () => {
    const { t, owner, stay, get, turnOn, begin, sent } = await setup();
    // The staff page says when guests aren't offered transfer (WIRE-1a).
    expect((await owner.query(api.bookings.transferChecks.queue, {})).offered).toBe(false);
    await turnOn();
    expect((await owner.query(api.bookings.transferChecks.queue, {})).offered).toBe(true);
    const bookingId = await stay();
    const { checkId } = await begin(bookingId);
    // A stay cancelled by a path outside the lock (data repair, an older writer) never gets a "we're checking" promise.
    await t.run(ctx => ctx.db.patch(bookingId, { status: 'cancelled' }));
    expect(await sent(bookingId, checkId)).toMatchObject({ state: 'closed', closeReason: 'stay_changed', submittedAt: null });
    expect((await get(bookingId)).activeTransferCheckId).toBeUndefined();
    expect((await owner.query(api.bookings.transferChecks.queue, {})).waiting).toEqual([]);
  });

  it('lets one guest have one transfer waiting', async () => {
    const { stay, turnOn, begin, sentCheck } = await setup();
    await turnOn();
    await sentCheck(await stay());
    await expect(begin(await stay())).rejects.toThrow('another bank transfer from you');
  });

  it('counts one phone number as one guest, however it was typed and whatever the email', async () => {
    const { stay, get, turnOn, begin, sent, sentCheck, confirm } = await setup();
    await turnOn();
    const contact = (email: string, phone: string) => ({ guestEmail: email, guestEmailNormalized: email, guestPhone: phone, guestPhoneDigits: phone.replace(/\D/g, '') });
    const other = await stay(contact('b@example.com', '081 234 5678'));
    const open = await begin(other);
    const first = await sentCheck(await stay(contact('a@example.com', '+66812345678')));
    // Opened before the first one was sent: it cannot be sent as a second one.
    await expect(sent(other, open.checkId)).rejects.toThrow('contact the resort');
    await expect(begin(await stay(contact('c@example.com', '0812345678')))).rejects.toThrow('wait for our answer');
    // Another guest, and the same guest once we answered, go on.
    await expect(sentCheck(await stay(contact('d@example.com', '0899999999')))).resolves.toBeTruthy();
    await confirm(first);
    await expect(sent(other, open.checkId)).resolves.toMatchObject({ state: 'submitted' });
    expect((await get(open.checkId)).state).toBe('submitted');
  });
});

describe('card money, expiry and other writers while a check holds the stay', () => {
  it('sends a card capture that arrives during the check to review, and pays nothing', async () => {
    const { t, stay, get, turnOn, sentCheck } = await setup();
    await turnOn();
    const bookingId = await stay();
    const checkId = await sentCheck(bookingId);
    // A card session from before the guest chose transfer, still live when its money arrives.
    await t.run(ctx => ctx.db.patch(bookingId, { stripeCheckoutSessionId: 'cs_earlier', stripeCheckoutExpiresAt: now + HOUR }));
    const before = await get(bookingId);
    await expect(t.mutation(internal.bookings.payments.stripe.completeCheckout, {
      bookingId, sessionId: 'cs_earlier', amountTotal: 2_167_500, currency: 'thb', paymentIntentId: 'pi_late',
    })).rejects.toThrow('A guest bank transfer check is open on this stay');
    expect(await get(bookingId)).toEqual(before);
    expect(await get(checkId)).toMatchObject({ state: 'submitted' });
    expect(await t.run(ctx => ctx.db.query('bookingPayments').collect())).toEqual([]);
  });

  it('records a Stripe refund of card money already on the stay once, and the transfer still confirms', async () => {
    const { t, stay, get, turnOn, sentCheck, confirm } = await setup();
    await turnOn();
    // ฿10,000 of ฿21,675 was paid by card earlier; the guest sends the remaining ฿11,675 by transfer.
    const bookingId = await stay({ status: 'confirmed', amountPaid: 1_000_000, stripePaymentIntentId: 'pi_1' });
    await t.run(ctx => ctx.db.insert('bookingPayments', {
      bookingId, providerPaymentIntentId: 'pi_1', origin: 'online', amount: 1_000_000, currency: 'THB', method: 'stripe',
      effectiveAt: now, recordedAt: now, recordedBy: 'system:stripe', refunded: 0, status: 'recorded',
    }));
    const checkId = await sentCheck(bookingId);
    expect(await get(checkId)).toMatchObject({ amountMinor: 1_167_500 });
    const refund = {
      paymentIntentId: 'pi_1', chargeId: 'ch_1', eventId: 'evt_1', eventCreated: Math.floor(now / 1000),
      amountRefunded: 100_000, amount: 1_000_000, currency: 'thb', refunds: [],
    };
    await t.mutation(internal.bookings.payments.stripe.recordRefund, refund);
    await t.mutation(internal.bookings.payments.stripe.recordRefund, refund);
    expect(await t.run(ctx => ctx.db.query('bookingRefunds').collect())).toMatchObject([{ amount: 100_000, method: 'stripe', providerChargeId: 'ch_1' }]);
    // A provider refund waives that charge, so the stay still owes exactly what the check expects.
    expect(await get(bookingId)).toMatchObject({ amountRefunded: 100_000, providerRefundWaived: 100_000, activeTransferCheckId: checkId });
    expect(await confirm(checkId)).toMatchObject({ status: 'confirmed' });
    expect(await get(bookingId)).toMatchObject({ amountPaid: 2_167_500, amountRefunded: 100_000, paymentStatus: 'paid' });
  });

  it('tells a guest whose transfer is being checked that it is being checked, also after the date hold', async () => {
    const { t, stay, turnOn, sentCheck } = await setup();
    await turnOn();
    const bookingId = await stay();
    await sentCheck(bookingId);
    const card = () => t.mutation(internal.bookings.payments.stripe.beginCheckout, { bookingId, accessToken: TOKEN, siteUrl: 'https://example.com' });
    const page = () => t.query(api.bookings.bookings.getById, { id: bookingId, accessToken: TOKEN });
    for (const at of [start + HOUR, start + 3 * HOUR]) {
      now = at;
      expect(await page()).toMatchObject({ payState: 'payable' });
      await expect(card()).rejects.toThrow('We are checking your bank transfer');
    }
  });

  it('keeps the dates when the card session or the date hold expires during the check', async () => {
    const { t, stay, get, turnOn, sentCheck } = await setup();
    await turnOn();
    const bookingId = await stay();
    const checkId = await sentCheck(bookingId);
    await t.run(ctx => ctx.db.patch(bookingId, { stripeCheckoutSessionId: 'cs_earlier', stripeCheckoutExpiresAt: now + HOUR }));
    const before = await get(bookingId);
    now = start + 3 * HOUR; // past the card session and the 2-hour date hold
    await t.mutation(internal.bookings.payments.stripe.expireCheckout, { bookingId, sessionId: 'cs_earlier' });
    await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId, expectedRevision: before.revision ?? 0 });
    expect(await get(bookingId)).toEqual(before);
    expect(before).toMatchObject({ status: 'pending', activeTransferCheckId: checkId });
  });

  it('refuses any writer that would change the stay’s dates, money or status, but lets contact details save', async () => {
    const { t, stay, get, turnOn, sentCheck } = await setup();
    await turnOn();
    const bookingId = await stay();
    await sentCheck(bookingId);
    const write = (patch: Parameters<typeof writeBooking>[2]) => t.run(async ctx => {
      await writeBooking(ctx, (await ctx.db.get(bookingId))!, patch, { actor: 'system:test', kind: 'test_write' });
    });
    for (const patch of [{ status: 'cancelled' as const }, { total: 1_000_000 }, { checkOut: '2026-12-04' }, { amountPaid: 2_167_500 }]) {
      await expect(write(patch)).rejects.toThrow('A guest bank transfer is waiting');
    }
    await write({ guestName: 'Mia K', status: 'pending' });
    expect(await get(bookingId)).toMatchObject({ guestName: 'Mia K', status: 'pending', total: 2_167_500 });
  });
});

describe('transfer clocks and exceptions', () => {
  it('releases the dates when an unsent transfer outlives the hold', async () => {
    const { t, stay, get, turnOn, begin } = await setup();
    await turnOn();
    const bookingId = await stay();
    const { checkId } = await begin(bookingId);
    now = start + 2 * HOUR + 1;
    await t.mutation(internal.bookings.transferChecks.closeIfDue, { checkId });
    expect(await get(checkId)).toMatchObject({ state: 'closed', closeReason: 'not_sent', closedBy: 'system:transfer-clock' });
    expect(await get(bookingId)).toMatchObject({ status: 'cancelled' });
    expect((await get(bookingId)).activeTransferCheckId).toBeUndefined();
  });

  it('never cancels a sent transfer by the clock: only a person ends it, and money after that is an exception', async () => {
    const { t, owner, stay, get, turnOn, sentCheck, confirm } = await setup();
    await turnOn();
    const bookingId = await stay();
    const checkId = await sentCheck(bookingId);
    const { deadlineAt } = await get(checkId);
    // At the old deadline, days later, by the job set for this check and by the sweep.
    for (const at of [start + 3 * HOUR, deadlineAt!, deadlineAt! + 1, deadlineAt! + 9 * 24 * HOUR]) {
      now = at;
      await t.mutation(internal.bookings.transferChecks.closeIfDue, { checkId });
      expect(await t.mutation(internal.bookings.transferChecks.closeDueChecks, {})).toEqual({ closed: 0 });
      await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId, expectedRevision: (await get(bookingId)).revision ?? 0 });
      expect(await get(checkId)).toMatchObject({ state: 'submitted', deadlineAt });
      expect(await get(bookingId)).toMatchObject({ status: 'pending', activeTransferCheckId: checkId });
    }
    expect(await owner.mutation(api.bookings.transferChecks.release, { checkId })).toEqual({ released: true, stayCancelled: true });
    expect(await get(checkId)).toMatchObject({ state: 'closed', closeReason: 'not_found' });
    expect(await get(bookingId)).toMatchObject({ status: 'cancelled' });
    await expect(confirm(checkId)).rejects.toThrow('This check is closed');

    const late = { checkId, creditReference: 'KB 9000 0001', amountMinor: 2_167_500, receivedAt: now, note: 'Arrived after the window' };
    const recorded = await owner.mutation(api.bookings.transferChecks.recordException, late);
    expect(recorded).toMatchObject({ recorded: true });
    expect(await owner.mutation(api.bookings.transferChecks.recordException, late)).toEqual({ recorded: false, creditId: recorded.creditId });
    expect((await owner.query(api.bookings.transferChecks.queue, {})).exceptions).toMatchObject([{ creditId: recorded.creditId, checkId, checkState: 'closed', amountMinor: 2_167_500, guestName: 'Mia' }]);
    await expect(owner.mutation(api.bookings.transferChecks.resolveException, { creditId: recorded.creditId, note: '' })).rejects.toThrow('3–500');
    expect(await owner.mutation(api.bookings.transferChecks.resolveException, { creditId: recorded.creditId, note: 'Refunded to the guest' })).toEqual({ resolved: true });
    expect(await owner.mutation(api.bookings.transferChecks.resolveException, { creditId: recorded.creditId, note: 'Refunded to the guest' })).toEqual({ resolved: false });
    expect((await owner.query(api.bookings.transferChecks.queue, {})).exceptions).toEqual([]);
  });

  it('records extra and unmatched money, and a recorded credit can never pay a stay', async () => {
    const { owner, stay, turnOn, sentCheck, confirm } = await setup();
    await turnOn();
    const paid = await sentCheck(await stay());
    await confirm(paid, { creditReference: 'KB 1000 0001' });
    // The guest re-scanned the saved QR and paid again: extra money on a confirmed check, more than once.
    const extra = { checkId: paid, amountMinor: 2_167_500, receivedAt: now, note: 'Paid twice from the saved QR' };
    await expect(owner.mutation(api.bookings.transferChecks.recordException, { ...extra, creditReference: 'KB 1000 0001' })).rejects.toThrow('already matched');
    await owner.mutation(api.bookings.transferChecks.recordException, { ...extra, creditReference: 'KB 1000 0002' });
    await owner.mutation(api.bookings.transferChecks.recordException, { ...extra, creditReference: 'KB 1000 0003' });
    // Money on the statement that no guest claimed.
    const unmatched = await owner.mutation(api.bookings.transferChecks.recordException, {
      creditReference: 'KB 1000 0004', amountMinor: 2_167_500, receivedAt: now, note: 'No booking reference given',
    });
    expect(unmatched.recorded).toBe(true);
    const list = (await owner.query(api.bookings.transferChecks.queue, {})).exceptions;
    expect(list.map(row => [row.checkId, row.reference])).toEqual([[paid, 'KB 1000 0002'], [paid, 'KB 1000 0003'], [null, 'KB 1000 0004']]);
    // A same-amount stay cannot later be confirmed with any of those bank references.
    const other = await sentCheck(await stay({ guestPhoneDigits: '0855555555', guestPhone: '0855555555', checkIn: '2026-12-10', checkOut: '2026-12-12' }));
    for (const creditReference of ['KB 1000 0002', 'kb 1000 0003', 'KB-1000-0004']) {
      await expect(confirm(other, { creditReference })).rejects.toThrow('recorded as money to resolve');
    }
    await expect(owner.mutation(api.bookings.transferChecks.recordException, { ...extra, checkId: other, creditReference: 'KB 1000 0005' })).rejects.toThrow('still open');
  });

  it('lets staff release a transfer they cannot find, once', async () => {
    const { t, owner, stay, get, turnOn, sentCheck, begin } = await setup();
    await turnOn();
    const bookingId = await stay({ status: 'confirmed' });
    const checkId = await sentCheck(bookingId);
    expect((await owner.query(api.bookings.transferChecks.queue, {})).waiting).toMatchObject([{ checkId, stayStillHeld: true, bookingRevision: 0, releasesStayAt: null, owedMinor: 2_167_500 }]);
    expect(await owner.mutation(api.bookings.transferChecks.release, { checkId, note: 'Not on the statement' })).toEqual({ released: true, stayCancelled: false });
    expect(await owner.mutation(api.bookings.transferChecks.release, { checkId })).toEqual({ released: false, stayCancelled: false });
    const history = await t.run(ctx => ctx.db.query('recordChanges').collect());
    expect(history.find(row => row.entityId === checkId && row.kind === 'closed')).toMatchObject({ reason: 'Not on the statement', actor: 'owner@example.com' });
    expect(await get(checkId)).toMatchObject({ state: 'closed', closeReason: 'not_found', closedBy: 'owner@example.com' });
    expect(await get(bookingId)).toMatchObject({ status: 'confirmed' });
    expect((await get(bookingId)).activeTransferCheckId).toBeUndefined();
    // The guest can try again; the stay keeps its reference.
    const again = await begin(bookingId);
    expect(again.reference).toBe((await get(checkId)).reference);
  });

  it('closes as stay_changed when staff release a check whose stay balance changed after a linked Stripe refund', async () => {
    const { t, owner, stay, get, turnOn, sentCheck, confirm } = await setup();
    await turnOn();
    // ฿10,000 paid by card plus a linked hand-entered ฿1,000 Stripe refund: stay owes ฿12,675.
    const bookingId = await stay({ status: 'confirmed', amountPaid: 1_000_000, amountRefunded: 100_000, stripePaymentIntentId: 'pi_linked' });
    await t.run(async ctx => {
      await ctx.db.insert('bookingPayments', {
        bookingId, providerPaymentIntentId: 'pi_linked', origin: 'online', amount: 1_000_000, currency: 'THB', method: 'stripe',
        effectiveAt: now, recordedAt: now, recordedBy: 'system:stripe', refunded: 100_000, status: 'recorded',
      });
      await ctx.db.insert('bookingRefunds', {
        bookingId, amount: 100_000, currency: 'THB', method: 'stripe', reason: 'Manual refund', context: 'credit',
        effectiveAt: now, recordedAt: now, recordedBy: 'owner@example.com', idempotencyKey: 'manual-linked-1',
        netBefore: 1_000_000, netAfter: 900_000, providerChargeId: 'ch_linked', providerRefundId: 're_linked',
      });
    });
    const checkId = await sentCheck(bookingId);
    expect(await get(checkId)).toMatchObject({ amountMinor: 1_267_500 });
    // Stripe's signed refund webhook lands and waives the linked ฿1,000, lowering the stay's balance to ฿11,675.
    await t.mutation(internal.bookings.payments.stripe.recordRefund, {
      paymentIntentId: 'pi_linked', chargeId: 'ch_linked', eventId: 'evt_linked', eventCreated: Math.floor(now / 1000),
      amountRefunded: 100_000, amount: 1_000_000, currency: 'thb', refunds: [{ id: 're_linked', amount: 100_000, currency: 'thb' }],
    });
    await expect(confirm(checkId)).rejects.toThrow();
    expect(await owner.mutation(api.bookings.transferChecks.release, { checkId, note: 'Linked refund lowered balance' })).toEqual({ released: true, stayCancelled: false });
    expect(await get(checkId)).toMatchObject({ state: 'closed', closeReason: 'stay_changed' });
    expect(await get(bookingId)).toMatchObject({ status: 'confirmed' });
  });

  it('stops new transfers when the switch goes off but still checks one already sent', async () => {
    const { t, stay, get, turnOn, settings, begin, sent, confirm } = await setup();
    await turnOn();
    const bookingId = await stay();
    const { checkId } = await begin(bookingId);
    await settings({ stayGuestTransfer: false });
    await sent(bookingId, checkId);
    expect((await t.query(api.bookings.transferChecks.stayPayOptions, { bookingId, accessToken: TOKEN })).transfer).toMatchObject({ offered: false, blocker: 'off', check: { state: 'submitted' } });
    await expect(confirm(checkId)).resolves.toMatchObject({ status: 'confirmed' });
    await expect(begin(await stay({ guestPhoneDigits: '0811111111', guestPhone: '0811111111' }))).rejects.toThrow('not available');
    expect((await get(bookingId)).paymentStatus).toBe('paid');
  });
});

describe('a sent transfer waits for a person', () => {
  it('still takes the money when it reached the bank after the old deadline', async () => {
    const { stay, get, turnOn, sentCheck, confirm } = await setup();
    await turnOn();
    const bookingId = await stay();
    const checkId = await sentCheck(bookingId);
    now = (await get(checkId)).deadlineAt! + 5 * HOUR;
    expect(await confirm(checkId, { receivedAt: now - HOUR })).toMatchObject({ status: 'confirmed', replayed: false });
    expect(await get(bookingId)).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
  });

  it('a guest who only opened the bank details holds nothing past the date hold, however often they open them', async () => {
    const { t, stay, get, turnOn, begin } = await setup();
    await turnOn();
    const bookingId = await stay();
    const { checkId, holdUntil } = await begin(bookingId);
    now = start + HOUR;
    expect((await begin(bookingId)).holdUntil).toBe(holdUntil);
    now = holdUntil;
    expect(await t.mutation(internal.bookings.transferChecks.closeDueChecks, {})).toEqual({ closed: 1 });
    expect(await get(checkId)).toMatchObject({ state: 'closed', closeReason: 'not_sent' });
    expect(await get(bookingId)).toMatchObject({ status: 'cancelled' });
  });

  it('settles "sent" and the end of the date hold at the same moment one way or the other, never both', async () => {
    const { t, stay, get, turnOn, begin, sent } = await setup();
    await turnOn();
    const inTime = await stay();
    const first = await begin(inTime);
    now = first.holdUntil - 1;
    await sent(inTime, first.checkId);
    now = first.holdUntil;
    await t.mutation(internal.bookings.transferChecks.closeIfDue, { checkId: first.checkId });
    expect(await get(inTime)).toMatchObject({ status: 'pending', activeTransferCheckId: first.checkId });

    const tooLate = await stay({ guestPhone: '0877777777', guestPhoneDigits: '0877777777', createdAt: now, unpaidHoldExpiresAt: now + HOUR });
    const second = await begin(tooLate);
    now = second.holdUntil;
    await expect(sent(tooLate, second.checkId)).rejects.toThrow('time to pay this stay ended');
    await t.mutation(internal.bookings.transferChecks.closeIfDue, { checkId: second.checkId });
    expect(await get(tooLate)).toMatchObject({ status: 'cancelled' });
  });

  it('keeps the nights from a second guest until a person answers, then lets them go', async () => {
    const { t, owner, stay, turnOn, sentCheck } = await setup();
    await turnOn();
    const bookingId = await stay();
    await t.run(async ctx => { await blockBookingDates(ctx, (await ctx.db.get(bookingId))!, bookingId); });
    const checkId = await sentCheck(bookingId);
    now = start + 40 * HOUR;
    const second = () => owner.mutation(api.bookings.commands.createBooking.createBooking, {
      propertySlug: 'villa', guestName: 'Noah', guestPhone: '+66899999999', checkIn: '2026-12-02', checkOut: '2026-12-04', guests: 2, confirmed: true, notifyGuest: false,
    });
    await expect(second()).rejects.toThrow();
    await owner.mutation(api.bookings.transferChecks.release, { checkId });
    expect(await t.run(ctx => ctx.db.query('availability').collect())).toEqual([]);
    await expect(second()).resolves.toBeTruthy();
  });

  it('moves a waiting check on when it was looked at, so old ones never starve the sweep', async () => {
    const { t, stay, get, turnOn, sentCheck } = await setup();
    await turnOn();
    const checkId = await sentCheck(await stay());
    now = (await get(checkId)).dueAt;
    await t.mutation(internal.bookings.transferChecks.closeDueChecks, {});
    expect((await get(checkId)).dueAt).toBe(now + 24 * HOUR);
    // An unanswered one from before this release: its old job and the sweep find the same rule.
    await t.mutation(internal.bookings.transferChecks.closeIfDue, { checkId });
    expect(await get(checkId)).toMatchObject({ state: 'submitted', dueAt: now + 24 * HOUR });
  });

  it('counts what waits, oldest first, and says which waited more than a day', async () => {
    const { t, owner, stay, turnOn, begin, sentCheck } = await setup();
    await turnOn();
    const waiting = () => owner.query(api.bookings.transferChecks.waiting, {});
    expect(await waiting()).toEqual({ count: 0, more: false, rows: [] });
    const first = await sentCheck(await stay());
    now = start + HOUR;
    await begin(await stay({ guestPhone: '0866666666', guestPhoneDigits: '0866666666', guestName: 'Only looking', createdAt: now, unpaidHoldExpiresAt: now + HOUR }));
    const second = await sentCheck(await stay({ guestPhone: '0899999999', guestPhoneDigits: '0899999999', guestName: 'Noah', createdAt: now, unpaidHoldExpiresAt: now + 2 * HOUR }));
    now = start + 25 * HOUR;
    await t.mutation(internal.bookings.transferChecks.closeDueChecks, {});
    expect(await waiting()).toMatchObject({ count: 2, more: false, rows: [
      { checkId: first, guestName: 'Mia', villa: 'Villa', amountMinor: 2_167_500, submittedAt: start }, { checkId: second, guestName: 'Noah', submittedAt: start + HOUR },
    ] });
    // Only the branch whose till answers it.
    const otherBranch = await t.run(ctx => seedTestBranch(ctx, 'other'));
    await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'cashier@example.com', role: 'cashier', branchIds: [otherBranch] });
    const cashier = t.withIdentity({ emailVerified: true, email: 'cashier@example.com', tokenIdentifier: 'cashier' });
    await cashier.mutation(api.auth.staffAccess.claimInvite, {});
    expect(await cashier.query(api.bookings.transferChecks.waiting, {})).toEqual({ count: 0, more: false, rows: [] });
  });
});

describe('a transfer of another amount', () => {
  it('records a short one as part paid: the stay keeps its nights and owes the rest', async () => {
    const { t, owner, stay, get, turnOn, sentCheck, confirm, begin, ledgerTotal } = await setup();
    await turnOn();
    const bookingId = await stay();
    const checkId = await sentCheck(bookingId);
    // Only when staff said so: an amount typed by mistake is still refused.
    await expect(confirm(checkId, { amountMinor: 2_157_500 })).rejects.toThrow('exact amount');
    const args = { amountMinor: 2_157_500, otherAmount: true };
    expect(await confirm(checkId, args)).toMatchObject({ status: 'confirmed', replayed: false });
    const booking = await get(bookingId);
    expect(booking).toMatchObject({ status: 'confirmed', paymentStatus: 'pending', amountPaid: 2_157_500 });
    expect(booking.paidAt).toBeUndefined();
    expect(await ledgerTotal(bookingId)).toBe(2_157_500);
    expect(await get(checkId)).toMatchObject({ state: 'confirmed', credit: { amountMinor: 2_157_500 } });
    // The guest sees what came and what is left, and can pay it.
    expect((await t.query(api.bookings.transferChecks.stayPayOptions, { bookingId, accessToken: TOKEN })).transfer).toMatchObject({
      offered: true, check: { state: 'confirmed', amountMinor: 2_167_500, receivedMinor: 2_157_500, leftMinor: 10_000 },
    });
    expect(await t.query(api.bookings.bookings.getById, { id: bookingId, accessToken: TOKEN })).toMatchObject({ payState: 'payable', amountDue: 10_000 });
    expect((await owner.query(api.bookings.transferChecks.queue, {})).recent[0]).toMatchObject({ checkId, state: 'confirmed', owedMinor: 10_000 });
    // A lost reply is answered again; the same credit pays nothing twice.
    expect(await confirm(checkId, args)).toMatchObject({ replayed: true });
    const rest = await begin(bookingId);
    expect(rest).toMatchObject({ state: 'reserved', amountMinor: 10_000 });
    await t.mutation(api.bookings.transferChecks.markTransferSent, { bookingId, accessToken: TOKEN, checkId: rest.checkId });
    await expect(confirm(rest.checkId)).rejects.toThrow('already matched');
    await confirm(rest.checkId, { creditReference: 'FT 2611-1403-0009' });
    expect(await get(bookingId)).toMatchObject({ paymentStatus: 'paid', amountPaid: 2_167_500 });
    expect(await ledgerTotal(bookingId)).toBe(2_167_500);
  });

  it('never lets the clock take the nights of a part-paid stay', async () => {
    const { t, stay, get, turnOn, sentCheck, confirm } = await setup();
    await turnOn();
    const bookingId = await stay();
    const checkId = await sentCheck(bookingId);
    await confirm(checkId, { amountMinor: 100_000, otherAmount: true });
    now = start + 90 * 24 * HOUR;
    await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId, expectedRevision: (await get(bookingId)).revision ?? 0 });
    await t.mutation(internal.bookings.transferChecks.closeDueChecks, {});
    expect(await get(bookingId)).toMatchObject({ status: 'confirmed', amountPaid: 100_000 });
    expect((await t.run(ctx => ctx.db.query('availability').collect())).map(row => row.date).sort()).toEqual(['2026-12-01', '2026-12-02']);
  });

  it('posts what was asked when more came, and keeps the rest to resolve', async () => {
    const { t, owner, stay, get, turnOn, sentCheck, confirm, ledgerTotal } = await setup();
    await turnOn();
    const bookingId = await stay();
    const checkId = await sentCheck(bookingId);
    const args = { amountMinor: 2_267_500, otherAmount: true };
    await confirm(checkId, args);
    expect(await confirm(checkId, args)).toMatchObject({ replayed: true });
    expect(await get(bookingId)).toMatchObject({ status: 'confirmed', paymentStatus: 'paid', amountPaid: 2_167_500 });
    expect(await ledgerTotal(bookingId)).toBe(2_167_500);
    expect((await owner.query(api.bookings.transferChecks.queue, {})).exceptions).toMatchObject([{ checkId, amountMinor: 100_000, guestName: 'Mia' }]);
    expect(await t.run(ctx => ctx.db.query('guestTransferCredits').collect())).toHaveLength(1);
    // The bank reference is used up: neither another stay nor the list takes it again.
    await expect(owner.mutation(api.bookings.transferChecks.recordException, {
      checkId, creditReference: 'FT 2611-1403-0001', amountMinor: 100_000, receivedAt: now, note: 'Too much',
    })).rejects.toThrow('already matched');
  });

  it('keeps every other check: revision, bank reference, time and whole satang', async () => {
    const { stay, get, turnOn, sentCheck, confirm } = await setup();
    await turnOn();
    const bookingId = await stay();
    const checkId = await sentCheck(bookingId);
    const other = { amountMinor: 2_157_500, otherAmount: true };
    await expect(confirm(checkId, { ...other, amountMinor: 0 })).rejects.toThrow();
    await expect(confirm(checkId, { ...other, amountMinor: 10.5 })).rejects.toThrow();
    await expect(confirm(checkId, { ...other, expectedBookingRevision: 3 })).rejects.toThrow('changed since you opened it');
    await expect(confirm(checkId, { ...other, creditReference: '#1' })).rejects.toThrow('4–64 letters or digits');
    await expect(confirm(checkId, { ...other, receivedAt: start - HOUR })).rejects.toThrow('before the guest saw');
    expect(await get(bookingId)).toMatchObject({ status: 'pending', amountPaid: 0, activeTransferCheckId: checkId });
  });
});

describe('correcting the amount of a confirmed transfer', () => {
  type World = Awaited<ReturnType<typeof setup>>;
  const correct = async (w: World, checkId: Id<'guestTransferChecks'>, amountMinor: number, extra: Record<string, unknown> = {}, as = w.owner) => {
    const booking = await w.get((await w.get(checkId)).bookingId!);
    return as.mutation(api.bookings.transferChecks.correctAmount, { checkId, expectedBookingRevision: booking.revision ?? 0, amountMinor, reason: 'Typed one zero too many', ...extra });
  };
  const payments = (w: World, bookingId: Id<'bookings'>) => w.t.run(ctx => ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', bookingId)).collect());
  const credits = (w: World) => w.t.run(ctx => ctx.db.query('guestTransferCredits').collect());
  const guestSees = async (w: World, bookingId: Id<'bookings'>) => (await w.t.query(api.bookings.transferChecks.stayPayOptions, { bookingId, accessToken: TOKEN })).transfer.check;
  const recent = async (w: World) => (await w.owner.query(api.bookings.transferChecks.queue, {})).recent[0];
  async function confirmed(amountMinor: number, extra: Record<string, unknown> = {}) {
    const w = await setup();
    await w.turnOn();
    const bookingId = await w.stay();
    const checkId = await w.sentCheck(bookingId);
    await w.confirm(checkId, { amountMinor, otherAmount: true, ...extra });
    return { w, bookingId, checkId };
  }

  it('puts an amount that was too large right in one save, with both payments in the history', async () => {
    const { w, bookingId, checkId } = await confirmed(2_000_000);
    now += HOUR;
    expect(await correct(w, checkId, 200_000)).toEqual({ replayed: false });
    expect(await w.get(bookingId)).toMatchObject({ status: 'confirmed', paymentStatus: 'pending', amountPaid: 200_000 });
    expect(await w.ledgerTotal(bookingId)).toBe(200_000);
    const evidence = { checkId, creditKey: 'FT261114030001', receivedAt: start };
    expect(await payments(w, bookingId)).toMatchObject([
      { amount: 2_000_000, status: 'cancelled', cancelledBy: 'owner@example.com', cancelReason: 'Typed one zero too many', bankEvidence: evidence },
      { amount: 200_000, status: 'recorded', method: 'transfer', effectiveAt: start, bankEvidence: evidence },
    ]);
    expect(await w.get(checkId)).toMatchObject({ state: 'confirmed', creditKey: 'FT261114030001', credit: { reference: 'FT 2611-1403-0001', amountMinor: 200_000 } });
    expect(await guestSees(w, bookingId)).toMatchObject({ receivedMinor: 200_000, leftMinor: 1_967_500 });
    expect(await recent(w)).toMatchObject({ postedMinor: 200_000, owedMinor: 1_967_500 });
    const history = await w.t.run(ctx => ctx.db.query('recordChanges').collect());
    expect(history.filter(row => row.entityId === checkId).slice(-1)[0]).toMatchObject({ kind: 'corrected', reason: 'Typed one zero too many', actor: 'owner@example.com' });
    expect(history.filter(row => row.entityId === bookingId).map(row => row.kind).slice(-2)).toEqual(['payment_cancelled', 'payment_recorded']);
  });

  it('puts an amount that was too small right, up to paid in full', async () => {
    const { w, bookingId, checkId } = await confirmed(216_750);
    await correct(w, checkId, 2_167_500);
    expect(await w.get(bookingId)).toMatchObject({ paymentStatus: 'paid', amountPaid: 2_167_500 });
    expect(await guestSees(w, bookingId)).toMatchObject({ receivedMinor: 2_167_500, leftMinor: 0 });
  });

  it('takes back the money to resolve that a wrong amount left, and lists what is really extra', async () => {
    const { w, bookingId, checkId } = await confirmed(21_675_000);
    expect(await credits(w)).toMatchObject([{ amountMinor: 19_507_500, status: 'open' }]);
    await correct(w, checkId, 2_267_500);
    expect(await w.get(bookingId)).toMatchObject({ paymentStatus: 'paid', amountPaid: 2_167_500 });
    expect(await credits(w)).toMatchObject([
      { amountMinor: 19_507_500, status: 'resolved', resolution: { by: 'owner@example.com' } }, { amountMinor: 100_000, status: 'open', checkId, bookingId },
    ]);
    await correct(w, checkId, 2_167_500, { reason: 'Read the wrong line' });
    expect((await credits(w)).map(row => row.status)).toEqual(['resolved', 'resolved']);
    expect(await w.ledgerTotal(bookingId)).toBe(2_167_500);
  });

  it('applies a correction that is sent twice once', async () => {
    const { w, bookingId, checkId } = await confirmed(2_000_000);
    const expectedBookingRevision = (await w.get(bookingId)).revision ?? 0;
    const both = await Promise.all([correct(w, checkId, 200_000, { expectedBookingRevision }), correct(w, checkId, 200_000, { expectedBookingRevision })]);
    expect(both.map(row => row.replayed).sort()).toEqual([false, true]);
    expect(await payments(w, bookingId)).toHaveLength(2);
    // Another amount from the same old page is not applied on top.
    await expect(correct(w, checkId, 300_000, { expectedBookingRevision })).rejects.toThrow('changed since you opened it');
    // Once more later: the same reference can be put right again.
    await correct(w, checkId, 210_000);
    expect((await payments(w, bookingId)).map(row => [row.amount, row.status])).toEqual([[2_000_000, 'cancelled'], [200_000, 'cancelled'], [210_000, 'recorded']]);
  });

  it('records the right amount after somebody already cancelled the wrong payment', async () => {
    const { w, bookingId, checkId } = await confirmed(2_000_000);
    const [wrong] = await payments(w, bookingId);
    await w.owner.mutation(api.bookings.commands.cancelPayment.cancelPayment, { bookingId, expectedRevision: (await w.get(bookingId)).revision ?? 0, paymentId: wrong._id, reason: 'Typed wrong' });
    // The guest is not told we received money that is no longer on the stay.
    expect(await guestSees(w, bookingId)).toMatchObject({ receivedMinor: 0, leftMinor: 2_167_500 });
    expect(await recent(w)).toMatchObject({ postedMinor: 0 });
    // The same amount again is a real entry here: no live payment carries it.
    expect(await correct(w, checkId, 2_000_000)).toEqual({ replayed: false });
    await correct(w, checkId, 200_000);
    expect(await w.get(bookingId)).toMatchObject({ amountPaid: 200_000 });
    expect(await w.ledgerTotal(bookingId)).toBe(200_000);
  });

  it('keeps every other payment, and never says paid while money is owed', async () => {
    const { w, bookingId, checkId } = await confirmed(500_000);
    const second = await w.sentCheck(bookingId);
    await w.confirm(second, { creditReference: 'FT-SECOND-1' });
    expect((await w.get(bookingId)).paymentStatus).toBe('paid');
    await correct(w, checkId, 50_000);
    expect(await w.get(bookingId)).toMatchObject({ paymentStatus: 'pending', amountPaid: 1_717_500 });
    // What was received is everything on the stay, so received and left make the price.
    expect(await guestSees(w, bookingId)).toMatchObject({ receivedMinor: 1_717_500, leftMinor: 450_000 });
  });

  it('refuses what is not a correction, in plain words, and changes nothing', async () => {
    const { w, bookingId, checkId } = await confirmed(2_000_000);
    const before = await w.get(bookingId);
    await expect(correct(w, checkId, 0)).rejects.toThrow('amount that arrived');
    await expect(correct(w, checkId, 10.5)).rejects.toThrow('amount that arrived');
    await expect(correct(w, checkId, 200_000, { reason: '  ' })).rejects.toThrow('Reason');
    await expect(correct(w, checkId, 200_000, { expectedBookingRevision: 99 })).rejects.toThrow('changed since you opened it');
    const rest = await w.begin(bookingId);
    await expect(correct(w, checkId, 200_000)).rejects.toThrow('waiting for staff to check');
    await w.owner.mutation(api.bookings.transferChecks.release, { checkId: rest.checkId });
    await expect(correct(w, rest.checkId, 200_000)).rejects.toThrow('confirmed');
    expect(await payments(w, bookingId)).toHaveLength(1);
    // Money was already given back from it: the refund is the record.
    await w.t.run(async ctx => { await ctx.db.patch((await ctx.db.query('bookingPayments').first())!._id, { refunded: 100 }); });
    await expect(correct(w, checkId, 200_000)).rejects.toThrow('refunded');
    await w.t.run(ctx => ctx.db.patch(bookingId, { status: 'cancelled' }));
    await expect(correct(w, checkId, 200_000)).rejects.toThrow('cancelled');
    expect((await w.get(bookingId)).amountPaid).toBe(before.amountPaid);
  });

  it('is for who approves refunds and may confirm a transfer, on their own branch', async () => {
    const { w, checkId } = await confirmed(2_000_000);
    const signIn = async (email: string, role: 'cashier' | 'manager', branchId: Id<'branches'>) => {
      await w.owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email, role, branchIds: [branchId] });
      const person = w.t.withIdentity({ emailVerified: true, email, tokenIdentifier: email });
      await person.mutation(api.auth.staffAccess.claimInvite, {});
      return person;
    };
    const otherBranch = await w.t.run(ctx => seedTestBranch(ctx, 'other'));
    await expect(correct(w, checkId, 200_000, {}, w.t as never)).rejects.toThrow();
    await expect(correct(w, checkId, 200_000, {}, await signIn('away@example.com', 'manager', otherBranch))).rejects.toThrow('not found');
    await expect(correct(w, checkId, 200_000, {}, await signIn('cashier@example.com', 'cashier', w.branchId))).rejects.toThrow('Only someone who approves refunds');
    await expect(correct(w, checkId, 200_000, {}, await signIn('manager@example.com', 'manager', w.branchId))).resolves.toEqual({ replayed: false });
  });
});

describe('what the guest is told after a part payment', () => {
  const EMAIL = { guestEmail: 'mia@example.com', guestEmailNormalized: 'mia@example.com' };
  type World = Awaited<ReturnType<typeof setup>>;
  const mail = (w: World, bookingId: Id<'bookings'>, kind: 'stay_confirmed' | 'booking_update', locale: 'en' | 'th' = 'en') => w.t.run(async ctx => {
    const settings = await getEffectiveSettings(ctx);
    return bookingEmail(kind, locale, await stayEmailFacts(ctx, (await ctx.db.get(bookingId))!, settings, { kind, locale, tripLink: null }), settings);
  });
  const queued = (w: World) => w.t.run(async ctx => [
    ...(await ctx.db.query('guestEmailDeliveries').collect()).map(row => row.kind),
    ...(await ctx.db.system.query('_scheduled_functions').collect()).filter(row => row.name.includes('sendBookingUpdated')).map(() => 'update asked'),
  ].filter(kind => kind !== 'owner_confirmed'));
  beforeEach(() => { vi.stubEnv('SITE_URL', 'https://resort.example'); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('says the stay is confirmed, what came, what is left and where to pay it', async () => {
    const w = await setup();
    await w.turnOn();
    const bookingId = await w.stay(EMAIL);
    await w.confirm(await w.sentCheck(bookingId), { amountMinor: 500_000, otherAmount: true });
    const { subject, text } = await mail(w, bookingId, 'stay_confirmed');
    expect(subject).toContain('is confirmed');
    expect(text).not.toContain("You're booked");
    expect(text).toContain('We received ฿5,000 and your stay at Villa is confirmed. ฿16,675 is still to pay.');
    expect(text).toMatch(new RegExp(`Pay the rest: https://resort\\.example/booking/pay\\?bookingId=${bookingId}&token=${TOKEN}`));
    expect((await mail(w, bookingId, 'stay_confirmed', 'th')).text).toContain('https://resort.example/th/booking/pay');
    expect(await queued(w)).toEqual(['stay_confirmed']);
  });

  it('keeps the usual words when all is paid, or nothing yet', async () => {
    const w = await setup();
    await w.turnOn();
    const bookingId = await w.stay({ ...EMAIL, status: 'confirmed' });
    expect((await mail(w, bookingId, 'stay_confirmed')).text).toContain("You're booked");
    await w.confirm(await w.sentCheck(bookingId));
    const { text } = await mail(w, bookingId, 'stay_confirmed');
    expect(text).toContain("You're booked");
    expect(text).not.toContain('still to pay');
  });

  it('sends the new numbers after a second part payment and after a correction, but nothing to a guest without emails', async () => {
    const w = await setup();
    await w.turnOn();
    const bookingId = await w.stay(EMAIL);
    const checkId = await w.sentCheck(bookingId);
    await w.confirm(checkId, { amountMinor: 500_000, otherAmount: true });
    await w.confirm(await w.sentCheck(bookingId), { amountMinor: 700_000, otherAmount: true, creditReference: 'FT-SECOND-1' });
    expect(await queued(w)).toEqual(['stay_confirmed', 'update asked']);
    const right = async (amountMinor: number) => w.owner.mutation(api.bookings.transferChecks.correctAmount, { checkId, expectedBookingRevision: (await w.get(bookingId)).revision ?? 0, amountMinor, reason: 'Typed wrong' });
    await right(50_000);
    expect(await queued(w)).toEqual(['stay_confirmed', 'update asked', 'update asked']);
    const { text } = await mail(w, bookingId, 'booking_update');
    expect(text).toContain('Paid so far: ฿7,500');
    expect(text).toContain('Balance due: ฿14,175');
    expect(text).toContain('Pay the rest: https://resort.example/booking/pay');
    await w.t.run(ctx => ctx.db.patch(bookingId, { guestEmailsOff: true }));
    await right(60_000);
    expect(await queued(w)).toHaveLength(3);
  });
});

describe('part payments and corrections elsewhere', () => {
  async function twoParts() {
    const w = await setup();
    await w.turnOn();
    const bookingId = await w.stay();
    await w.confirm(await w.sentCheck(bookingId), { amountMinor: 500_000, otherAmount: true });
    await w.confirm(await w.sentCheck(bookingId), { amountMinor: 700_000, otherAmount: true, creditReference: 'FT-SECOND-1' });
    const revision = async () => (await w.get(bookingId)).revision ?? 0;
    return { w, bookingId, revision };
  }

  it('cancelling one of two part payments leaves the stay part paid, never paid', async () => {
    const { w, bookingId, revision } = await twoParts();
    const [, second] = await w.t.run(ctx => ctx.db.query('bookingPayments').collect());
    await w.owner.mutation(api.bookings.commands.cancelPayment.cancelPayment, { bookingId, expectedRevision: await revision(), paymentId: second._id, reason: 'Wrong stay' });
    const booking = await w.get(bookingId);
    expect(booking).toMatchObject({ status: 'confirmed', paymentStatus: 'pending', amountPaid: 500_000 });
    expect(booking.paidAt).toBeUndefined();
    expect(await w.t.query(api.bookings.bookings.getById, { id: bookingId, accessToken: TOKEN })).toMatchObject({ payState: 'payable', amountDue: 1_667_500 });
  });

  it('reopening a cancelled part-paid stay leaves it part paid', async () => {
    const { w, bookingId, revision } = await twoParts();
    await w.t.run(ctx => ctx.db.patch(bookingId, { status: 'cancelled', cancelledAt: now }));
    await w.owner.mutation(api.bookings.commands.reopenBooking.reopenBooking, { bookingId, expectedRevision: await revision(), confirmed: true, reason: 'Cancelled by mistake' });
    expect(await w.get(bookingId)).toMatchObject({ status: 'confirmed', paymentStatus: 'pending', amountPaid: 1_200_000 });
  });
});

describe('guest bank transfer for bills next to stays (W1b-2)', () => {
  const GIFT = { kind: 'gift' as const, offerVersion: 1, giftOrderKey: 'gift-order-1' };
  /** A guest's bill with a payer (phone only, as a stay's guest), and online bill payment switched on. */
  async function bill(s: Awaited<ReturnType<typeof setup>>, phoneDigits: string) {
    await s.settings({ transferAccount: ACCOUNT, stayGuestTransfer: true, guestOrderPay: true });
    const { orderId } = await s.owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Sunset dinner', price: 60_000 } });
    await s.t.run(async ctx => {
      const customerId = await ctx.db.insert('customers', { name: 'Mia', phone: phoneDigits, phoneDigits, revision: 0, createdBy: 'owner', createdAt: 1, updatedAt: 1 });
      await ctx.db.patch(orderId, { customerId });
    });
    const begin = (attemptKey = 'guest-bill-1') => s.t.run(ctx => startOrderTransfer(ctx, { orderId, attemptKey, saleOrigin: 'guest_web', locale: 'th', source: GIFT }));
    const sent = (attemptKey = 'guest-bill-1') => s.t.run(ctx => markOrderTransferSent(ctx, attemptKey));
    const settle = async (checkId: Id<'guestTransferChecks'>, creditReference: string) => s.owner.mutation(api.pos.commands.settleOrder.settleTransferCheck, {
      checkId, expectedBookingRevision: (await s.get(checkId)).bookingRevision, amountMinor: 60_000, creditReference, receivedAt: now,
    });
    return { orderId, begin, sent, settle };
  }

  it('shows no account for a bill while the same guest has a stay transfer waiting for staff (MINOR-5)', async () => {
    const s = await setup();
    await s.turnOn();
    const stayCheck = await s.sentCheck(await s.stay());
    const b = await bill(s, '0812345678');
    await expect(b.begin()).rejects.toThrow('still checking another bank transfer');
    // Nothing was kept: no check, no held bill.
    expect(await s.t.run(ctx => ctx.db.query('guestTransferChecks').collect())).toHaveLength(1);
    expect((await s.get(b.orderId)).activeOnlineAttemptId).toBeUndefined();
    await s.confirm(stayCheck);
    await expect(b.begin()).resolves.toMatchObject({ state: 'reserved', amountMinor: 60_000 });
  });

  it('lets one bank credit pay only one stay or bill within the account, whichever came first', async () => {
    const s = await setup();
    await s.turnOn();
    const firstStay = await s.sentCheck(await s.stay());
    const b = await bill(s, '0899999999');
    const { checkId } = await b.begin();
    await b.sent();
    await s.confirm(firstStay, { creditReference: 'FT 2611-1403-0001' });
    // A stay's credit never pays a bill...
    await expect(b.settle(checkId, 'ft-2611-1403-0001')).rejects.toThrow('already matched');
    await expect(b.settle(checkId, 'FT 2611-1403-0002')).resolves.toMatchObject({ status: 'confirmed', orderId: b.orderId });
    // ...and a bill's credit never pays a stay, nor is it recorded again as an exception.
    const secondStay = await s.sentCheck(await s.stay({ guestPhone: '0877777777', guestPhoneDigits: '0877777777', guestName: 'Noah', checkIn: '2026-12-05', checkOut: '2026-12-07' }));
    await expect(s.confirm(secondStay, { creditReference: 'FT 2611-1403-0002' })).rejects.toThrow('already matched');
    await expect(s.owner.mutation(api.bookings.transferChecks.recordException, {
      creditReference: 'FT 2611-1403-0002', amountMinor: 60_000, receivedAt: now, note: 'Extra money',
    })).rejects.toThrow('already matched');
  });
});
