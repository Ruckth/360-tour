// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import schema from './schema';
import { asTestOwner } from './testing/staff.test-support';
import { takePayment } from './testing/takePayment.test-support';
import { reportsOn } from './testing/reports.test-support';

// Guests are offered card here; who is offered it is guestCard.test.ts.
vi.mock('./bookings/payments/config', async original => ({ ...await original<typeof import('./bookings/payments/config')>(), cardOfferedTo: async () => true }));

const modules = import.meta.glob('./**/*.ts');
const range = { minimum: 300000, maximum: 450000, deposit: 50000, conditions: 'Pool access changes the nightly rate.' };
const dates = { checkIn: '2026-12-12', checkOut: '2026-12-15' };

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 11, 3, 6)); });
afterEach(() => { vi.useRealTimers(); });

async function setup(directDiscountPercent = 0) {
  const t = await reportsOn(convexTest(schema, modules));
  const admin = await asTestOwner(t, { emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'owner' });
  const propertyId = await t.run(ctx => ctx.db.insert('properties', {
    slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 20000, currency: 'THB',
    maxGuests: 4, bedrooms: 2, bathrooms: 2, area: 40, images: [], amenities: [], tourRoomIds: [],
    status: 'active', directDiscountPercent,
  }));
  const setRange = (rangedPrice = range) => admin.mutation(api.catalog.properties.update, { propertyId, rangedPrice });
  await setRange();
  const create = () => t.mutation(api.bookings.bookings.create, {
    propertySlug: 'villa', guestName: 'Guest', guestEmail: 'guest@example.com', guestPhone: '+66812345678', ...dates, guests: 2,
  });
  const { bookingId, accessToken } = await create();
  const view = () => t.query(api.bookings.bookings.getById, { id: bookingId, accessToken });
  const read = () => t.run(ctx => ctx.db.get(bookingId));
  const begin = (version?: string, terms?: string, rangeRevision?: number) => t.mutation(internal.bookings.payments.stripe.beginCheckout, {
    bookingId, accessToken, siteUrl: 'https://example.com',
    ...(version ? { rangeReview: { version, locale: 'en' } } : {}),
    ...(terms ? { acceptedTerms: { version: terms, locale: 'en' } } : {}),
    rangeRevision,
  });
  async function save(request: NonNullable<Awaited<ReturnType<typeof begin>>['request']>, sessionId: string) {
    const { expiresAt, attempt, total, currency, checkIn, checkOut } = request;
    await t.mutation(internal.bookings.payments.stripe.saveCheckoutSession, {
      bookingId, accessToken, sessionId, url: 'https://checkout.stripe.com/test', expiresAt, attempt, total, currency, checkIn, checkOut,
    });
  }
  const complete = (sessionId: string, amountTotal: number) => t.mutation(internal.bookings.payments.stripe.completeCheckout, {
    bookingId, sessionId, amountTotal, currency: 'thb', paymentIntentId: `pi_${sessionId}`,
  });
  async function revise(checkOut: string) {
    const booking = (await read())!;
    const next = { ...dates, checkOut, propertySlug: 'villa', guests: 2 };
    const quote = await admin.query(api.bookings.admin.quoteBookingEdit, { ...next, bookingId, revision: booking.revision });
    await admin.mutation(api.bookings.commands.editBooking.editBooking, {
      ...dates, checkOut, bookingId, propertyId, expectedRevision: booking.revision!,
      expectedRangeVersion: quote.rangeOffer!.version, expectedPrice: { total: quote.total, currency: quote.currency },
      guests: 2, guestEmail: 'guest@example.com', guestPhone: '+66812345678', guestName: 'Guest', notifyGuest: false,
    });
    return (await view())!;
  }
  return { t, admin, create, view, read, setRange, revise, begin, save, complete, bookingId, propertyId, accessToken };
}

