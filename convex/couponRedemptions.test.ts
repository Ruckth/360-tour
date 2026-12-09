// @vitest-environment edge-runtime
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { holdCouponRedemption } from './marketing/couponRedemptions';
import { writeBooking } from './bookings/private/money';
import { createBookingRecord } from './bookings/private/bookingWrites';

const modules = import.meta.glob('./**/*.ts');
const email = 'admin@example.com';
const NOW = Date.parse('2026-11-07T10:00:00Z');
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
});
afterEach(() => { vi.restoreAllMocks(); });

type Limits = { usageLimit?: number; discountBudget?: number; maxSaving?: number; minNights?: number; percent?: number };
async function setup(limits: Limits = {}) {
  const t = convexTest(schema, modules);
  const admin = await asTestOwner(t, { emailVerified: true, email, tokenIdentifier: 'admin' });
  const propertyId = await t.run(ctx => ctx.db.insert('properties', {
    slug: 'mossbell', name: 'Mossbell Garden Suite', tagline: '', description: '', pricePerNight: 450000, currency: 'THB', maxGuests: 2,
    bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 1500, status: 'active'
  }));
  const rules = {
    code: 'DCNT-F1-20', benefit: { kind: 'percent' as const, percent: limits.percent ?? 2000 }, scope: 'accommodation' as const,
    bookFrom: '2026-11-01', bookTo: '2026-11-30', stayFrom: '2026-11-01', stayTo: '2026-12-20',
    minNights: limits.minNights ?? 2, maxSaving: limits.maxSaving ?? 300000, usageLimit: limits.usageLimit ?? 500,
    discountBudget: limits.discountBudget ?? 8000000
  };
  const { couponId } = await admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, rules);
  await admin.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId, status: 'active' });
  const input = { propertySlug: 'mossbell', guestName: 'Mia', guestPhone: '+66811112222', guestEmail: 'mia@example.com', checkIn: '2026-11-10', checkOut: '2026-11-12', guests: 2, couponCode: ' dcnt-f1-20 ' };
  const get = async (id: Id<'bookings'>) => (await t.run(ctx => ctx.db.get(id)))!;
  const coupon = async () => (await t.run(ctx => ctx.db.get(couponId)))!;
  const row = async (id: Id<'bookings'>) => (await t.run(ctx => ctx.db.query('couponRedemptions').withIndex('by_bookingId', q => q.eq('bookingId', id)).unique()))!;
  const create = (changes: Partial<typeof input> = {}) => admin.mutation(api.bookings.commands.createBooking.createBooking, { ...input, notifyGuest: false, ...changes });
  const web = (changes: Partial<typeof input> = {}) => t.mutation(api.bookings.bookings.create, { ...input, ...changes });
  const edit = async (id: Id<'bookings'>, changes: { checkIn?: string; checkOut?: string; guests?: number; propertyId?: Id<'properties'>; priceOverride?: null | { total: number; reason: string }; expectedPrice?: { total: number; currency: string } } = {}) => {
    const b = await get(id);
    return admin.mutation(api.bookings.commands.editBooking.editBooking, { bookingId: id, expectedRevision: b.revision ?? 0, propertyId: b.propertyId, checkIn: b.checkIn, checkOut: b.checkOut, guests: b.guests, guestName: b.guestName, guestPhone: b.guestPhone, guestEmail: b.guestEmail, notifyGuest: false, ...changes });
  };
  const pay = async (id: Id<'bookings'>) => {
    const b = await get(id);
    return admin.mutation(api.bookings.commands.recordPayment.recordPayment, { bookingId: id, expectedRevision: b.revision ?? 0, expectedAmount: b.total - (b.amountPaid ?? 0), method: 'cash', idempotencyKey: `manual-${id}`, notifyGuest: false });
  };
  const cancel = async (id: Id<'bookings'>) => admin.mutation(api.bookings.commands.cancelStay.cancelStay, { bookingId: id, expectedRevision: (await get(id)).revision ?? 0, reason: 'Guest cancelled', notifyGuest: false });
  const checkout = async (id: Id<'bookings'>) => {
    const b = await get(id);
    const { request } = await t.mutation(internal.bookings.payments.stripe.beginCheckout, { bookingId: id, accessToken: b.accessToken!, siteUrl: 'https://example.com' });
    if (!request) throw new Error('Missing checkout request');
    const sessionId = `cs_${id}`;
    await t.mutation(internal.bookings.payments.stripe.saveCheckoutSession, { bookingId: id, accessToken: b.accessToken!, sessionId, url: 'https://checkout.stripe.com/test', expiresAt: request.expiresAt, attempt: request.attempt, total: request.total, currency: request.currency, checkIn: request.checkIn, checkOut: request.checkOut });
    return { bookingId: id, sessionId, amountTotal: request.total, currency: 'thb', paymentIntentId: `pi_${id}` };
  };
  const expire = async (id: Id<'bookings'>, sessionId?: string) => {
    await t.run(ctx => ctx.db.patch(id, { unpaidHoldExpiresAt: NOW - 1, stripeCheckoutExpiresAt: NOW - 1 }));
    if (sessionId) await t.mutation(internal.bookings.payments.stripe.expireCheckout, { bookingId: id, sessionId });
    else await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId: id, expectedRevision: 0 });
  };
  const reconcile = async () => {
    const rows = await t.run(ctx => ctx.db.query('couponRedemptions').withIndex('by_couponId_and_createdAt', q => q.eq('couponId', couponId)).take(100));
    const held = rows.filter(r => r.state === 'held');
    const used = rows.filter(r => r.state === 'consumed' || r.state === 'reversed');
    const c = await coupon();
    expect(c.held ?? 0).toBe(held.length);
    expect(c.heldDiscount ?? 0).toBe(held.reduce((sum, r) => sum + r.discount, 0));
    expect(c.used).toBe(used.length);
    expect(c.discountGranted).toBe(used.reduce((sum, r) => sum + r.discount, 0));
    for (const r of rows) {
      const b = r.bookingId ? await get(r.bookingId) : null;
      if (!b?.promotion) continue;
      expect(b.promotion.discount).toBe(r.discount);
      if (!b.priceOverride) {
        expect(b.discountAmount).toBe(r.discount);
        expect(b.total).toBe(b.subtotal - r.discount);
      }
    }
  };
  return { t, admin, propertyId, couponId, rules, input, get, coupon, row, create, web, edit, pay, cancel, checkout, expire, reconcile };
}

