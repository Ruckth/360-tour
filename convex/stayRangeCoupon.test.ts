// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import schema from './schema';
import { asTestOwner } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
const range = { minimum: 300000, maximum: 450000, deposit: 50000, conditions: 'Pool access changes the nightly rate.' };
const dates = { checkIn: '2026-12-12', checkOut: '2026-12-15' };

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 11, 3, 6)); });
afterEach(() => { vi.useRealTimers(); });

async function setup(directDiscountPercent = 0) {
  const t = convexTest(schema, modules);
  const admin = await asTestOwner(t, { emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'owner' });
  const villa = (slug: string) => t.run(ctx => ctx.db.insert('properties', {
    slug, name: 'Villa', tagline: '', description: '', pricePerNight: range.minimum, currency: 'THB', rangedPrice: range,
    maxGuests: 4, bedrooms: 2, bathrooms: 2, area: 40, images: [], amenities: [], tourRoomIds: [],
    status: 'active', directDiscountPercent,
  }));
  await villa('villa');
  const coupon = async (rules: Record<string, unknown> = {}) => {
    const { couponId } = await admin.mutation(api.marketing.commands.saveCoupon.saveCoupon, {
      code: 'STAY20', benefit: { kind: 'percent', percent: 2000 }, scope: 'accommodation', ...rules,
    } as never);
    await t.run(ctx => ctx.db.patch(couponId, { status: 'active' }));
    return couponId;
  };
  const book = (couponCode?: string, stay = dates) => t.mutation(api.bookings.bookings.create, {
    propertySlug: 'villa', guestName: 'Guest', guestEmail: 'guest@example.com', guestPhone: '+66812345678', ...stay, guests: 2, couponCode,
  });
  const preview = (code: string) => t.query(api.marketing.public.previewCoupon, { code, propertySlug: 'villa', ...dates });
  /** Booked with the code, deposit taken at the desk: ready for its final price. */
  async function deposited(code = 'STAY20') {
    const { bookingId, accessToken } = await book(code);
    const view = async () => (await t.query(api.bookings.bookings.getById, { id: bookingId, accessToken }))!;
    const before = await view();
    await admin.mutation(api.bookings.commands.recordPayment.recordPayment, {
      bookingId, expectedRevision: before.rangeRevision!, expectedAmount: 150000, method: 'cash', idempotencyKey: 'desk-deposit-1',
      rangeReview: { version: before.rangeOffer!.version, locale: 'en' },
    });
    const quote = (rate: number) => admin.query(api.bookings.admin.quoteStayFinal, { bookingId, rate });
    const finalize = async (rate: number) => admin.mutation(api.bookings.commands.finalizeStayRange.finalizeStayRange, {
      bookingId, expectedRevision: (await view()).rangeRevision!, rate, condition: 'Pool access', offerVersion: before.rangeOffer!.version,
    });
    const desk = async () => (await admin.query(api.bookings.admin.getForAdmin, { bookingId }))!;
    return { bookingId, view, quote, finalize, desk };
  }
  return { t, admin, villa, coupon, book, preview, deposited };
}

describe('a code on a price-range villa is checked when it is typed', () => {
  it.each([
    ['ended', { bookTo: '2026-12-02' }, 'expired'],
    ['not started', { bookFrom: '2026-12-04' }, 'not_started'],
    ['for another villa', { propertySlugs: ['other'] }, 'wrong_property'],
    ['for other dates', { stayFrom: '2027-01-01' }, 'stay_outside_dates'],
    ['for longer stays', { minNights: 5 }, 'min_nights'],
    ['for spa only', { scope: 'services' }, 'nothing_eligible'],
    ['for dearer stays', { minEligibleSubtotal: 1350001 }, 'min_subtotal'],
  ])('refuses a code that is %s, with the reason', async (_name, rules, problem) => {
    const { t, villa, coupon, book, preview } = await setup();
    if ('propertySlugs' in rules) await villa('other');
    await coupon(rules);
    expect(await preview('stay20')).toMatchObject({ couponStatus: 'invalid', problem: { code: problem } });
    await expect(book('stay20')).rejects.toMatchObject({ data: expect.objectContaining({ code: 'coupon_unavailable', problem: expect.objectContaining({ code: problem }) }) });
    expect(await t.run(ctx => ctx.db.query('bookings').first())).toBeNull();
  });

  it('refuses an unknown code, a used up one, and one that covers the whole stay', async () => {
    const { t, coupon, book, preview } = await setup();
    expect(await preview('NOPE')).toMatchObject({ couponStatus: 'invalid', problem: { code: 'not_found' } });
    await expect(book('NOPE')).rejects.toMatchObject({ data: expect.objectContaining({ problem: { code: 'not_found' } }) });
    const used = await coupon({ usageLimit: 1 });
    await t.run(ctx => ctx.db.patch(used, { used: 1 }));
    expect(await preview('STAY20')).toMatchObject({ problem: { code: 'sold_out' } });
    await expect(book('STAY20')).rejects.toMatchObject({ data: expect.objectContaining({ problem: { code: 'sold_out' } }) });
    await coupon({ code: 'ALLFREE', benefit: { kind: 'percent', percent: 10000 } });
    await expect(book('ALLFREE')).rejects.toMatchObject({ data: expect.objectContaining({ problem: { code: 'nothing_eligible' } }) });
  });

  it('keeps a code some rate in the range can use, and leaves out one the direct price always beats', async () => {
    // Direct 10%: ฿900 to ฿1,350 off. ฿1,000 off wins at the low end only, so the final rate decides.
    const { t, coupon, book, preview } = await setup(1000);
    await coupon({ benefit: { kind: 'fixed', amount: 100000 } });
    expect(await preview('STAY20')).toMatchObject({ couponStatus: 'applied' });
    const { bookingId } = await book('STAY20');
    expect((await t.run(ctx => ctx.db.get(bookingId)))!.rangeOffer!.couponCode).toBe('STAY20');
    await coupon({ code: 'SMALL', benefit: { kind: 'percent', percent: 500 } });
    expect(await preview('SMALL')).toMatchObject({ couponStatus: 'coupon_worse' });
    const small = await book('SMALL', { checkIn: '2026-12-20', checkOut: '2026-12-23' });
    expect((await t.run(ctx => ctx.db.get(small.bookingId)))!.rangeOffer!.couponCode).toBeUndefined();
  });
});