it('freezes the reviewed range, reserves every paid night and applies one deposit to the final balance', async () => {
  const { t, admin, create, view, read, setRange, begin, save, complete, bookingId, propertyId } = await setup();
  const original = (await view())!;
  expect(original.rangeOffer).toMatchObject({ minimumTotal: 900000, maximumTotal: 1350000, dueNow: 150000 });
  await expect(setRange({ ...range, deposit: 0 })).rejects.toThrow();
  expect(await t.query(api.catalog.properties.getOtaComparison, { slug: 'villa' })).toMatchObject({ pricePerNight: 300000, rangedPrice: range });
  await expect(create()).rejects.toThrow('dates are no longer available');
  await setRange({ ...range, conditions: 'Dates and pool access determine the nightly rate.' });
  await expect(begin(original.rangeOffer!.version, original.pendingTerms!.version)).rejects.toThrow('Review the current price range');
  const current = (await view())!;
  const offer = current.rangeOffer!;
  const request = (await begin(offer.version, current.pendingTerms!.version)).request!;
  expect(request.total).toBe(150000);
  await save(request, 'cs_deposit');
  await complete('cs_deposit', 150000);
  await complete('cs_deposit', 150000);
  expect(await read()).toMatchObject({ status: 'confirmed', paymentStatus: 'pending', amountPaid: 150000, total: 0 });
  expect((await read())?.receiptNumber).toBeUndefined();
  expect(await t.query(api.bookings.calendar.availability.isAvailable, { propertyId, ...dates })).toBe(false);

  await setRange({ ...range, minimum: 400000, maximum: 500000 });
  const revision = (await read())!.revision!;
  const finalize = (rate: number) => admin.mutation(api.bookings.commands.finalizeStayRange.finalizeStayRange, {
    bookingId, expectedRevision: revision, rate, condition: 'Pool access', offerVersion: offer.version,
  });
  await expect(finalize(450001)).rejects.toThrow('within the range');
  await finalize(380000);
  await finalize(380000);
  const final = (await view())!;
  expect(final).toMatchObject({ total: 1140000, amountDue: 990000, netPaid: 150000, rangeOffer: offer, rangeFinal: { rate: 380000, condition: 'Pool access' } });
  const balance = (await begin(undefined, undefined, final.rangeRevision)).request!;
  expect(balance.total).toBe(990000);
  await save(balance, 'cs_balance');
  await complete('cs_balance', 990000);
  expect(await read()).toMatchObject({ status: 'confirmed', paymentStatus: 'paid', amountPaid: 1140000 });
  expect((await read())?.receiptNumber).toBeTruthy();
  const payments = await t.run(ctx => ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', bookingId)).take(3));
  expect(payments).toHaveLength(2);
  expect(payments.map(payment => payment.priceStage)).toEqual(['deposit', 'balance']);
});

it('discounts both bounds and the final total while keeping the original deposit unchanged', async () => {
  const { admin, view, begin, save, complete, bookingId } = await setup(1000);
  const original = (await view())!;
  const offer = original.rangeOffer!;
  expect(offer).toMatchObject({ minimumTotal: 810000, maximumTotal: 1215000, dueNow: 150000 });
  const request = (await begin(offer.version, original.pendingTerms!.version)).request!;
  await save(request, 'cs_deposit');
  await complete('cs_deposit', offer.dueNow);
  const paid = (await view())!;
  // What staff see while they type the rate is what is saved; outside the range there is no figure.
  const quote = (rate: number) => admin.query(api.bookings.admin.quoteStayFinal, { bookingId, rate });
  expect(await quote(range.minimum - 1)).toBeNull();
  expect(await quote(range.minimum)).toEqual({ nights: 3, subtotal: 900000, discount: 90000, coupon: null, total: 810000, currency: 'THB', paid: 150000, due: 660000, credit: 0 });
  await admin.mutation(api.bookings.commands.finalizeStayRange.finalizeStayRange, {
    bookingId, expectedRevision: paid.rangeRevision!, rate: range.minimum, condition: 'Standard access', offerVersion: offer.version,
  });
  expect(await view()).toMatchObject({ total: 810000, discountAmount: 90000, amountDue: 660000, netPaid: 150000 });
});

it('returns a delayed deposit through its original payment after the nights are reassigned', async () => {
  const { t, view, read, begin, save, create, bookingId } = await setup();
  const original = (await view())!;
  const request = (await begin(original.rangeOffer!.version, original.pendingTerms!.version)).request!;
  await save(request, 'cs_late');
  vi.setSystemTime(request.expiresAt + 1);
  await t.mutation(internal.bookings.payments.stripe.expireCheckout, { bookingId, sessionId: 'cs_late' });
  const replacement = await create();
  const late = { bookingId, sessionId: 'cs_late', amountTotal: request.total, currency: 'thb', paymentIntentId: 'pi_late' };
  await t.mutation(internal.bookings.payments.stripe.receiveCheckout, late);
  await t.mutation(internal.bookings.payments.stripe.receiveCheckout, late);
  const payments = () => t.run(ctx => ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', bookingId)).take(3));
  const [payment] = await payments();
  expect(await payments()).toHaveLength(1);
  expect(payment.rangeRefund).toMatchObject({ amount: request.total, status: 'pending' });
  expect(await read()).toMatchObject({ status: 'cancelled', amountPaid: request.total, amountRefunded: 0 });
  const replacementView = await t.query(api.bookings.bookings.getById, { id: replacement.bookingId, accessToken: replacement.accessToken });
  expect(replacementView?.status).toBe('pending');

  const confirmation = {
    paymentIntentId: 'pi_late', chargeId: 'ch_late', eventId: 'evt_refunded', eventCreated: Math.floor(Date.now() / 1000),
    amountRefunded: request.total, amount: request.total, currency: 'thb', refunds: [],
  };
  await t.mutation(internal.bookings.payments.stripe.recordRefund, confirmation);
  await t.mutation(internal.bookings.payments.stripe.recordRefund, confirmation);
  expect(await read()).toMatchObject({ status: 'cancelled', amountPaid: request.total, amountRefunded: request.total, paymentStatus: 'refunded' });
  expect((await payments())[0].rangeRefund?.status).toBe('succeeded');
});

it('queues a full refund through the original payment for a resort cancellation', async () => {
  const { t, admin, create, view, read, begin, save, complete, bookingId } = await setup();
  const original = (await view())!;
  const request = (await begin(original.rangeOffer!.version, original.pendingTerms!.version)).request!;
  await save(request, 'cs_deposit');
  await complete('cs_deposit', request.total);
  await admin.mutation(api.bookings.commands.cancelStay.cancelStay, {
    bookingId, rangeCancellation: 'resort', expectedRevision: (await read())!.revision!, reason: 'Villa cannot honor the reservation',
  });
  expect(await read()).toMatchObject({ status: 'cancelled', amountRefunded: 0 });
  const [deposit] = await t.run(ctx => ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', bookingId)).take(1));
  expect(deposit.rangeRefund).toMatchObject({ amount: request.total, status: 'pending' });
  await expect(create()).resolves.toHaveProperty('bookingId');
});

it('reviews revised dates at the original nightly bounds, collecting just a top-up or retaining credit', async () => {
  const { t, admin, view, read, begin, save, complete, setRange, revise, bookingId, propertyId, accessToken } = await setup();
  const original = (await view())!;
  const request = (await begin(original.rangeOffer!.version, original.pendingTerms!.version)).request!;
  await save(request, 'cs_deposit');
  await complete('cs_deposit', 150000);
  await setRange({ minimum: 600000, maximum: 900000, deposit: 100000, conditions: 'New terms after first payment.' });

  const extended = await revise('2026-12-16');
  expect(extended).toMatchObject({ amountDue: 50000, netPaid: 150000, rangeOffer: { nights: 4, minimum: 300000, maximum: 450000, dueNow: 200000, previousVersion: original.rangeOffer!.version } });
  await expect(begin(original.rangeOffer!.version)).rejects.toThrow('Review the current price range');
  const additional = (await begin(extended.rangeOffer!.version)).request!;
  expect(additional.total).toBe(50000);
  await save(additional, 'cs_topup');
  await complete('cs_topup', 50000);
  await complete('cs_topup', 50000);

  const reduced = await revise('2026-12-14');
  expect(reduced).toMatchObject({ amountDue: 0, netPaid: 200000, payState: 'payable', rangeOffer: { nights: 2, dueNow: 100000 } });
  const accepted = await begin(reduced.rangeOffer!.version);
  expect(accepted).toMatchObject({ request: null });
  expect(accepted.checkoutUrl).toContain('/booking/success');
  const confirmation = (await view())!;
  expect(confirmation.rangeDeposits).toEqual([
    { id: expect.any(String), amount: 150000, currency: 'THB', offer: original.rangeOffer },
    { id: expect.any(String), amount: 50000, currency: 'THB', offer: extended.rangeOffer },
  ]);
  await expect(t.query(api.bookings.bookings.getById, { id: bookingId, accessToken: accessToken + 'x' }))
    .rejects.toThrow('Booking access denied');

  await admin.mutation(api.bookings.commands.finalizeStayRange.finalizeStayRange, {
    bookingId, expectedRevision: (await read())!.revision!, rate: 380000, condition: 'Pool access', offerVersion: reduced.rangeOffer!.version,
  });
  expect(await view()).toMatchObject({ total: 760000, amountDue: 560000, netPaid: 200000 });
  expect(await t.query(api.bookings.calendar.availability.isAvailable, { propertyId, checkIn: '2026-12-14', checkOut: '2026-12-16' })).toBe(true);
});

it('refuses to reset a legacy scalar override to a villa that now uses ranged pricing', async () => {
  const { t, admin, read, bookingId, propertyId } = await setup();
  const priceOverride = { total: 60000, quotedTotal: 60000, reason: 'Legacy rate', by: 'manager', at: Date.now() };
  await t.run(ctx => ctx.db.patch(bookingId, { rangeOffer: undefined, subtotal: 60000, total: 60000, priceOverride }));
  const booking = (await read())!;
  await expect(admin.query(api.bookings.admin.quoteBookingEdit, {
    ...dates, propertySlug: 'villa', guests: 2, bookingId, revision: booking.revision, clearPriceOverride: true,
  })).rejects.toThrow('Create a new booking to use the villa rate');
  await expect(admin.mutation(api.bookings.commands.editBooking.editBooking, {
    ...dates, bookingId, propertyId, guests: 2, guestName: 'Guest', guestPhone: '+66812345678',
    expectedRevision: booking.revision, priceOverride: null,
  })).rejects.toThrow('Create a new booking to use the villa rate');
  expect(await read()).toMatchObject({ total: 60000, priceOverride });
});

it('accepts a credit-only amendment under the original desk deposit policy after settings change', async () => {
  const { t, admin, view, read, begin, revise, bookingId } = await setup();
  const settingsId = await t.run(ctx => ctx.db.insert('siteSettings', {
    key: 'default', cancellationPolicy: 'Policy A', updatedAt: Date.now(), updatedByEmail: 'manager@example.com',
  }));
  const before = (await view())!;
  const originalOffer = before.rangeOffer!;
  const { paymentId } = await admin.mutation(api.bookings.commands.recordPayment.recordPayment, {
    bookingId, expectedRevision: before.rangeRevision!, expectedAmount: originalOffer.dueNow, method: 'cash',
    idempotencyKey: 'desk-policy-a', rangeReview: { version: originalOffer.version, locale: 'en' },
    note: 'Internal note',
  });
  expect((await read())!.termsAcceptance).toBeUndefined();
  await t.run(ctx => ctx.db.patch(settingsId, { cancellationPolicy: 'Policy B' }));
  const amended = await revise('2026-12-14');
  expect(amended).toMatchObject({ amountDue: 0, pendingTerms: { cancellationPolicy: 'Policy A' } });
  const liveTerms = await t.query(api.bookings.bookings.getBookingTerms, {});
  await expect(begin(amended.rangeOffer!.version, liveTerms.version)).rejects.toThrow('terms changed');
  await expect(begin(amended.rangeOffer!.version, amended.pendingTerms!.version)).resolves.toMatchObject({ request: null });
  expect((await read())!.termsAcceptance).toMatchObject({ cancellationPolicy: 'Policy A' });
  expect((await view())!.rangeDeposits).toEqual([{ id: paymentId, amount: 150000, currency: 'THB', offer: originalOffer }]);

  await t.run(ctx => ctx.db.patch(paymentId!, { depositOffer: undefined }));
  expect((await view())!.rangeDeposits).toEqual([{ id: paymentId, amount: 150000, currency: 'THB' }]);
});

it('queues a delayed superseded top-up for review separately from another capture review', async () => {
  const { t, view, read, begin, save, complete, revise, bookingId } = await setup();
  const original = (await view())!;
  const deposit = (await begin(original.rangeOffer!.version, original.pendingTerms!.version)).request!;
  await save(deposit, 'cs_deposit');
  await complete('cs_deposit', deposit.total);
  const extended = await revise('2026-12-16');
  const topup = (await begin(extended.rangeOffer!.version)).request!;
  await save(topup, 'cs_topup');

  const receive = (sessionId: string) => t.mutation(internal.bookings.payments.stripe.receiveCheckout, {
    bookingId, sessionId, amountTotal: topup.total, currency: 'thb',
    paymentIntentId: `pi_${sessionId}`,
  });
  await receive('cs_other_review');
  vi.setSystemTime(topup.expiresAt);
  await t.mutation(internal.bookings.payments.stripe.expireCheckout, { bookingId, sessionId: 'cs_topup' });
  const reduced = await revise('2026-12-14');
  await begin(reduced.rangeOffer!.version);
  await receive('cs_topup');
  await receive('cs_topup');
  const reviews = await t.run(ctx => ctx.db.query('stripeCaptureReviews').withIndex('by_status', q => q.eq('status', 'open')).take(3));
  expect(reviews.map(({ sessionId, reason }) => ({ sessionId, reason }))).toEqual([
    { sessionId: 'cs_other_review', reason: 'Checkout session mismatch' },
    { sessionId: 'cs_topup', reason: 'Checkout session mismatch' },
  ]);
  expect(await read()).toMatchObject({ amountPaid: deposit.total, status: 'confirmed', checkOut: '2026-12-14' });
  expect((await view())!.rangeDeposits).toHaveLength(1);
});

it('settles a discounted final price covered by the deposit and returns the surplus once', async () => {
  const { t, admin, view, read, begin, save, complete, bookingId } = await setup(9000);
  const booking = (await view())!;
  const offer = booking.rangeOffer!;
  const request = (await begin(offer.version, booking.pendingTerms!.version)).request!;
  await save(request, 'cs_credit');
  await complete('cs_credit', offer.dueNow);
  const input = {
    bookingId, expectedRevision: (await read())!.revision!, rate: 300000, condition: 'Standard access', offerVersion: offer.version,
  };
  await admin.mutation(api.bookings.commands.finalizeStayRange.finalizeStayRange, input);
  await admin.mutation(api.bookings.commands.finalizeStayRange.finalizeStayRange, input);
  expect(await view()).toMatchObject({ total: 90000, amountDue: 0, paymentStatus: 'paid', payState: 'settled' });
  const payments = () => t.run(ctx => ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', bookingId)).take(2));
  expect(await payments()).toHaveLength(1);
  expect((await payments())[0].rangeRefund).toMatchObject({ amount: 60000, status: 'pending' });
  await t.mutation(internal.bookings.payments.stripe.recordRefund, {
    paymentIntentId: 'pi_cs_credit', chargeId: 'ch_credit', eventId: 'evt_credit', eventCreated: Math.floor(Date.now() / 1000),
    amountRefunded: 60000, amount: offer.dueNow, currency: 'thb', refunds: [],
  });
  expect(await view()).toMatchObject({ total: 90000, amountDue: 0, netPaid: 90000, paymentStatus: 'paid' });
  expect((await payments())[0].rangeRefund?.status).toBe('succeeded');
});

it('requires a reviewed offer for a desk deposit and exposes only the finalized balance to POS', async () => {
  const { admin, view, read, bookingId } = await setup();
  const guestView = (await view())!;
  const offer = guestView.rangeOffer!;
  const deposit = { bookingId, expectedRevision: guestView.rangeRevision!, expectedAmount: offer.dueNow, method: 'cash' as const, idempotencyKey: 'desk-range-deposit' };
  await expect(admin.mutation(api.bookings.commands.recordPayment.recordPayment, deposit)).rejects.toThrow('Review the current price range');
  await admin.mutation(api.bookings.commands.recordPayment.recordPayment, { ...deposit, rangeReview: { version: offer.version, locale: 'en' } });
  expect((await admin.query(api.pos.orders.ordersForBooking, { bookingId }))!.balance).toMatchObject({ paid: 150000, owed: 0 });
  await admin.mutation(api.bookings.commands.finalizeStayRange.finalizeStayRange, {
    bookingId, expectedRevision: (await read())!.revision!, rate: 380000, condition: 'Pool access', offerVersion: offer.version,
  });
  const { orderId } = await admin.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId });
  const order = (await admin.query(api.pos.orders.getOrder, { orderId }))!;
  expect(order.totals).toMatchObject({ total: 1140000, deposit: 150000, due: 990000 });
  await takePayment(admin, {
    orderId, idempotencyKey: 'desk-range-balance', expectedRevision: order.order.revision!,
    expectedDue: 990000, tenders: [{ method: 'cash', amount: 990000 }],
  });
  expect(await read()).toMatchObject({ amountPaid: 1140000, paymentStatus: 'paid' });
});

it('reports collected deposits as actual cash without counting a completed sale until the final balance is covered', async () => {
  const { admin, view, read, bookingId } = await setup();
  const booking = (await view())!;
  const offer = booking.rangeOffer!;
  const day = '2026-12-03';
  const report = () => admin.query(api.marketing.report.getReport, { from: day, to: day, basis: 'cash' });
  await admin.mutation(api.bookings.commands.recordPayment.recordPayment, {
    bookingId, expectedRevision: booking.rangeRevision!, expectedAmount: offer.dueNow,
    method: 'cash', idempotencyKey: 'ranged-report-deposit', rangeReview: { version: offer.version, locale: 'en' },
  });
  const depositReport = await report();
  expect(depositReport.sales.find(row => row.id === bookingId)).toMatchObject({ paid: false, collected: 150000, discount: 0 });
  expect(depositReport.sales.find(row => row.id === bookingId)?.paidDay).toBeUndefined();
  expect(depositReport.events.filter(row => row.saleId === bookingId)).toMatchObject([{ kind: 'payment', amount: 150000 }]);
  await admin.mutation(api.bookings.commands.finalizeStayRange.finalizeStayRange, {
    bookingId, expectedRevision: (await read())!.revision!, rate: 380000, condition: 'Pool access', offerVersion: offer.version,
  });
  expect((await report()).sales.find(row => row.id === bookingId)).toMatchObject({ paid: false, collected: 150000 });
  await admin.mutation(api.bookings.commands.recordPayment.recordPayment, {
    bookingId, expectedRevision: (await read())!.revision!, expectedAmount: 990000, method: 'cash', idempotencyKey: 'ranged-report-balance',
  });
  const settledReport = await report();
  expect(settledReport.sales.find(row => row.id === bookingId)).toMatchObject({ paid: true, collected: 1140000, paidDay: day });
  expect(settledReport.events.filter(row => row.saleId === bookingId).map(row => row.amount)).toEqual([150000, 990000]);
});

it('counts a previously funded ranged stay as completed on its later settlement day with no new cash', async () => {
  const { admin, view, read, bookingId } = await setup(9000);
  const booking = (await view())!;
  const offer = booking.rangeOffer!;
  await admin.mutation(api.bookings.commands.recordPayment.recordPayment, {
    bookingId, expectedRevision: booking.rangeRevision!, expectedAmount: offer.dueNow, method: 'cash',
    idempotencyKey: 'ranged-report-prepaid', rangeReview: { version: offer.version, locale: 'en' },
  });
  vi.setSystemTime(Date.UTC(2026, 11, 4, 6));
  await admin.mutation(api.bookings.commands.finalizeStayRange.finalizeStayRange, {
    bookingId, expectedRevision: (await read())!.revision!, rate: 300000, condition: 'Standard access', offerVersion: offer.version,
  });
  const day = '2026-12-04';
  const report = await admin.query(api.marketing.report.getReport, { from: day, to: day, basis: 'cash' });
  expect(report.sales.find(row => row.id === bookingId)).toMatchObject({ paid: true, paidDay: day, settlementDay: day });
  expect(report.events.filter(row => row.saleId === bookingId)).toEqual([]);
});