describe('booking coupon reservations', () => {
  it('Mossbell 2n F1-20: freezes 7200 and holds one 1800 redemption; previews reserve nothing', async () => {
    const s = await setup();
    expect(await s.t.query(api.marketing.public.previewCoupon, { code: s.input.couponCode, propertySlug: 'mossbell', checkIn: s.input.checkIn, checkOut: s.input.checkOut })).toMatchObject({ couponStatus: 'applied', total: 720000 });
    expect(await s.coupon()).toMatchObject({ used: 0 });
    const { bookingId, accessToken } = await s.web();
    expect(await s.t.query(api.bookings.bookings.getById, { id: bookingId, accessToken })).toMatchObject({ promotion: { code: 'DCNT-F1-20', discount: 180000 } });
    expect(await s.get(bookingId)).toMatchObject({ subtotal: 900000, discountAmount: 180000, total: 720000, promotion: { code: 'DCNT-F1-20', couponVersion: 1, discount: 180000 } });
    expect(await s.row(bookingId)).toMatchObject({ bookingId, state: 'held', discount: 180000 });
    expect(await s.admin.query(api.bookings.admin.getForAdmin, { bookingId })).toMatchObject({ promotion: { discount: 180000 } });
    expect(await s.admin.query(api.bookings.admin.listForAdmin, { from: '2026-11-10', to: '2026-11-13' })).toMatchObject({ bookings: [{ promotion: { discount: 180000 } }] });
    await s.reconcile();
  });

  it('serializes two final-slot bookings, with a guest-readable coupon_unavailable on the second', async () => {
    const s = await setup({ usageLimit: 1 });
    await s.create();
    await expect(s.create({ checkIn: '2026-11-14', checkOut: '2026-11-16' })).rejects.toThrow(/coupon_unavailable.*no uses left.*sold_out/);
    expect(await s.t.run(ctx => ctx.db.query('bookings').collect())).toHaveLength(1);
    await s.reconcile();
  });

  it('re-reads the coupon before holding, even if the caller has a stale snapshot', async () => {
    const s = await setup({ usageLimit: 1 });
    const stale = await s.coupon();
    const first = await s.create();
    await expect(s.t.run(ctx => holdCouponRedemption(ctx, { coupon: stale, couponVersion: 1, discount: 180000, bookingId: first }))).rejects.toThrow(/sold_out/);
    await s.reconcile();
  });

  it('rechecks budget in holdCouponRedemption rather than trusting the supplied snapshot', async () => {
    const s = await setup({ discountBudget: 180000 });
    const stale = await s.coupon();
    const id = await s.create();
    await expect(s.t.run(ctx => holdCouponRedemption(ctx, { coupon: stale, couponVersion: 1, discount: 180000, bookingId: id }))).rejects.toThrow(/budget_used/);
    await s.reconcile();
  });

  it('reserves discount budget, caps the final quote to remaining budget, then refuses another hold', async () => {
    const s = await setup({ discountBudget: 340000 });
    await s.create();
    const second = await s.create({ checkIn: '2026-11-14', checkOut: '2026-11-16' });
    expect(await s.get(second)).toMatchObject({ discountAmount: 160000, total: 740000 });
    await expect(s.create({ checkIn: '2026-11-17', checkOut: '2026-11-19' })).rejects.toThrow(/coupon_unavailable.*budget_used/);
    await s.reconcile();
  });

  it.each([1000, 2000])('coupon_worse books direct without a hold (%s percent)', async percent => {
    const s = await setup({ percent });
    if (percent === 2000) await s.t.run(ctx => ctx.db.patch(s.propertyId, { pricePerNight: 1200000 }));
    const id = await s.create(percent === 2000 ? { checkOut: '2026-11-13' } : {});
    const b = await s.get(id);
    expect(b.promotion).toBeUndefined();
    expect(b.total).toBe(percent === 2000 ? 3060000 : 765000);
    expect(await s.row(id)).toBeNull();
    await s.reconcile();
  });

  it('rejects missing, paused, expired, minimum-night and service-only codes without creating a booking', async () => {
    const s = await setup();
    await expect(s.create({ couponCode: 'unknown' })).rejects.toThrow(/not_found/);
    await expect(s.create({ checkOut: '2026-11-11' })).rejects.toThrow(/Add 1 more night.*min_nights/);
    await s.admin.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId: s.couponId, status: 'paused' });
    await expect(s.create()).rejects.toThrow(/not_active/);
    await s.admin.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId: s.couponId, status: 'active' });
    await s.admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { ...s.rules, couponId: s.couponId, bookTo: '2026-11-06' });
    await expect(s.create()).rejects.toThrow(/expired/);
    await s.admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { ...s.rules, couponId: s.couponId, scope: 'services' });
    await expect(s.create()).rejects.toThrow(/nothing_eligible/);
    expect(await s.t.run(ctx => ctx.db.query('bookings').collect())).toHaveLength(0);
    await s.reconcile();
  });

  it.each(['admin', 'web', 'whatsapp', 'messenger', 'line', 'instagram'] as const)('preserves no-code direct pricing for %s', async source => {
    const s = await setup();
    const { bookingId } = await s.t.run(ctx => createBookingRecord(ctx, { ...s.input, couponCode: '  ', source }));
    expect(await s.get(bookingId)).toMatchObject({ subtotal: 900000, discountAmount: 135000, total: 765000 });
    expect((await s.get(bookingId)).promotion).toBeUndefined();
    await s.reconcile();
  });
});

describe('payment and status synchronization', () => {
  it('consumes on Stripe completion, without double counting a webhook redelivery', async () => {
    const s = await setup();
    const { bookingId } = await s.web();
    const args = await s.checkout(bookingId);
    expect(args.amountTotal).toBe(720000);
    await s.t.mutation(internal.bookings.payments.stripe.completeCheckout, args);
    const before = await s.row(bookingId);
    expect(before).toMatchObject({ state: 'consumed', discount: 180000 });
    await s.t.mutation(internal.bookings.payments.stripe.completeCheckout, args);
    expect(await s.row(bookingId)).toEqual(before);
    expect(await s.coupon()).toMatchObject({ held: 0, used: 1, heldDiscount: 0, discountGranted: 180000 });
    await s.reconcile();
  });

  it.each(['manual', 'POS'] as const)('consumes on a %s payment', async origin => {
    const s = await setup();
    const id = await s.create();
    if (origin === 'manual') await s.pay(id);
    else {
      const { orderId } = await s.admin.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId: id });
      const view = (await s.admin.query(api.pos.orders.getOrder, { orderId }))!;
      expect(view.totals.due).toBe(720000);
      await s.admin.mutation(api.pos.commands.settleOrder.settleOrder, { orderId, expectedRevision: view.order.revision, expectedDue: view.totals.due, idempotencyKey: 'pos-coupon-payment', tenders: [{ method: 'cash', amount: view.totals.due }] });
    }
    expect(await s.row(id)).toMatchObject({ state: 'consumed' });
    await s.reconcile();
  });

  it('consumes on a partial deposit even while paymentStatus is pending', async () => {
    const s = await setup();
    const id = await s.create();
    await s.t.run(async ctx => { const b = (await ctx.db.get(id))!; await writeBooking(ctx, b, { amountPaid: 10000 }, { actor: email, kind: 'deposit' }); });
    expect(await s.row(id)).toMatchObject({ state: 'consumed' });
    await s.reconcile();
  });

  it.each(['cron', 'checkout'] as const)('releases an unpaid hold on %s expiry exactly once', async path => {
    const s = await setup();
    const { bookingId } = await s.web();
    const args = path === 'checkout' ? await s.checkout(bookingId) : undefined;
    await s.expire(bookingId, args?.sessionId);
    const before = await s.row(bookingId);
    expect(before.state).toBe('released');
    await s.expire(bookingId, args?.sessionId);
    expect(await s.row(bookingId)).toEqual(before);
    await s.reconcile();
  });

  it.each(['free', 'slot_full', 'budget_full'] as const)('honours expired-then-recovered checkout when capacity is %s', async capacity => {
    const s = await setup({ usageLimit: capacity === 'slot_full' ? 1 : 500, discountBudget: capacity === 'budget_full' ? 180000 : 8000000 });
    const { bookingId } = await s.web();
    const args = await s.checkout(bookingId);
    await s.expire(bookingId, args.sessionId);
    if (capacity !== 'free') await s.create({ checkIn: '2026-11-14', checkOut: '2026-11-16' });
    await s.t.mutation(internal.bookings.payments.stripe.completeCheckout, args);
    expect(await s.row(bookingId)).toMatchObject({ state: 'consumed', discount: 180000 });
    expect((await s.row(bookingId)).overLimit).toBe(capacity !== 'free' ? true : undefined);
    expect(await s.get(bookingId)).toMatchObject({ total: 720000, amountPaid: 720000, status: 'confirmed' });
    await s.t.mutation(internal.bookings.payments.stripe.completeCheckout, args);
    await s.reconcile();
  });

  it.each(['slot', 'budget'] as const)('rejects unpaid reopen when another booking took its %s', async limit => {
    const s = await setup(limit === 'slot' ? { usageLimit: 1 } : { discountBudget: 180000 });
    const id = await s.create();
    await s.cancel(id);
    await s.create({ checkIn: '2026-11-14', checkOut: '2026-11-16' });
    const before = await s.coupon();
    await expect(s.admin.mutation(api.bookings.commands.reopenBooking.reopenBooking, { bookingId: id, expectedRevision: (await s.get(id)).revision!, confirmed: false, reason: 'Guest returned', notifyGuest: false })).rejects.toThrow(
      /coupon_unavailable.*DCNT-F1-20 has no uses left, so this booking can't reopen at its coupon price. Raise the coupon's limit, or create a new booking./
    );
    expect(await s.row(id)).toMatchObject({ state: 'released' });
    expect(await s.get(id)).toMatchObject({ status: 'cancelled', total: 720000 });
    expect(await s.coupon()).toEqual(before);
    await s.reconcile();
  });

  it('reholds an unpaid reopened booking when its slot is free', async () => {
    const s = await setup({ usageLimit: 1 });
    const id = await s.create();
    await s.cancel(id);
    await s.admin.mutation(api.bookings.commands.reopenBooking.reopenBooking, { bookingId: id, expectedRevision: (await s.get(id)).revision!, confirmed: false, reason: 'Guest returned', notifyGuest: false });
    expect(await s.row(id)).toMatchObject({ state: 'held' });
    expect((await s.row(id)).overLimit).toBeUndefined();
    await s.reconcile();
  });

  it('cancel and full refund after payment reverse without restoring capacity, even on reopen', async () => {
    const s = await setup({ usageLimit: 1 });
    const id = await s.create();
    await s.pay(id);
    const before = await s.coupon();
    await s.cancel(id);
    expect((await s.row(id)).state).toBe('reversed');
    await s.admin.mutation(api.bookings.commands.recordRefund.recordRefund, { bookingId: id, expectedRevision: (await s.get(id)).revision!, amount: 720000, currency: 'THB', method: 'cash', reason: 'Returned payment', idempotencyKey: 'coupon-full-refund' });
    expect(await s.coupon()).toEqual(before);
    await s.admin.mutation(api.bookings.commands.reopenBooking.reopenBooking, { bookingId: id, expectedRevision: (await s.get(id)).revision!, confirmed: false, reason: 'Guest returned', notifyGuest: false });
    expect((await s.row(id)).state).toBe('reversed');
    await expect(s.create({ checkIn: '2026-11-14', checkOut: '2026-11-16' })).rejects.toThrow(/sold_out/);
    await s.reconcile();
  });

  it('a partial refund on a live repriced stay keeps the use consumed and counters unchanged', async () => {
    const s = await setup();
    const id = await s.create({ checkOut: '2026-11-13' });
    await s.pay(id);
    await s.edit(id, { checkOut: '2026-11-12' });
    const before = await s.coupon();
    await s.admin.mutation(api.bookings.commands.recordRefund.recordRefund, { bookingId: id, expectedRevision: (await s.get(id)).revision!, amount: 360000, currency: 'THB', method: 'cash', reason: 'Shorter stay', idempotencyKey: 'coupon-credit-refund' });
    expect(await s.row(id)).toMatchObject({ state: 'consumed' });
    expect(await s.coupon()).toEqual(before);
    await s.reconcile();
  });

  it('deleting an unpaid booking releases its slot and keeps the ledger', async () => {
    const s = await setup();
    const id = await s.create();
    await s.admin.mutation(api.bookings.commands.deleteBooking.deleteBooking, { bookingId: id, expectedRevision: (await s.get(id)).revision! });
    expect(await s.get(id)).toBeNull();
    expect(await s.row(id)).toMatchObject({ state: 'released' });
    await s.reconcile();
  });
});