describe('at the final price the code is taken off, or everyone is told why not', () => {
  it('shows staff and the guest the same amount', async () => {
    const { coupon, deposited } = await setup(1000);
    await coupon();
    const { quote, finalize, view, desk } = await deposited();
    expect(await quote(400000)).toMatchObject({ total: 960000, discount: 240000, coupon: { code: 'STAY20', amount: 240000 } });
    await finalize(400000);
    expect(await view()).toMatchObject({ total: 960000, amountDue: 810000, promotion: { code: 'STAY20', discount: 240000 }, rangeFinal: { rate: 400000 } });
    expect((await view()).rangeFinal!.couponNotUsed).toBeUndefined();
    expect(await desk()).toMatchObject({ total: 960000, promotion: { code: 'STAY20', discount: 240000 } });
  });

  it('honours a code that ended between the booking and the final price', async () => {
    const { coupon, deposited } = await setup();
    await coupon({ bookTo: '2026-12-04' });
    const { quote, finalize, view } = await deposited();
    vi.setSystemTime(Date.UTC(2026, 11, 8, 6));
    expect(await quote(400000)).toMatchObject({ coupon: { code: 'STAY20', amount: 240000 } });
    await finalize(400000);
    expect(await view()).toMatchObject({ total: 960000 });
  });

  it('says the last use went to somebody else', async () => {
    const { t, coupon, deposited } = await setup();
    const couponId = await coupon({ usageLimit: 1 });
    const { quote, finalize, view, desk } = await deposited();
    await t.run(ctx => ctx.db.patch(couponId, { used: 1 }));
    expect(await quote(400000)).toMatchObject({ total: 1200000, coupon: { code: 'STAY20', notUsed: { code: 'sold_out' } } });
    await finalize(400000);
    const told = { couponCode: 'STAY20', couponNotUsed: { code: 'sold_out' } };
    expect(await view()).toMatchObject({ total: 1200000, rangeFinal: told });
    expect((await desk()).rangeFinal).toMatchObject({ couponNotUsed: { code: 'sold_out' } });
  });

  it('says the direct price is better at that rate', async () => {
    const { coupon, deposited } = await setup(1000);
    await coupon({ benefit: { kind: 'fixed', amount: 100000 } });
    const { quote, finalize, view } = await deposited();
    expect(await quote(300000)).toMatchObject({ total: 800000, coupon: { amount: 100000 } });
    expect(await quote(450000)).toMatchObject({ total: 1215000, coupon: { code: 'STAY20', notUsed: { code: 'direct_better' } } });
    await finalize(450000);
    expect(await view()).toMatchObject({ total: 1215000, rangeFinal: { couponNotUsed: { code: 'direct_better' } } });
    // A lower rate typed later uses it after all, and the reason goes.
    await finalize(300000);
    expect(await view()).toMatchObject({ total: 800000, promotion: { discount: 100000 } });
    expect((await view()).rangeFinal!.couponNotUsed).toBeUndefined();
    // And back again: the code that had been taken off is told off with its reason.
    await finalize(450000);
    expect(await view()).toMatchObject({ total: 1215000, rangeFinal: { couponNotUsed: { code: 'direct_better' } } });
  });
});
