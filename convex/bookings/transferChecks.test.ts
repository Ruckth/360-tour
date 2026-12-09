// @vitest-environment edge-runtime

import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import schema from '../schema';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { guestLocaleOf } from './private/bookingWrites';
import { resolveCommerceSettings } from '../commerce/model';
import { writeBooking } from './private/money';
import { markOrderTransferSent, startOrderTransfer } from '../pos/private/onlinePayment';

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
  return { t, owner, branchId, propertyId, stay, get, settings, turnOn, begin, sent, confirm, sentCheck };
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

  it('tells the owner when the till or branch keeps transfer from guests, even with the switch on', async () => {
    const { t, owner, branchId, turnOn } = await setup();
    await turnOn();
    await t.run(ctx => ctx.db.insert('commerceSettings', { key: 'default', ...resolveCommerceSettings(null), paymentsMode: 'attempts' }));
    expect((await owner.query(api.settings.guestPayments.get, {})).readiness.transfer).toBe('till_mode');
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
      hosted: { card: false, promptpay: { offered: false, blocker: 'off' }, processing: false },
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
  it('reserves the exact amount, freezes the check window once and posts a till receipt when staff find the money', async () => {
    const { t, owner, stay, get, turnOn, begin, sent, confirm } = await setup();
    await turnOn();
    const bookingId = await stay();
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
    expect(await t.query(api.bookings.bookings.getById, { id: bookingId, accessToken: TOKEN })).toMatchObject({ payState: 'payable', holdExpiresAt: submitted.holdUntil });

    const result = await confirm(view.checkId);
    expect(result).toMatchObject({ status: 'confirmed', replayed: false });
    const booking = await get(bookingId);
    expect(booking).toMatchObject({ paymentStatus: 'paid' });
    expect(booking.activeTransferCheckId).toBeUndefined();
    const order = await get(result.orderId);
    expect(order).toMatchObject({ status: 'paid', receiptNumber: result.receiptNumber });
    const receipt = `R-${String(result.receiptNumber).padStart(6, '0')}`;
    const payment = await t.run(ctx => ctx.db.query('bookingPayments').withIndex('by_orderId', q => q.eq('orderId', result.orderId)).unique());
    expect(payment).toMatchObject({ amount: 2_167_500, bankEvidence: { checkId: view.checkId, creditKey: 'FT261114030001', accountKey: '1234567890' } });
    const orderPayments = await t.run(ctx => ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', result.orderId)).collect());
    expect(orderPayments.map(({ method, amount }) => ({ method, amount }))).toEqual([{ method: 'transfer', amount: 2_167_500 }]);
    // The guest page, the guest booking and the staff list read the receipt from the settled till order.
    expect((await t.query(api.bookings.transferChecks.stayPayOptions, { bookingId, accessToken: TOKEN })).transfer.check).toMatchObject({ state: 'confirmed', receiptNumber: receipt });
    expect(booking.receiptNumber).not.toBe(receipt);
    expect(await t.query(api.bookings.bookings.getById, { id: bookingId, accessToken: TOKEN })).toMatchObject({ payState: 'settled', receiptNumber: receipt });
    expect((await owner.query(api.bookings.transferChecks.queue, {})).recent[0]).toMatchObject({ checkId: view.checkId, state: 'confirmed', receiptNumber: receipt });
  });

  it('replays a lost settlement reply and never re-approves with another credit or amount', async () => {
    const { stay, turnOn, sentCheck, confirm, t } = await setup();
    await turnOn();
    const bookingId = await stay();
    const checkId = await sentCheck(bookingId);
    const first = await confirm(checkId);
    expect(await confirm(checkId, { expectedBookingRevision: 99 })).toEqual({ ...first, replayed: true });
    await expect(confirm(checkId, { creditReference: 'FT-OTHER-0002' })).rejects.toThrow('already confirmed');
    await expect(confirm(checkId, { amountMinor: 2_167_400 })).rejects.toThrow('already confirmed');
    expect(await t.run(ctx => ctx.db.query('orderPayments').collect())).toHaveLength(1);
  });

  it('refuses a credit that is not the exact amount, too early, late or for a changed stay', async () => {
    const { stay, get, turnOn, sentCheck, confirm } = await setup();
    await turnOn();
    const bookingId = await stay();
    const checkId = await sentCheck(bookingId);
    await expect(confirm(checkId, { amountMinor: 2_167_400 })).rejects.toThrow('exact amount');
    await expect(confirm(checkId, { receivedAt: start - HOUR })).rejects.toThrow('before the guest saw');
    await expect(confirm(checkId, { receivedAt: now + HOUR })).rejects.toThrow('cannot be in the future');
    await expect(confirm(checkId, { expectedBookingRevision: 3 })).rejects.toThrow('changed since you opened it');
    await expect(confirm(checkId, { creditReference: '#1' })).rejects.toThrow('4–64 letters or digits');
    now = (await get(checkId)).deadlineAt! + 1;
    await expect(confirm(checkId, { receivedAt: now })).rejects.toThrow('after the check window');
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

  it('moves other items on a mixed till bill to their own bill, so the receipt carries the room charge only', async () => {
    const { t, owner, stay, get, turnOn, sentCheck, confirm } = await setup();
    await turnOn();
    const bookingId = await stay({ status: 'confirmed', confirmationCode: 'CONF-1' });
    const { orderId } = await owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId });
    await owner.mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Water', price: 5_000 } });
    const checkId = await sentCheck(bookingId);
    expect((await get(checkId)).reference).toBe('CONF-1');
    const result = await confirm(checkId);
    expect(result).toMatchObject({ status: 'confirmed', orderId });
    expect(await get(orderId)).toMatchObject({ status: 'paid', total: 2_167_500 });
    const lines = await t.run(ctx => ctx.db.query('orderLines').collect());
    expect(lines.filter(line => line.orderId === orderId).map(line => line.kind)).toEqual(['booking']);
    const water = lines.find(line => line.name === 'Water')!;
    expect(await get(water.orderId)).toMatchObject({ status: 'draft', bookingId, parentOrderId: orderId, total: 5_000 });
    expect(await get(bookingId)).toMatchObject({ paymentStatus: 'paid' });
  });

  it('adds a later stay’s extras to the Shop & spa bill an earlier transfer split off', async () => {
    const { t, owner, stay, get, turnOn, sentCheck, confirm } = await setup();
    await turnOn();
    const bookingId = await stay({ status: 'confirmed', confirmationCode: 'CONF-2' });
    const { orderId } = await owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId });
    await owner.mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Water', price: 5_000 } });
    await confirm(await sentCheck(bookingId));
    const line = (name: string) => t.run(ctx => ctx.db.query('orderLines').collect()).then(rows => rows.find(row => row.name === name)!);
    const shopId = (await line('Water')).orderId;
    // The stay grows by a night; its next till bill also sells a towel.
    await t.run(ctx => ctx.db.patch(bookingId, { checkOut: '2026-12-04', nights: 3, subtotal: 3_000_000, total: 3_000_000 }));
    const next = await owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId });
    expect(next.orderId).not.toBe(orderId);
    await owner.mutation(api.pos.commands.addItem.addItem, { orderId: next.orderId, item: { kind: 'extra', name: 'Towel', price: 30_000 } });
    now += HOUR;
    await confirm(await sentCheck(bookingId), { creditReference: 'FT 2611-1403-0002' });
    expect((await line('Towel')).orderId).toBe(shopId);
    expect(await get(shopId)).toMatchObject({ status: 'draft', total: 35_000 });
    expect(await get(next.orderId)).toMatchObject({ status: 'paid' });
    expect(await get(bookingId)).toMatchObject({ amountPaid: 3_000_000, paymentStatus: 'paid' });
    expect(await t.run(ctx => ctx.db.query('orders').collect())).toHaveLength(3);
  });

  it('opens a fresh Shop & spa bill when joining the earlier one would exceed MAX_ORDER or is unreadable by the cashier', async () => {
    const { t, owner, branchId, stay, get, turnOn, sentCheck, confirm } = await setup();
    await turnOn();
    // Case 1: joined subtotal exceeds MAX_ORDER (1,000,000,000 satang).
    const bigStay = await stay({ status: 'confirmed', confirmationCode: 'CONF-MAX' });
    const first = await owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId: bigStay });
    // Put ฿9,900,000 (990,000,000 satang) on the bill before the first split.
    for (let i = 0; i < 10; i += 1) {
      await owner.mutation(api.pos.commands.addItem.addItem, { orderId: first.orderId, item: { kind: 'extra', name: 'Charter', price: 99_000_000 } });
    }
    await confirm(await sentCheck(bigStay), { creditReference: 'FT 2611-1403-0101' });
    const lineByName = (name: string) => t.run(ctx => ctx.db.query('orderLines').collect()).then(rows => rows.find(row => row.name === name)!);
    const shop1 = (await lineByName('Charter')).orderId;
    await t.run(ctx => ctx.db.patch(bigStay, { checkOut: '2026-12-04', nights: 3, subtotal: 3_000_000, total: 3_000_000 }));
    const second = await owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId: bigStay });
    await owner.mutation(api.pos.commands.addItem.addItem, { orderId: second.orderId, item: { kind: 'extra', name: 'Upgrade', price: 20_000_000 } });
    now += HOUR;
    await confirm(await sentCheck(bigStay), { creditReference: 'FT 2611-1403-0102' });
    const shop2 = (await lineByName('Upgrade')).orderId;
    expect(shop2).not.toBe(shop1);
    expect(await get(shop1)).toMatchObject({ status: 'draft', total: 990_000_000 });
    expect(await get(shop2)).toMatchObject({ status: 'draft', total: 20_000_000 });

    // Case 2: earlier shop bill belongs to a branch the cashier cannot read.
    const otherBranch = await t.run(ctx => seedTestBranch(ctx, 'north'));
    await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'cashier-join@example.com', role: 'cashier', branchIds: [branchId] });
    const cashier = t.withIdentity({ emailVerified: true, email: 'cashier-join@example.com', tokenIdentifier: 'cashier-join' });
    await cashier.mutation(api.auth.staffAccess.claimInvite, {});
    const branchStay = await stay({
      status: 'confirmed', confirmationCode: 'CONF-BR', guestPhone: '0844444444', guestPhoneDigits: '0844444444', checkIn: '2026-12-15', checkOut: '2026-12-17',
    });
    const b1 = await owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId: branchStay });
    await owner.mutation(api.pos.commands.addItem.addItem, { orderId: b1.orderId, item: { kind: 'extra', name: 'Spa', price: 10_000 } });
    await confirm(await sentCheck(branchStay), { creditReference: 'FT 2611-1403-0103' });
    const otherBranchShop = (await lineByName('Spa')).orderId;
    await t.run(ctx => ctx.db.patch(otherBranchShop, { stockBranchId: otherBranch }));
    await t.run(ctx => ctx.db.patch(branchStay, { checkOut: '2026-12-18', nights: 3, subtotal: 3_000_000, total: 3_000_000 }));
    const b2 = await owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId: branchStay });
    await owner.mutation(api.pos.commands.addItem.addItem, { orderId: b2.orderId, item: { kind: 'extra', name: 'Juice', price: 5_000 } });
    now += HOUR;
    await confirm(await sentCheck(branchStay), { creditReference: 'FT 2611-1403-0104' }, cashier);
    const cashierShop = (await lineByName('Juice')).orderId;
    expect(cashierShop).not.toBe(otherBranchShop);
    expect(await get(cashierShop)).toMatchObject({ status: 'draft', total: 5_000 });
    expect(await get(otherBranchShop)).toMatchObject({ status: 'draft', total: 10_000 });
  });

  it('refuses a till bill that also charges another stay, and changes nothing', async () => {
    const { t, owner, stay, get, turnOn, sentCheck, confirm } = await setup();
    await turnOn();
    const bookingId = await stay({ status: 'confirmed' });
    const otherStay = await stay({ status: 'confirmed', checkIn: '2026-12-10', checkOut: '2026-12-12', guestPhoneDigits: '0866666666', guestPhone: '0866666666' });
    const { orderId } = await owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId });
    await owner.mutation(api.pos.commands.attach.attach, { orderId, bookingId: otherStay });
    const checkId = await sentCheck(bookingId);
    await expect(confirm(checkId)).rejects.toThrow('also charges another stay');
    expect(await get(orderId)).toMatchObject({ status: 'draft' });
    expect(await t.run(ctx => ctx.db.query('orders').collect())).toHaveLength(1);
    expect(await get(bookingId)).toMatchObject({ activeTransferCheckId: checkId });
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

  it('keeps a sent transfer past the hold, closes it once at the frozen deadline and keeps late money as an exception', async () => {
    const { t, owner, stay, get, turnOn, sentCheck, confirm } = await setup();
    await turnOn();
    const bookingId = await stay();
    const checkId = await sentCheck(bookingId);
    const { deadlineAt } = await get(checkId);
    now = start + 3 * HOUR;
    await t.mutation(internal.bookings.transferChecks.closeDueChecks, {});
    expect(await get(bookingId)).toMatchObject({ status: 'pending', activeTransferCheckId: checkId });
    now = deadlineAt! + 1;
    expect(await t.mutation(internal.bookings.transferChecks.closeDueChecks, {})).toEqual({ closed: 1 });
    expect(await t.mutation(internal.bookings.transferChecks.closeDueChecks, {})).toEqual({ closed: 0 });
    expect(await get(checkId)).toMatchObject({ state: 'closed', closeReason: 'deadline' });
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