describe('admin coupon repricing', () => {
  it.each(['held', 'consumed'] as const)('grows percent savings with nights and updates %s money by the delta', async state => {
    const s = await setup();
    const id = await s.create();
    if (state === 'consumed') await s.pay(id);
    await s.edit(id, { checkOut: '2026-11-13' });
    expect(await s.get(id)).toMatchObject({ subtotal: 1350000, discountAmount: 270000, total: 1080000, promotion: { discount: 270000 } });
    expect(await s.row(id)).toMatchObject({ state, discount: 270000 });
    expect(await s.coupon()).toMatchObject(state === 'held' ? { heldDiscount: 270000, discountGranted: 0 } : { heldDiscount: 0, discountGranted: 270000 });
    await s.reconcile();
  });

  it.each(['held', 'consumed'] as const)('removes a minimum-night failure and releases/reverses %s', async state => {
    const s = await setup();
    const id = await s.create();
    if (state === 'consumed') await s.pay(id);
    await s.edit(id, { checkOut: '2026-11-11' });
    expect(await s.get(id)).toMatchObject({ subtotal: 450000, discountAmount: 67500, total: 382500 });
    expect((await s.get(id)).promotion).toBeUndefined();
    expect(await s.row(id)).toMatchObject({ state: state === 'held' ? 'released' : 'reversed', discount: 180000 });
    expect(await s.coupon()).toMatchObject(state === 'held' ? { held: 0, heldDiscount: 0, used: 0 } : { used: 1, discountGranted: 180000 });
    await s.reconcile();
  });

  it('removes a coupon when the direct offer becomes better', async () => {
    const s = await setup();
    const id = await s.create();
    await s.edit(id, { checkOut: '2026-11-16' });
    expect(await s.get(id)).toMatchObject({ subtotal: 2700000, discountAmount: 405000, total: 2295000 });
    expect((await s.get(id)).promotion).toBeUndefined();
    expect(await s.row(id)).toMatchObject({ state: 'released' });
    await s.reconcile();
  });

  it('uses frozen rules as active after edits, pause, exhausted slots and the booking window closes', async () => {
    const s = await setup({ usageLimit: 1 });
    const id = await s.create();
    await s.admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { ...s.rules, couponId: s.couponId, benefit: { kind: 'percent', percent: 500 }, minNights: 20 });
    await s.admin.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId: s.couponId, status: 'paused' });
    vi.mocked(Date.now).mockReturnValue(Date.parse('2026-12-01T10:00:00Z'));
    await s.edit(id, { checkIn: '2026-12-02', checkOut: '2026-12-05' });
    expect(await s.get(id)).toMatchObject({ total: 1080000, promotion: { couponVersion: 1, discount: 270000 } });
    await s.reconcile();
  });

  it.each(['held', 'consumed'] as const)('excludes its own %s discount from the budget cap', async state => {
    const s = await setup({ usageLimit: 1, discountBudget: 270000 });
    const id = await s.create();
    if (state === 'consumed') await s.pay(id);
    await s.edit(id, { checkOut: '2026-11-13' });
    expect(await s.row(id)).toMatchObject({ state, discount: 270000 });
    await s.edit(id, { guests: 1 });
    expect(await s.row(id)).toMatchObject({ state, discount: 270000 });
    await s.reconcile();
  });

  it('includes other held and granted discounts when repricing within the budget', async () => {
    const s = await setup({ discountBudget: 400000 });
    const id = await s.create();
    const second = await s.create({ checkIn: '2026-11-14', checkOut: '2026-11-16' });
    await s.pay(second);
    await s.edit(id, { checkOut: '2026-11-13' });
    expect(await s.get(id)).toMatchObject({ total: 1130000, discountAmount: 220000 });
    expect(await s.coupon()).toMatchObject({ heldDiscount: 220000, discountGranted: 180000 });
    await s.reconcile();
  });

  it('custom price overrides keep the promotion and ledger discount until returning to villa pricing', async () => {
    const s = await setup();
    const id = await s.create();
    const before = await s.row(id);
    await s.edit(id, { checkOut: '2026-11-13', priceOverride: { total: 800000, reason: 'Host quote' } });
    expect(await s.get(id)).toMatchObject({ total: 800000, promotion: { discount: 180000 }, priceOverride: { total: 800000 } });
    expect(await s.row(id)).toEqual(before);
    await s.edit(id, { priceOverride: null });
    expect(await s.get(id)).toMatchObject({ total: 1080000, discountAmount: 270000, promotion: { discount: 270000 } });
    expect((await s.get(id)).priceOverride).toBeUndefined();
    await s.reconcile();
  });

  it('surfaces the latest 50 uses, newest first, with guest and confirmation details', async () => {
    const s = await setup();
    const id = await s.create();
    const b = await s.get(id);
    await s.t.run(async ctx => {
      for (let i = 1; i <= 51; i++) await ctx.db.insert('couponRedemptions', {
        couponId: s.couponId, couponVersion: 1, code: 'DCNT-F1-20', bookingId: id,
        state: 'released', discount: 180000, createdAt: NOW + i, updatedAt: NOW + i
      });
    });
    const detail = (await s.admin.query(api.marketing.queries.getCoupon, { couponId: s.couponId }))!;
    expect(detail.redemptions).toHaveLength(50);
    expect(detail.redemptions[0]).toMatchObject({ createdAt: NOW + 51, booking: { guestName: 'Mia', checkIn: '2026-11-10', checkOut: '2026-11-12', confirmationCode: b.confirmationCode } });
    expect(detail.redemptions[49].createdAt).toBe(NOW + 2);
  });

  it('includes the code in admin create idempotency and replays the same attempt without another hold', async () => {
    const s = await setup();
    const args = { ...s.input, idempotencyKey: 'same-booking-coupon', notifyGuest: false };
    const id = await s.admin.mutation(api.bookings.commands.createBooking.createBooking, args);
    expect(await s.admin.mutation(api.bookings.commands.createBooking.createBooking, { ...args, couponCode: 'DCNT-F1-20' })).toBe(id);
    await expect(s.admin.mutation(api.bookings.commands.createBooking.createBooking, { ...args, couponCode: '' })).rejects.toThrow(/different details/);
    await s.reconcile();
  });
});

it('the Stripe refund webhook reverses a consumed coupon without restoring its counters', async () => {
  const s = await setup();
  const { bookingId } = await s.web();
  const args = await s.checkout(bookingId);
  await s.t.mutation(internal.bookings.payments.stripe.completeCheckout, args);
  const before = await s.coupon();
  const event = { paymentIntentId: args.paymentIntentId, chargeId: 'ch_couponrefund', eventId: 'evt_coupon_refund', eventCreated: NOW / 1000,
    amount: args.amountTotal, amountRefunded: args.amountTotal, currency: 'thb', refunds: [{ id: 're_coupon_refund', amount: args.amountTotal, currency: 'thb', status: 'succeeded' }] };
  await s.t.mutation(internal.bookings.payments.stripe.recordRefund, event);
  expect(await s.row(bookingId)).toMatchObject({ state: 'reversed' });
  expect(await s.coupon()).toEqual(before);
  await s.t.mutation(internal.bookings.payments.stripe.recordRefund, event);
  expect(await s.coupon()).toEqual(before);
  await s.reconcile();
});


describe('release 2a backend regressions', () => {
  it.each([false, true])('guest-only edits preserve frozen money and reservation (paid=%s)', async paid => {
    const s = await setup();
    const id = await s.create();
    if (paid) await s.pay(id);
    const before = await s.get(id);
    const redemption = await s.row(id);
    await s.t.run(ctx => ctx.db.patch(s.propertyId, { pricePerNight: 600000, currency: 'USD' }));
    await s.edit(id, { guests: 1 });
    expect(await s.get(id)).toMatchObject({ guests: 1, subtotal: before.subtotal, discountAmount: before.discountAmount, total: before.total, currency: before.currency, promotion: before.promotion });
    expect((await s.get(id)).amountPaid).toBe(before.amountPaid);
    expect(await s.row(id)).toEqual(redemption);
    await s.reconcile();
  });

  it.each(['reset', 'override', 'stay'] as const)('guards paid currency on every price-writing path: %s', async path => {
    const s = await setup();
    const id = await s.create();
    if (path === 'reset') await s.edit(id, { priceOverride: { total: 700000, reason: 'Host quote' } });
    await s.pay(id);
    const before = await s.get(id);
    const redemption = await s.row(id);
    await s.t.run(ctx => ctx.db.patch(s.propertyId, { currency: 'USD' }));
    const changes = path === 'reset' ? { priceOverride: null } : path === 'override' ? { priceOverride: { total: 750000, reason: 'New quote' } } : { checkOut: '2026-11-13' };
    await expect(s.edit(id, changes)).rejects.toThrow(/different currency/);
    expect(await s.get(id)).toEqual(before);
    expect(await s.row(id)).toEqual(redemption);
  });

  it.each(['manual', 'POS'] as const)('restores capacity when %s money was never received', async origin => {
    const s = await setup({ usageLimit: 1, discountBudget: 180000 });
    const id = await s.create();
    if (origin === 'manual') {
      await s.pay(id);
      const payment = (await s.t.run(ctx => ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', id)).first()))!;
      await s.admin.mutation(api.bookings.commands.cancelPayment.cancelPayment, { bookingId: id, expectedRevision: (await s.get(id)).revision!, paymentId: payment._id, reason: 'Cash was never received' });
    } else {
      const { orderId } = await s.admin.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId: id });
      const view = (await s.admin.query(api.pos.orders.getOrder, { orderId }))!;
      await s.admin.mutation(api.pos.commands.settleOrder.settleOrder, { orderId, expectedRevision: view.order.revision, expectedDue: view.totals.due, idempotencyKey: 'mistaken-pos-payment', tenders: [{ method: 'cash', amount: view.totals.due }] });
      await s.admin.mutation(api.pos.commands.voidUnreceivedOrder.voidUnreceivedOrder, { orderId, expectedCorrectionRevision: 0, idempotencyKey: 'void-mistaken-pos', reason: 'No money was actually received' });
    }
    expect(await s.row(id)).toMatchObject({ state: 'held' });
    expect(await s.coupon()).toMatchObject({ held: 1, heldDiscount: 180000, used: 0, discountGranted: 0 });
    await s.cancel(id);
    expect(await s.row(id)).toMatchObject({ state: 'released' });
    expect(await s.coupon()).toMatchObject({ held: 0, heldDiscount: 0, used: 0, discountGranted: 0 });
    await s.create({ checkIn: '2026-11-14', checkOut: '2026-11-16' });
    await s.reconcile();
  });

  it.each(['admin', 'web'] as const)('rejects zero-total coupon creates on %s without reserving anything', async source => {
    const s = await setup({ percent: 10000, maxSaving: 1000000 });
    await expect(source === 'admin' ? s.create() : s.web()).rejects.toThrow(/coupon_unavailable.*This code covers the whole stay, so it can't be booked online. Please contact us.*nothing_eligible/);
    expect(await s.t.run(ctx => ctx.db.query('bookings').take(10))).toHaveLength(0);
    expect(await s.t.run(ctx => ctx.db.query('couponRedemptions').take(10))).toHaveLength(0);
    expect(await s.t.run(ctx => ctx.db.query('dateBlocks').take(10))).toHaveLength(0);
    await s.reconcile();
  });

  it.each(['held', 'consumed'] as const)('quotes edits read-only with frozen rules and its own %s budget excluded', async state => {
    const s = await setup({ discountBudget: 270000, usageLimit: 1 });
    const id = await s.create();
    if (state === 'consumed') await s.pay(id);
    await s.admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { ...s.rules, couponId: s.couponId, benefit: { kind: 'percent', percent: 3000 } });
    const before = await s.get(id);
    const redemption = await s.row(id);
    const counters = await s.coupon();
    const quote = await s.admin.query(api.bookings.admin.quoteBookingEdit, { bookingId: id, propertySlug: 'mossbell', checkIn: before.checkIn, checkOut: '2026-11-13', guests: 2 });
    expect(quote).toEqual({ subtotal: 1350000, discountAmount: 270000, total: 1080000, currency: 'THB', promotion: { code: 'DCNT-F1-20', couponVersion: 1, discount: 270000 }, couponRemoved: false, repriced: true });
    expect(await s.get(id)).toEqual(before);
    expect(await s.row(id)).toEqual(redemption);
    expect(await s.coupon()).toEqual(counters);
    await s.edit(id, { checkOut: '2026-11-13' });
    expect(await s.get(id)).toMatchObject({ subtotal: quote.subtotal, discountAmount: quote.discountAmount, total: quote.total, currency: quote.currency, promotion: quote.promotion });
    await s.reconcile();
  });

  it('public custom-price projection hides historical coupon savings', async () => {
    const s = await setup();
    const { bookingId, accessToken } = await s.web();
    expect(await s.t.query(api.bookings.bookings.getById, { id: bookingId, accessToken })).toMatchObject({ customPrice: false, promotion: { discount: 180000 } });
    await s.edit(bookingId, { priceOverride: { total: 900000, reason: 'Full room rate agreed' } });
    const projected = await s.t.query(api.bookings.bookings.getById, { id: bookingId, accessToken });
    expect(projected).toMatchObject({ customPrice: true, total: 900000 });
    expect(projected!.promotion).toBeUndefined();
    expect((await s.get(bookingId)).promotion).toMatchObject({ discount: 180000 });
    await s.edit(bookingId, { priceOverride: null });
    expect(await s.t.query(api.bookings.bookings.getById, { id: bookingId, accessToken })).toMatchObject({ customPrice: false, total: 720000, promotion: { discount: 180000 } });
  });
});


describe('edit quote policy and lifecycle boundaries', () => {
  it.each([false, true])('quotes guest-only edits at stored totals even after rate/currency changes (custom=%s)', async custom => {
    const s = await setup();
    const id = await s.create();
    if (custom) await s.edit(id, { priceOverride: { total: 800000, reason: 'Agreed price' } });
    await s.pay(id);
    await s.t.run(ctx => ctx.db.patch(s.propertyId, { pricePerNight: 600000, currency: 'USD' }));
    const b = await s.get(id);
    const quote = await s.admin.query(api.bookings.admin.quoteBookingEdit, { bookingId: id, propertySlug: 'mossbell', checkIn: b.checkIn, checkOut: b.checkOut, guests: 1 });
    expect(quote).toEqual({ subtotal: b.subtotal, discountAmount: b.discountAmount, total: b.total, currency: 'THB', promotion: custom ? null : { code: 'DCNT-F1-20', couponVersion: 1, discount: 180000 }, couponRemoved: false, repriced: false });
    await s.edit(id, { guests: 1 });
    expect((await s.get(id)).total).toBe(quote.total);
    await s.reconcile();
  });

  it('does not reprice a redundant clear-override request', async () => {
    const s = await setup();
    const id = await s.create();
    await s.t.run(ctx => ctx.db.patch(s.propertyId, { pricePerNight: 600000 }));
    const args = { bookingId: id, propertySlug: 'mossbell', checkIn: s.input.checkIn, checkOut: s.input.checkOut, guests: 2, clearPriceOverride: true };
    expect(await s.admin.query(api.bookings.admin.quoteBookingEdit, args)).toMatchObject({ total: 720000, repriced: false });
    await s.edit(id, { priceOverride: null });
    expect((await s.get(id)).total).toBe(720000);
    expect((await s.row(id)).discount).toBe(180000);
    await s.reconcile();
  });

  it.each(['minimum_nights', 'direct_better', 'wrong_property'] as const)('previews coupon removal and saves the direct fallback: %s', async reason => {
    const s = await setup();
    if (reason === 'wrong_property') await s.admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { ...s.rules, couponId: s.couponId, propertySlugs: ['mossbell'] });
    const id = await s.create();
    let propertyId = s.propertyId;
    let propertySlug = 'mossbell';
    const checkOut = reason === 'minimum_nights' ? '2026-11-11' : '2026-11-13';
    if (reason === 'direct_better') await s.t.run(ctx => ctx.db.patch(s.propertyId, { directDiscountPercent: 2500 }));
    if (reason === 'wrong_property') {
      await s.t.run(async ctx => {
        const property = (await ctx.db.get(s.propertyId))!;
        const { _id, _creationTime, ...fields } = property;
        void _id; void _creationTime;
        propertyId = await ctx.db.insert('properties', { ...fields, slug: 'other-villa' });
      });
      propertySlug = 'other-villa';
    }
    const before = await s.row(id);
    const quote = await s.admin.query(api.bookings.admin.quoteBookingEdit, { bookingId: id, propertySlug, checkIn: s.input.checkIn, checkOut, guests: 2 });
    expect(quote).toMatchObject({ promotion: null, couponRemoved: true, repriced: true });
    expect(await s.row(id)).toEqual(before);
    await s.edit(id, { propertyId, checkOut });
    const after = await s.get(id);
    expect({ subtotal: after.subtotal, discountAmount: after.discountAmount, total: after.total, currency: after.currency }).toEqual({ subtotal: quote.subtotal, discountAmount: quote.discountAmount, total: quote.total, currency: quote.currency });
    expect(after.promotion).toBeUndefined();
    expect((await s.row(id)).state).toBe('released');
    await s.reconcile();
  });

  it.each([false, true])('quotes override removal with the original coupon policy (stayChanged=%s)', async stayChanged => {
    const s = await setup();
    const id = await s.create();
    await s.edit(id, { priceOverride: { total: 800000, reason: 'Agreed price' } });
    const checkOut = stayChanged ? '2026-11-13' : s.input.checkOut;
    const quote = await s.admin.query(api.bookings.admin.quoteBookingEdit, { bookingId: id, propertySlug: 'mossbell', checkIn: s.input.checkIn, checkOut, guests: 2, clearPriceOverride: true });
    expect(quote).toMatchObject({ total: stayChanged ? 1080000 : 720000, promotion: { couponVersion: 1, discount: stayChanged ? 270000 : 180000 }, couponRemoved: false, repriced: true });
    expect((await s.get(id)).priceOverride).toBeDefined();
    await s.edit(id, { checkOut, priceOverride: null });
    expect((await s.get(id)).total).toBe(quote.total);
    expect((await s.get(id)).priceOverride).toBeUndefined();
    await s.reconcile();
  });

  it('quotes a stay with no coupon using the direct policy', async () => {
    const s = await setup();
    const id = await s.create({ couponCode: '' });
    const quote = await s.admin.query(api.bookings.admin.quoteBookingEdit, { bookingId: id, propertySlug: 'mossbell', checkIn: s.input.checkIn, checkOut: '2026-11-13', guests: 2 });
    expect(quote).toEqual({ subtotal: 1350000, discountAmount: 202500, total: 1147500, currency: 'THB', promotion: null, couponRemoved: false, repriced: true });
    await s.edit(id, { checkOut: '2026-11-13' });
    expect((await s.get(id)).total).toBe(quote.total);
  });

  it('requires admin and rejects invalid dates, capacity, currency, live checkout and cancelled stays', async () => {
    const s = await setup();
    const id = await s.create();
    const args = { bookingId: id, propertySlug: 'mossbell', checkIn: s.input.checkIn, checkOut: s.input.checkOut, guests: 2 };
    await expect(s.t.query(api.bookings.admin.quoteBookingEdit, args)).rejects.toThrow(/Not authenticated/);
    await expect(s.admin.query(api.bookings.admin.quoteBookingEdit, { ...args, checkOut: args.checkIn })).rejects.toThrow(/Check-out must be after check-in/);
    await expect(s.admin.query(api.bookings.admin.quoteBookingEdit, { ...args, guests: 3 })).rejects.toThrow(/max capacity/);
    await s.edit(id, { priceOverride: { total: 800000, reason: 'Agreed price' } });
    await expect(s.admin.query(api.bookings.admin.quoteBookingEdit, { ...args, checkOut: '2026-11-13' })).rejects.toThrow(/custom price/);
    await s.pay(id);
    await s.t.run(ctx => ctx.db.patch(s.propertyId, { currency: 'USD' }));
    await expect(s.admin.query(api.bookings.admin.quoteBookingEdit, { ...args, clearPriceOverride: true })).rejects.toThrow(/different currency/);
    await s.t.run(ctx => ctx.db.patch(id, { stripeCheckoutExpiresAt: NOW + 10000 }));
    await expect(s.admin.query(api.bookings.admin.quoteBookingEdit, args)).rejects.toThrow(/Stripe checkout open/);
    await s.t.run(ctx => ctx.db.patch(id, { stripeCheckoutExpiresAt: undefined }));
    await s.cancel(id);
    await expect(s.admin.query(api.bookings.admin.quoteBookingEdit, args)).rejects.toThrow(/Cancelled bookings are read-only/);
  });

  it('excludes its own occupied dates but rejects other bookings when quoting an extension', async () => {
    const s = await setup();
    const id = await s.create();
    await s.pay(id);
    const other = await s.create({ checkIn: '2026-11-13', checkOut: '2026-11-15' });
    await s.pay(other);
    const args = { bookingId: id, propertySlug: 'mossbell', checkIn: s.input.checkIn, checkOut: '2026-11-13', guests: 2 };
    expect(await s.admin.query(api.bookings.admin.quoteBookingEdit, args)).toMatchObject({ total: 1080000 });
    await expect(s.admin.query(api.bookings.admin.quoteBookingEdit, { ...args, checkOut: '2026-11-14' })).rejects.toThrow();
    await expect(s.edit(id, { checkOut: '2026-11-14' })).rejects.toThrow();
    expect((await s.row(id)).discount).toBe(180000);
    await s.reconcile();
  });

  it('voiding a cancelled mistaken payment releases its reversed use', async () => {
    const s = await setup();
    const id = await s.create();
    await s.pay(id);
    await s.cancel(id);
    expect((await s.row(id)).state).toBe('reversed');
    const payment = (await s.t.run(ctx => ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', id)).first()))!;
    await s.admin.mutation(api.bookings.commands.cancelPayment.cancelPayment, { bookingId: id, expectedRevision: (await s.get(id)).revision!, paymentId: payment._id, reason: 'Money was never received' });
    expect((await s.row(id)).state).toBe('released');
    expect(await s.coupon()).toMatchObject({ used: 0, discountGranted: 0, held: 0, heldDiscount: 0 });
    await s.reconcile();
  });

  it('keeps consumption when a mistaken payment is voided but an earlier deposit remains', async () => {
    const s = await setup();
    const id = await s.create();
    await s.t.run(async ctx => { const b = (await ctx.db.get(id))!; await writeBooking(ctx, b, { amountPaid: 10000 }, { actor: email, kind: 'deposit' }); });
    await s.pay(id);
    const payment = (await s.t.run(ctx => ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', id)).first()))!;
    await s.admin.mutation(api.bookings.commands.cancelPayment.cancelPayment, { bookingId: id, expectedRevision: (await s.get(id)).revision!, paymentId: payment._id, reason: 'Balance was never received' });
    expect((await s.get(id)).amountPaid).toBe(10000);
    expect((await s.row(id)).state).toBe('consumed');
    expect(await s.coupon()).toMatchObject({ used: 1, discountGranted: 180000, held: 0, heldDiscount: 0 });
    await s.reconcile();
  });
});

describe('edit save matches the reviewed quote', () => {
  const quoteArgs = (id: Id<'bookings'>, checkOut: string) => ({ bookingId: id, propertySlug: 'mossbell', checkIn: '2026-11-10', checkOut, guests: 2 });

  it('refuses a save whose price moved after the quote and saves the re-reviewed price', async () => {
    const s = await setup();
    const id = await s.create();
    const quote = await s.admin.query(api.bookings.admin.quoteBookingEdit, quoteArgs(id, '2026-11-13'));
    expect(quote.total).toBe(1080000);
    // The villa rate changes between preview and save.
    await s.t.run(ctx => ctx.db.patch(s.propertyId, { pricePerNight: 600000 }));
    const before = await s.get(id);
    const redemption = await s.row(id);
    await expect(s.edit(id, { checkOut: '2026-11-13', expectedPrice: { total: quote.total, currency: quote.currency } }))
      .rejects.toThrow('The price changed to THB 15,000 since you reviewed THB 10,800. Check the new price and save again.');
    expect(await s.get(id)).toEqual(before);
    expect(await s.row(id)).toEqual(redemption);
    const fresh = await s.admin.query(api.bookings.admin.quoteBookingEdit, quoteArgs(id, '2026-11-13'));
    expect(fresh.total).not.toBe(quote.total);
    await s.edit(id, { checkOut: '2026-11-13', expectedPrice: { total: fresh.total, currency: fresh.currency } });
    expect(await s.get(id)).toMatchObject({ total: fresh.total, promotion: { couponVersion: 1 } });
    await s.reconcile();
  });

  it('refuses a currency the staff did not review', async () => {
    const s = await setup();
    const id = await s.create();
    await s.t.run(ctx => ctx.db.patch(s.propertyId, { currency: 'USD' }));
    const quote = await s.admin.query(api.bookings.admin.quoteBookingEdit, quoteArgs(id, '2026-11-13'));
    await expect(s.edit(id, { checkOut: '2026-11-13', expectedPrice: { total: quote.total, currency: 'THB' } })).rejects.toThrow(/price changed/i);
    expect((await s.get(id)).checkOut).toBe('2026-11-12');
  });

  it('checks a custom price against the total reviewed', async () => {
    const s = await setup();
    const id = await s.create();
    await expect(s.edit(id, { priceOverride: { total: 800000, reason: 'Agreed' }, expectedPrice: { total: 720000, currency: 'THB' } })).rejects.toThrow(/price changed/i);
    await s.edit(id, { priceOverride: { total: 800000, reason: 'Agreed' }, expectedPrice: { total: 800000, currency: 'THB' } });
    expect((await s.get(id)).total).toBe(800000);
  });

  it('keeps guest-only edits on frozen coupon pricing at the reviewed stored total', async () => {
    const s = await setup();
    const id = await s.create();
    await s.admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { ...s.rules, couponId: s.couponId, benefit: { kind: 'percent', percent: 3000 } });
    await s.t.run(ctx => ctx.db.patch(s.propertyId, { pricePerNight: 600000 }));
    const quote = await s.admin.query(api.bookings.admin.quoteBookingEdit, { ...quoteArgs(id, '2026-11-12'), guests: 1 });
    expect(quote).toMatchObject({ total: 720000, repriced: false });
    await s.edit(id, { guests: 1, expectedPrice: { total: quote.total, currency: quote.currency } });
    expect(await s.get(id)).toMatchObject({ guests: 1, total: 720000, promotion: { couponVersion: 1, discount: 180000 } });
    await s.reconcile();
  });
});

describe('shop W12a coupon item kinds and branches', () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  const version = (s: Awaited<ReturnType<typeof setup>>) => s.t.run(async ctx => {
    const coupon = (await ctx.db.get(s.couponId))!;
    return (await ctx.db.query('couponVersions').withIndex('by_coupon_and_version', q => q.eq('couponId', s.couponId).eq('version', coupon.currentVersion)).unique())!;
  });
  const status = (s: Awaited<ReturnType<typeof setup>>, value: 'active' | 'paused') =>
    s.admin.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId: s.couponId, status: value });
  const preview = (s: Awaited<ReturnType<typeof setup>>, propertySlug = 'mossbell') =>
    s.t.query(api.marketing.public.previewCoupon, { code: s.input.couponCode, propertySlug, checkIn: s.input.checkIn, checkOut: s.input.checkOut });

  it('admits add-on and product kinds only while the switch is on; stays keep their price', async () => {
    const s = await setup();
    const save = (changes: Record<string, unknown>) => s.admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { ...s.rules, couponId: s.couponId, scope: 'accommodation_and_services', ...changes });
    vi.stubEnv('EXPANDED_COUPON_SCOPES_ENABLED', undefined);
    await expect(save({ eligibleKinds: ['product'] })).rejects.toThrow(/coupon_scopes_off/);
    await expect(s.admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { ...s.rules, code: 'SHOP-NEW', scope: 'services', eligibleKinds: ['addon'] })).rejects.toThrow(/coupon_scopes_off/);
    // Services alone is the legacy version every reader already understands.
    await save({ eligibleKinds: ['service'] });
    expect(await version(s)).toMatchObject({ version: 2, scope: 'accommodation_and_services' });
    expect((await version(s)).eligibleKinds).toBeUndefined();

    vi.stubEnv('EXPANDED_COUPON_SCOPES_ENABLED', 'true');
    await expect(save({ eligibleKinds: ['product', 'service'] })).resolves.toEqual({ couponId: s.couponId, version: 3 });
    expect(await version(s)).toMatchObject({ version: 3, eligibleKinds: ['service', 'product'] });
    const { bookingId } = await s.web();
    expect(await s.get(bookingId)).toMatchObject({ subtotal: 900000, discountAmount: 180000, total: 720000, promotion: { couponVersion: 3, discount: 180000 } });
    await s.reconcile();
  });

  it('with the switch off: keeps exactly the coverage a coupon has, refuses widening, publishing and new uses, and completes uses already held', async () => {
    const s = await setup();
    const save = (changes: Record<string, unknown>) => s.admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { ...s.rules, couponId: s.couponId, ...changes });
    vi.stubEnv('EXPANDED_COUPON_SCOPES_ENABLED', 'true');
    await save({ scope: 'accommodation_and_services', eligibleKinds: ['product'] });
    const { bookingId } = await s.web();
    expect(await s.row(bookingId)).toMatchObject({ state: 'held', discount: 180000 });

    vi.stubEnv('EXPANDED_COUPON_SCOPES_ENABLED', 'false');
    // Same scope, kinds and branches: limits and dates can still change.
    await save({ scope: 'accommodation_and_services', eligibleKinds: ['product'], usageLimit: 400 });
    expect(await version(s)).toMatchObject({ usageLimit: 400, scope: 'accommodation_and_services', eligibleKinds: ['product'] });
    await expect(save({ scope: 'accommodation_and_services', eligibleKinds: ['service', 'product'] })).rejects.toThrow(/coupon_scopes_off/);
    await expect(save({ scope: 'services', eligibleKinds: ['product'] })).rejects.toThrow(/coupon_scopes_off/);

    // No new use: the guest preview and a new booking read it as paused.
    expect(await preview(s)).toMatchObject({ couponStatus: 'invalid', problem: { code: 'not_active' }, total: 765000 });
    await expect(s.web({ checkIn: '2026-11-20', checkOut: '2026-11-22' })).rejects.toThrow(/not_active/);
    // Pausing works; going live again doesn't.
    await status(s, 'paused');
    await expect(status(s, 'active')).rejects.toThrow(/coupon_scopes_off/);
    // The held stay still completes on its frozen version, and the use is counted once.
    await s.pay(bookingId);
    expect(await s.row(bookingId)).toMatchObject({ state: 'consumed', discount: 180000 });
    expect(await s.coupon()).toMatchObject({ used: 1, held: 0, discountGranted: 180000 });
    await s.reconcile();

    // Dropping the item kinds returns a legacy version, which publishes as before.
    await save({ scope: 'accommodation_and_services' });
    expect((await version(s)).eligibleKinds).toBeUndefined();
    await status(s, 'active');
    expect(await preview(s)).toMatchObject({ couponStatus: 'applied', total: 720000 });
  });

  it('refuses a stays-and-items code on a villa priced in another currency, in the preview and the booking', async () => {
    const s = await setup();
    await s.t.run(ctx => ctx.db.insert('properties', {
      slug: 'dollar-villa', name: 'Dollar Villa', tagline: '', description: '', pricePerNight: 150000, currency: 'USD', maxGuests: 2,
      bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active'
    }));
    const fixed = { benefit: { kind: 'fixed' as const, amount: 200000 } };
    // A legacy code keeps today's behaviour on that villa.
    await s.admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { ...s.rules, ...fixed, couponId: s.couponId });
    expect(await preview(s, 'dollar-villa')).toMatchObject({ couponStatus: 'applied', total: 100000 });

    vi.stubEnv('EXPANDED_COUPON_SCOPES_ENABLED', 'true');
    await s.admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { ...s.rules, ...fixed, couponId: s.couponId, scope: 'accommodation_and_services', eligibleKinds: ['product'] });
    expect(await preview(s, 'dollar-villa')).toMatchObject({ couponStatus: 'invalid', problem: { code: 'wrong_property' }, total: 300000 });
    await expect(s.web({ propertySlug: 'dollar-villa' })).rejects.toThrow(/wrong_property/);
    expect(await s.t.run(ctx => ctx.db.query('bookings').collect())).toHaveLength(0);
    // The same code in baht still prices the stay.
    expect(await preview(s)).toMatchObject({ couponStatus: 'applied', total: 700000 });
    const { bookingId } = await s.web();
    expect(await s.get(bookingId)).toMatchObject({ currency: 'THB', total: 700000, promotion: { discount: 200000 } });
    await s.reconcile();
  });

  it('refuses kinds and branches that do not fit the scope, and branches that are not open; a staff test quote says it cannot test a branch limit', async () => {
    const s = await setup();
    vi.stubEnv('EXPANDED_COUPON_SCOPES_ENABLED', 'true');
    const save = (changes: Record<string, unknown>) => s.admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { ...s.rules, couponId: s.couponId, ...changes });
    await expect(save({ eligibleKinds: ['product'] })).rejects.toThrow(/stays-only coupon covers no items/);
    await expect(save({ scope: 'services', eligibleKinds: [] })).rejects.toThrow(/at least one kind/);
    const [open, closed] = await s.t.run(async ctx => {
      const ids = [await seedTestBranch(ctx), await seedTestBranch(ctx, 'phuket')];
      await ctx.db.patch(ids[1], { state: 'archived' });
      return ids;
    });
    await expect(save({ scope: 'accommodation_and_services', branchIds: [open] })).rejects.toThrow(/Limit stays by villa/);
    await expect(save({ scope: 'services', branchIds: [closed] })).rejects.toThrow(/branch_not_found/);
    await save({ scope: 'services', branchIds: [open, open] });
    expect(await version(s)).toMatchObject({ scope: 'services', branchIds: [open] });
    expect((await version(s)).eligibleKinds).toBeUndefined();
    const nok = await s.admin.mutation(api.services.commands.createStaff.createStaff, {
      name: 'Nok', role: 'Therapist', color: '#abc', breaks: [], workingHours: [0, 1, 2, 3, 4, 5, 6].map(weekday => ({ weekday, start: '09:00', end: '18:00' })),
    });
    const serviceId = await s.admin.mutation(api.services.commands.createService.createService, {
      slug: 'massage', name: 'Massage', description: '', category: 'Massage', durationMin: 60, bufferMin: 15, price: 120000, currency: 'THB', staffIds: [nok],
    });
    await expect(s.admin.query(api.marketing.queries.testQuote, { code: s.rules.code, services: [{ serviceId, amount: 120000 }] }))
      .rejects.toThrow(/limited to branches/);
    expect(await s.admin.query(api.marketing.queries.couponScopeOptions, {})).toEqual({ expanded: true, branches: [{ _id: open, name: 'Koh Samui' }] });
    vi.stubEnv('EXPANDED_COUPON_SCOPES_ENABLED', undefined);
    // Off: the builder still names the branches a saved coupon is limited to.
    expect(await s.admin.query(api.marketing.queries.couponScopeOptions, {})).toEqual({ expanded: false, branches: [{ _id: open, name: 'Koh Samui' }] });
    await expect(s.t.query(api.marketing.queries.couponScopeOptions, {})).rejects.toThrow();
  });

  it('drops an expanded THB code when staff move an unpaid stay to a villa priced in another currency, releasing its hold once', async () => {
    const s = await setup();
    const dollarVilla = await s.t.run(ctx => ctx.db.insert('properties', {
      slug: 'dollar-villa', name: 'Dollar Villa', tagline: '', description: '', pricePerNight: 150000, currency: 'USD', maxGuests: 2,
      bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active'
    }));
    vi.stubEnv('EXPANDED_COUPON_SCOPES_ENABLED', 'true');
    await s.admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { ...s.rules, couponId: s.couponId, benefit: { kind: 'fixed', amount: 200000 }, scope: 'accommodation_and_services', eligibleKinds: ['product'] });
    const id = await s.create();
    expect(await s.get(id)).toMatchObject({ currency: 'THB', total: 700000, promotion: { discount: 200000 } });
    expect(await s.coupon()).toMatchObject({ held: 1, heldDiscount: 200000 });
    const moved = await s.admin.query(api.bookings.admin.quoteBookingEdit, { bookingId: id, propertySlug: 'dollar-villa', checkIn: s.input.checkIn, checkOut: s.input.checkOut, guests: 2 });
    expect(moved).toMatchObject({ total: 300000, currency: 'USD' });
    await s.edit(id, { propertyId: dollarVilla, expectedPrice: { total: moved.total, currency: moved.currency } });
    const booking = await s.get(id);
    expect(booking).toMatchObject({ currency: 'USD', subtotal: 300000, discountAmount: 0, total: 300000 });
    expect(booking.promotion).toBeUndefined();
    expect(await s.row(id)).toMatchObject({ state: 'released', discount: 200000 });
    expect(await s.coupon()).toMatchObject({ held: 0, heldDiscount: 0, used: 0, discountGranted: 0 });
    // A move to another villa priced in baht keeps the code and its hold.
    const gardenVilla = await s.t.run(ctx => ctx.db.insert('properties', {
      slug: 'garden-villa', name: 'Garden Villa', tagline: '', description: '', pricePerNight: 500000, currency: 'THB', maxGuests: 2,
      bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active'
    }));
    const kept = await s.create({ checkIn: '2026-11-20', checkOut: '2026-11-22' });
    const garden = await s.admin.query(api.bookings.admin.quoteBookingEdit, { bookingId: kept, propertySlug: 'garden-villa', checkIn: '2026-11-20', checkOut: '2026-11-22', guests: 2 });
    expect(garden).toMatchObject({ total: 800000, currency: 'THB' });
    await s.edit(kept, { propertyId: gardenVilla, expectedPrice: { total: garden.total, currency: garden.currency } });
    expect(await s.get(kept)).toMatchObject({ currency: 'THB', total: 800000, promotion: { discount: 200000 } });
    expect(await s.row(kept)).toMatchObject({ state: 'held', discount: 200000 });
    await s.reconcile();
  });

  it('keeps a branch that has since closed while lowering the cap with the switch off, and lets the limits be cleared', async () => {
    const s = await setup();
    vi.stubEnv('EXPANDED_COUPON_SCOPES_ENABLED', 'true');
    const [samui, phuket] = await s.t.run(async ctx => [await seedTestBranch(ctx), await seedTestBranch(ctx, 'phuket')]);
    const save = (changes: Record<string, unknown>) => s.admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { ...s.rules, couponId: s.couponId, scope: 'services', ...changes });
    await save({ branchIds: [samui, phuket] });
    await s.t.run(ctx => ctx.db.patch(phuket, { state: 'archived' }));
    vi.stubEnv('EXPANDED_COUPON_SCOPES_ENABLED', undefined);
    await save({ branchIds: [samui, phuket], usageLimit: 100 });
    expect(await version(s)).toMatchObject({ usageLimit: 100, branchIds: [samui, phuket].sort() });
    // Switched on again, adding a closed branch is still refused.
    vi.stubEnv('EXPANDED_COUPON_SCOPES_ENABLED', 'true');
    await expect(s.admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { ...s.rules, code: 'PHUKET-ONLY', scope: 'services', branchIds: [phuket] })).rejects.toThrow(/branch_not_found/);
    vi.stubEnv('EXPANDED_COUPON_SCOPES_ENABLED', undefined);
    // Off, clearing every limit returns a legacy services coupon.
    await save({ usageLimit: 100 });
    expect((await version(s)).branchIds).toBeUndefined();
  });

  it('resolves a short link without the code while the switch closes its version, keeping navigation and attribution', async () => {
    const s = await setup();
    vi.stubEnv('EXPANDED_COUPON_SCOPES_ENABLED', 'true');
    await s.admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { ...s.rules, couponId: s.couponId, scope: 'accommodation_and_services', eligibleKinds: ['product'] });
    await s.t.run(async ctx => {
      const campaignId = await ctx.db.insert('marketingCampaigns', { name: 'Shop', source: 'facebook', medium: 'social', status: 'active', createdAt: 0, updatedAt: 0, updatedByEmail: email });
      await ctx.db.insert('marketingLinks', { slug: 'shop1', name: 'Shop post', campaignId, destination: { kind: 'booking', propertySlug: 'mossbell' }, couponId: s.couponId,
        entry: 'link', status: 'active', opens: 0, createdAt: 0, updatedAt: 0, updatedByEmail: email });
    });
    const resolve = () => s.t.query(api.marketing.public.resolveLink, { slug: 'shop1' });
    expect(await resolve()).toEqual({ path: '/booking?property=mossbell&mk=shop1&coupon=DCNT-F1-20', status: 'active', offerRemoved: false, couponCode: 'DCNT-F1-20' });
    expect((await s.admin.query(api.marketing.queries.listCoupons, {}))[0].scopesOff).toBeUndefined();
    vi.stubEnv('EXPANDED_COUPON_SCOPES_ENABLED', undefined);
    expect(await resolve()).toEqual({ path: '/booking?property=mossbell&mk=shop1', status: 'active', offerRemoved: false });
    // The QR offer card reads the same availability from the coupon row.
    expect((await s.admin.query(api.marketing.queries.listCoupons, {}))[0].scopesOff).toBe(true);
  });

  it('records the items and branch names a version covers in its change history', async () => {
    const s = await setup();
    vi.stubEnv('EXPANDED_COUPON_SCOPES_ENABLED', 'true');
    const branchId = await s.t.run(ctx => seedTestBranch(ctx));
    await s.admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, { ...s.rules, couponId: s.couponId, scope: 'services', eligibleKinds: ['service', 'product'], branchIds: [branchId] });
    const history = await s.t.run(ctx => ctx.db.query('recordChanges').collect());
    const added = history.filter(row => row.entityType === 'coupon' && row.kind === 'version_added').pop();
    expect(added?.after).toMatchObject({ version: 2, eligibleKinds: ['service', 'product'], branches: ['Koh Samui'] });
    expect(added?.after).not.toHaveProperty('branchIds');
  });
});
