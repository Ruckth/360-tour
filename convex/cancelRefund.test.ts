// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { notifyAppointment } from './notifications/model';
import { NOON, TODAY, visitWorld } from './testing/customerVisit.test-support';
import { sendingOn } from './testing/appointments.test-support';
import { takePayment } from './testing/takePayment.test-support';

/** Cancelling, no-shows and refunds: what they do to the bill, the visits of a stay and the money. */
const modules = import.meta.glob('./**/*.ts');
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOON }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function setup() {
  const world = await visitWorld(modules);
  const { t, owner, customerId } = world;
  /** A ฿100 villa not paid yet, from yesterday unless said. */
  const stay = async (more: Partial<Doc<'bookings'>> = {}, [checkIn, checkOut] = ['2026-11-09', '2026-11-12']) => {
    const id = await world.stay(checkIn, checkOut, { customerId });
    await t.run(ctx => ctx.db.patch(id, { nights: Math.round((Date.parse(checkOut) - Date.parse(checkIn)) / 86_400_000), ...more }));
    return id;
  };
  /** A ฿10 massage today, booked from the stay when one is given. */
  const visit = async (bookingId?: Id<'bookings'>, more: Partial<Doc<'appointments'>> = {}) => {
    const id = await world.appointment({ customerId, time: '10:00' });
    await t.run(ctx => ctx.db.patch(id, { bookingId, ...more }));
    return id;
  };
  const bill = async (...sources: Array<{ bookingId: Id<'bookings'> } | { appointmentId: Id<'appointments'> }>) => {
    const { orderId } = await owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Water', price: 500 } });
    for (const source of sources) await owner.mutation(api.pos.commands.attach.attach, { orderId, ...source });
    return orderId;
  };
  const order = async (orderId: Id<'orders'>) => (await owner.query(api.pos.orders.getOrder, { orderId }))!;
  const get = <T extends 'bookings' | 'appointments' | 'orders'>(id: Id<T>) => t.run(ctx => ctx.db.get(id)) as Promise<Doc<T>>;
  const revision = async (id: Id<'bookings'> | Id<'appointments'>) => (await get<'bookings' | 'appointments'>(id)).revision ?? 0;
  const cancelVisit = async (appointmentId: Id<'appointments'>) => owner.mutation(api.services.commands.cancelAppointment.cancelAppointment, { appointmentId, expectedRevision: await revision(appointmentId), reason: 'Guest is unwell' });
  const noShow = async (appointmentId: Id<'appointments'>) => owner.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId, expectedRevision: await revision(appointmentId), status: 'no_show' });
  return { ...world, stay, visit, bill, order, get, revision, cancelVisit, noShow };
}

describe('an unpaid bill with a visit that will not happen', () => {
  it.each(['cancelVisit', 'noShow'] as const)('loses the visit by itself and keeps the rest (%s)', async how => {
    const s = await setup();
    const visit = await s.visit();
    const orderId = await s.bill({ appointmentId: visit });
    expect((await s.order(orderId)).totals.due).toBe(1500);
    await s[how](visit);
    const after = await s.order(orderId);
    expect(after.lines.map(line => line.name)).toEqual(['Water']);
    expect(after.totals.due).toBe(500);
    expect(after.audit[0]).toMatchObject({ kind: 'source_removed', actor: 'owner@example.com', note: how === 'noShow' ? 'Thai Massage: marked no-show' : 'Thai Massage: cancelled' });
  });

  it('keeps the visit while somebody is paying the bill', async () => {
    const s = await setup();
    const visit = await s.visit();
    const orderId = await s.bill({ appointmentId: visit });
    await s.t.run(async ctx => {
      const { revision } = (await ctx.db.get(orderId))!;
      const activeOnlineAttemptId = await ctx.db.insert('onlinePaymentAttempts', {
        orderId, attemptKey: 'guest-pays', method: 'card', providerId: 'stripe', mode: 'hosted', state: 'reserved', saleOrigin: 'guest_web', guestLocale: 'en',
        source: { kind: 'desk_bill' }, quote: { revision, amountMinor: 1500, currency: 'THB' }, holdUntil: NOON + 60_000, createdAt: NOON, updatedAt: NOON,
      });
      await ctx.db.patch(orderId, { activeOnlineAttemptId });
    });
    await s.cancelVisit(visit);
    expect((await s.t.run(ctx => ctx.db.query('orderLines').collect())).filter(line => line.appointmentId)).toHaveLength(1);
  });

  it('loses a cancelled stay too', async () => {
    const s = await setup();
    const bookingId = await s.stay({}, [TODAY, '2026-11-12']);
    const orderId = await s.bill({ bookingId });
    await s.owner.mutation(api.bookings.commands.cancelStay.cancelStay, { bookingId, expectedRevision: await s.revision(bookingId), reason: 'Guest cancelled', notifyGuest: false });
    expect((await s.order(orderId)).lines.map(line => line.name)).toEqual(['Water']);
  });

  it.each([['its hold ran out', 'Stay · Villa: the hold ran out'], ['the guest cancelled it in the chat', 'Stay · Villa: cancelled']] as const)('loses a stay when %s', async (how, note) => {
    const s = await setup();
    const bookingId = await s.stay({}, ['2026-11-12', '2026-11-14']);
    const orderId = await s.bill({ bookingId });
    const sessionId = await s.t.run(async ctx => {
      const chatSessionId = await ctx.db.insert('conversations', { channel: 'web', visitorId: 'web:guest', createdAt: NOON });
      await ctx.db.patch(bookingId, { status: 'pending', chatSessionId, createdAt: NOON - 2 * 86_400_000, unpaidHoldExpiresAt: NOON - 1 });
      await ctx.db.patch(chatSessionId, { pendingCancellation: { bookingId, createdAt: NOON - 1000 } });
      return chatSessionId;
    });
    if (note.endsWith('cancelled')) await s.t.mutation(internal.bookings.bookings.cancelChatBooking, { sessionId, reference: 'VISIT', turnStartedAt: NOON });
    else await s.t.mutation(internal.bookings.maintenance.expirePending, {});
    expect((await s.get(bookingId)).status).toBe('cancelled');
    const after = await s.order(orderId);
    expect(after.lines.map(line => line.name)).toEqual(['Water']);
    expect(after.audit[0]).toMatchObject({ kind: 'source_removed', note });
  });
});

describe('cancelling a stay', () => {
  const cancelStay = api.bookings.commands.cancelStay.cancelStay;

  it('cancels the massages staff left ticked in the same save, and only those', async () => {
    const s = await setup();
    const bookingId = await s.stay({}, ['2026-11-12', '2026-11-14']);
    const [gone, kept] = [await s.visit(bookingId), await s.visit(bookingId)];
    const visits = [{ appointmentId: gone, expectedRevision: await s.revision(gone) }];
    await s.owner.mutation(cancelStay, { bookingId, expectedRevision: await s.revision(bookingId), reason: 'Flight cancelled', visits });
    expect(await s.get(gone)).toMatchObject({ status: 'cancelled', cancellationReason: 'Flight cancelled', cancelledBy: 'owner@example.com' });
    expect((await s.get(kept)).status).toBe('booked');
  });

  it('tells the guest of a massage cancelled with the stay only when staff tell them', async () => {
    const s = await setup();
    const jobs = await sendingOn(s.t);
    const start = NOON + 3 * 86_400_000;
    for (const notifyGuest of [false, true]) {
      const bookingId = await s.stay({}, ['2026-11-12', '2026-11-14']);
      const appointmentId = await s.visit(bookingId, { guestEmail: 'guest@example.com', start, end: start + 3_600_000, blockedUntil: start + 3_600_000 });
      await s.owner.mutation(cancelStay, { bookingId, expectedRevision: await s.revision(bookingId), notifyGuest, visits: [{ appointmentId, expectedRevision: await s.revision(appointmentId) }] });
      const told = (await jobs()).filter(job => /^dropped/.test(job));
      expect(told).toEqual(notifyGuest ? [`dropped skipped ${start}`, `dropped due ${start}`] : [`dropped skipped ${start}`]);
      // Booked again it is news to the guest, who may have heard that it was off.
      expect((await s.get(appointmentId)).status).toBe('cancelled');
    }
  });

  it('leaves nothing to say in a message that waits when a massage is cancelled quietly', async () => {
    const s = await setup();
    const jobs = await sendingOn(s.t);
    const bookingId = await s.stay({}, ['2026-11-12', '2026-11-14']);
    const start = NOON + 3 * 86_400_000, hour = 3_600_000;
    const appointmentId = await s.visit(bookingId, { guestEmail: 'guest@example.com', start, end: start + hour, blockedUntil: start + hour });
    // Moved a minute ago: that message has not gone yet.
    await s.t.run(async ctx => {
      const before = (await ctx.db.get(appointmentId))!;
      await ctx.db.patch(appointmentId, { start: start + hour, end: start + 2 * hour, blockedUntil: start + 2 * hour });
      await notifyAppointment(ctx, appointmentId, before);
    });
    expect(await jobs()).toEqual([`moved due ${start + hour}`]);
    await s.owner.mutation(cancelStay, { bookingId, expectedRevision: await s.revision(bookingId), notifyGuest: false, visits: [{ appointmentId, expectedRevision: await s.revision(appointmentId) }] });
    expect((await jobs({ waited: true })).filter(job => !/ skipped /.test(job))).toEqual([]);
  });

  it('saves nothing when a ticked massage was changed, paid or done meanwhile, or is of another stay', async () => {
    const s = await setup();
    const bookingId = await s.stay({}, ['2026-11-12', '2026-11-14']);
    const other = await s.visit(await s.stay({}, ['2026-11-20', '2026-11-21']));
    const changed = await s.visit(bookingId, { revision: 3 });
    const paid = await s.visit(bookingId, { paymentStatus: 'paid', amountPaid: 1000 });
    const deposit = await s.visit(bookingId, { amountPaid: 300 });
    const done = await s.visit(bookingId, { status: 'completed' });
    for (const [appointmentId, message] of [[changed, 'changed since you opened it'], [paid, 'was paid'], [deposit, 'was paid'], [done, 'already done'], [other, 'another stay']] as const) {
      const expectedRevision = appointmentId === changed ? 2 : await s.revision(appointmentId);
      await expect(s.owner.mutation(cancelStay, { bookingId, expectedRevision: await s.revision(bookingId), visits: [{ appointmentId, expectedRevision }] })).rejects.toThrow(message);
      expect((await s.get(bookingId)).status).toBe('confirmed');
    }
    const { appointments } = await s.owner.query(api.bookings.admin.stayAppointments, { bookingId });
    expect(Object.fromEntries(appointments.map(visit => [visit._id, visit.stays]))).toEqual({ [changed]: null, [paid]: 'paid', [deposit]: 'paid', [done]: 'done' });
    expect(appointments[0]).toMatchObject({ therapist: 'Example Therapist', revision: 3 });
  });

  /** A stay paid ฿60 in cash and ฿40 by card. */
  async function paidTwice(more: Partial<Doc<'bookings'>> = {}, dates: [string, string] = ['2026-11-12', '2026-11-14']) {
    const s = await setup();
    const bookingId = await s.stay(more, dates);
    for (const [method, amount] of [['cash', 6000], ['card', 4000]] as const) {
      // The price went up after the first payment, so the rest was paid another way.
      await s.t.run(ctx => ctx.db.patch(bookingId, { total: method === 'cash' ? 6000 : 10000 }));
      await s.owner.mutation(api.bookings.commands.recordPayment.recordPayment, { bookingId, expectedRevision: await s.revision(bookingId), expectedAmount: amount, method, idempotencyKey: `pay-${method}-1` });
    }
    const financials = async () => (await s.owner.query(api.bookings.admin.bookingFinancials, { bookingId }))!;
    const payments = Object.fromEntries((await financials()).payments.map(payment => [payment.method, payment._id]));
    const row = (method: 'cash' | 'card', amount: number) => ({ amount, currency: 'THB', method, reason: 'Guest cancelled', idempotencyKey: `back-${method}-1`, paymentId: payments[method] as Id<'bookingPayments'> });
    return { ...s, bookingId, financials, row };
  }

  it('gives each payment back its own way in one save, and a repeat changes nothing', async () => {
    const s = await paidTwice();
    const args = { bookingId: s.bookingId, expectedRevision: await s.revision(s.bookingId), refunds: [s.row('cash', 6000), s.row('card', 1000)] };
    await s.owner.mutation(cancelStay, args);
    expect((await s.financials()).refunds.map(refund => [refund.method, refund.amount]).sort()).toEqual([['card', 1000], ['cash', 6000]]);
    expect((await s.get(s.bookingId)).amountRefunded).toBe(7000);
    await expect(s.owner.mutation(cancelStay, args)).resolves.toEqual({ replayed: true });
    await expect(s.owner.mutation(cancelStay, { ...args, refunds: [s.row('cash', 6000)] })).rejects.toThrow('different refund');
    expect((await s.get(s.bookingId)).amountRefunded).toBe(7000);
  });

  it('saves none of it when one row is more than its payment', async () => {
    const s = await paidTwice();
    await expect(s.owner.mutation(cancelStay, { bookingId: s.bookingId, expectedRevision: await s.revision(s.bookingId), refunds: [s.row('cash', 6000), s.row('card', 4100)] })).rejects.toThrow('At most');
    expect(await s.get(s.bookingId)).toMatchObject({ status: 'confirmed', amountRefunded: 0 });
    expect((await s.financials()).refunds).toEqual([]);
  });

  it('is refused once the guest checked in: they leave early instead, with what goes back', async () => {
    const s = await paidTwice({ stayStatus: 'checked_in' }, ['2026-11-09', '2026-11-11']);
    await expect(s.owner.mutation(cancelStay, { bookingId: s.bookingId, expectedRevision: await s.revision(s.bookingId) })).rejects.toThrow('Leaving early');
    await expect(s.owner.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId: s.bookingId, action: 'cancel' })).rejects.toThrow('Leaving early');
    const booking = await s.get(s.bookingId);
    const leave = { bookingId: s.bookingId, propertyId: booking.propertyId, checkIn: booking.checkIn, checkOut: TODAY, guests: 1, guestName: 'Guest', guestPhone: booking.guestPhone, expectedRevision: await s.revision(s.bookingId), notifyGuest: false };
    // One of two nights stays: ฿50 is kept, so no more than ฿50 can go back.
    await expect(s.owner.mutation(api.bookings.commands.editBooking.editBooking, { ...leave, refunds: [s.row('cash', 6000)] })).rejects.toThrow('Only the credit');
    expect((await s.get(s.bookingId)).checkOut).toBe('2026-11-11');
    await s.owner.mutation(api.bookings.commands.editBooking.editBooking, { ...leave, refunds: [s.row('cash', 1000), s.row('card', 4000)] });
    expect(await s.get(s.bookingId)).toMatchObject({ checkOut: TODAY, nights: 1, total: 5000, amountRefunded: 5000, stayStatus: 'checked_in', status: 'confirmed' });
  });
});

describe('a guest who never came', () => {
  const cancelStay = api.bookings.commands.cancelStay.cancelStay;

  it('is recorded as a no-show from the next morning, keeps the money and frees the nights', async () => {
    const s = await setup();
    const bookingId = await s.stay({ amountPaid: 6000 });
    await s.owner.mutation(cancelStay, { bookingId, expectedRevision: await s.revision(bookingId), noShow: true });
    expect(await s.get(bookingId)).toMatchObject({ status: 'cancelled', noShow: true, amountPaid: 6000, amountRefunded: 0 });
    expect(await s.t.run(ctx => ctx.db.query('availability').collect())).toEqual([]);
    expect((await s.owner.query(api.bookings.admin.getForAdmin, { bookingId }))!.noShow).toBe(true);
    // Opened again, it is a stay like any other.
    await s.owner.mutation(api.bookings.commands.reopenBooking.reopenBooking, { bookingId, expectedRevision: await s.revision(bookingId), confirmed: true, reason: 'Came after all' });
    expect((await s.get(bookingId)).noShow).toBeUndefined();
  });

  it('can still come on the day itself, and is not one after check-in', async () => {
    const s = await setup();
    const today = await s.stay({}, [TODAY, '2026-11-12']);
    await expect(s.owner.mutation(cancelStay, { bookingId: today, expectedRevision: await s.revision(today), noShow: true })).rejects.toThrow('from the day after');
    expect((await s.get(today)).status).toBe('confirmed');
  });
});

describe('a check-in or check-out tapped on the wrong stay', () => {
  const record = api.bookings.commands.updateBooking.recordStayStatus, cancelStay = api.bookings.commands.cancelStay.cancelStay;

  it.each(['checked_in', 'checked_out'] as const)('is taken back with a reason, and the stay can be cancelled again (%s)', async stayStatus => {
    const s = await setup();
    const bookingId = await s.stay({ stayStatus }, [TODAY, '2026-11-12']);
    await expect(s.owner.mutation(cancelStay, { bookingId, expectedRevision: await s.revision(bookingId) })).rejects.toThrow();
    const args = { bookingId, expectedRevision: await s.revision(bookingId), status: 'not_checked_in' as const };
    await expect(s.owner.mutation(record, args)).rejects.toThrow('reason');
    await s.owner.mutation(record, { ...args, reason: 'Tapped on the wrong stay' });
    // The answer was lost and the button pressed again.
    await s.owner.mutation(record, { ...args, reason: 'Tapped on the wrong stay' });
    const after = await s.get(bookingId);
    expect([after.stayStatus, after.revision]).toEqual([undefined, args.expectedRevision + 1]);
    const { page } = await s.owner.query(api.bookings.admin.bookingHistory, { bookingId, paginationOpts: { numItems: 5, cursor: null } });
    expect(page.filter(row => row.kind === 'stay_status_changed')).toMatchObject([{ actor: 'owner@example.com', reason: 'Tapped on the wrong stay', before: { stayStatus }, after: { stayStatus: null } }]);
    await expect(s.owner.mutation(record, { ...args, expectedRevision: after.revision!, reason: 'Again' })).rejects.toThrow('not checked in');
    await s.owner.mutation(cancelStay, { bookingId, expectedRevision: after.revision! });
    expect((await s.get(bookingId)).status).toBe('cancelled');
  });

  it('can be a no-show the morning after, and a check-out by mistake goes back to checked in', async () => {
    const s = await setup();
    const bookingId = await s.stay({ stayStatus: 'checked_in' });
    await expect(s.owner.mutation(cancelStay, { bookingId, expectedRevision: await s.revision(bookingId), noShow: true })).rejects.toThrow();
    await s.owner.mutation(record, { bookingId, expectedRevision: await s.revision(bookingId), status: 'not_checked_in', reason: 'Tapped on the wrong stay' });
    await s.owner.mutation(cancelStay, { bookingId, expectedRevision: await s.revision(bookingId), noShow: true });
    expect(await s.get(bookingId)).toMatchObject({ status: 'cancelled', noShow: true });
    const left = await s.stay({ stayStatus: 'checked_out' });
    await s.owner.mutation(record, { bookingId: left, expectedRevision: await s.revision(left), status: 'checked_in', reason: 'Tapped on the wrong stay' });
    expect((await s.get(left)).stayStatus).toBe('checked_in');
  });
});

describe('leaving early', () => {
  const edit = api.bookings.commands.editBooking.editBooking, DAY = 86_400_000;
  const offer = {
    version: 'stay-range.1.test', propertyName: 'Villa', propertySlug: 'villa', checkIn: '2026-11-08', checkOut: '2026-11-14', nights: 6, currency: 'THB',
    minimum: 10000, maximum: 20000, deposit: 5000, minimumTotal: 60000, maximumTotal: 120000, dueNow: 30000, conditions: 'Season', termsVersion: '1', cancellationPolicy: 'Free', directDiscountPercent: 0,
  };
  /** In the villa from 8 to 14 November for ฿100 a night; today is the 10th. */
  async function inVilla(more: Partial<Doc<'bookings'>> = {}) {
    const s = await setup();
    const bookingId = await s.stay({ stayStatus: 'checked_in', subtotal: 60000, total: 60000, ...more }, ['2026-11-08', '2026-11-14']);
    const args = async (extra: object = {}) => {
      const { propertyId, checkIn, guests, guestName, guestPhone } = await s.get(bookingId);
      return { bookingId, propertyId, checkIn, checkOut: TODAY, guests, guestName, guestPhone, expectedRevision: await s.revision(bookingId), notifyGuest: false, ...extra };
    };
    const quote = async (extra: object = {}) => s.owner.query(api.bookings.admin.quoteBookingEdit, { bookingId, propertySlug: 'villa', checkIn: '2026-11-08', checkOut: TODAY, guests: 1, ...extra });
    const pay = (origin: 'manual' | 'online', amount: number) => s.t.run(async ctx => {
      const booking = (await ctx.db.get(bookingId))!;
      await ctx.db.patch(bookingId, { amountPaid: booking.amountPaid + amount });
      return ctx.db.insert('bookingPayments', { bookingId, origin, amount, currency: 'THB', method: origin === 'online' ? 'stripe' : 'cash', effectiveAt: NOON, recordedAt: NOON, recordedBy: 'test', refunded: 0, status: 'recorded', ...(origin === 'online' ? { providerPaymentIntentId: 'pi_test' } : {}) });
    });
    const back = (paymentId: Id<'bookingPayments'>, method: 'cash' | 'stripe', amount: number) => ({ paymentId, method, amount, currency: 'THB', reason: 'Left early: Unwell', idempotencyKey: `leaving-${method}-1` });
    return { ...s, bookingId, args, quote, pay, back };
  }

  it('keeps the booked price per night, also when the villa has a price range, another currency or room for fewer by now', async () => {
    const s = await inVilla();
    await s.t.run(ctx => ctx.db.patch(s.propertyId, { rangedPrice: { minimum: 10000, maximum: 20000, deposit: 5000, conditions: 'Season' }, pricePerNight: 99900, currency: 'EUR' }));
    expect(await s.quote()).toMatchObject({ total: 20000, currency: 'THB', repriced: true });
    await s.owner.mutation(edit, await s.args({ expectedPrice: { total: 20000, currency: 'THB' }, leavingEarly: { reason: 'Unwell' } }));
    expect(await s.get(s.bookingId)).toMatchObject({ checkOut: TODAY, nights: 2, total: 20000, currency: 'THB' });
    const { page } = await s.owner.query(api.bookings.admin.bookingHistory, { bookingId: s.bookingId, paginationOpts: { numItems: 1, cursor: null } });
    expect(page[0]).toMatchObject({ kind: 'edited', reason: 'Left early: Unwell' });
    // An agreed price too, and only for fewer nights: more nights still need a new booking.
    const agreed = await inVilla({ total: 48000, priceOverride: { total: 48000, quotedTotal: 60000, reason: 'Friend', by: 'test', at: 1 } });
    await agreed.t.run(ctx => ctx.db.patch(agreed.propertyId, { rangedPrice: { minimum: 10000, maximum: 20000, deposit: 5000, conditions: 'Season' } }));
    await expect(agreed.owner.mutation(edit, await agreed.args({ checkOut: '2026-11-16', priceOverride: { total: 60000, reason: 'Friend' } }))).rejects.toThrow('Create a new booking');
    await agreed.owner.mutation(edit, await agreed.args({ priceOverride: { total: 16000, reason: 'Friend' }, leavingEarly: { reason: 'Unwell' } }));
    expect(await agreed.get(agreed.bookingId)).toMatchObject({ total: 16000, priceOverride: { quotedTotal: 20000 } });
  });

  it('asks for a reason in an archived villa, and the one given here is enough', async () => {
    const s = await inVilla();
    await s.t.run(ctx => ctx.db.patch(s.propertyId, { status: 'archived' }));
    await expect(s.owner.mutation(edit, await s.args())).rejects.toThrow('archived');
    await s.owner.mutation(edit, await s.args({ leavingEarly: { reason: 'Unwell' } }));
    expect(await s.get(s.bookingId)).toMatchObject({ checkOut: TODAY, total: 20000 });
  });

  it('is only for a guest who is here and gives nights up', async () => {
    const s = await inVilla({ stayStatus: undefined });
    await expect(s.owner.mutation(edit, await s.args({ leavingEarly: { reason: 'Unwell' } }))).rejects.toThrow('checked in');
    const here = await inVilla();
    await expect(here.owner.mutation(edit, await here.args({ checkOut: '2026-11-15', leavingEarly: { reason: 'Unwell' } }))).rejects.toThrow('sooner');
    await expect(here.owner.mutation(edit, await here.args({ leavingEarly: { reason: ' ' } }))).rejects.toThrow();
  });

  it('ends a price-range stay at what is kept, with no new yes from the guest, and sends online money back through Stripe', async () => {
    const s = await inVilla({ rangeOffer: offer, rangeReview: { version: offer.version, locale: 'en', acceptedAt: 1 } as never, subtotal: 0, total: 0 });
    const cash = await s.pay('manual', 30000), online = await s.pay('online', 20000);
    expect((await s.quote({ leavingEarly: true })).leaving).toEqual({ slept: null });
    const leaving = { reason: 'Unwell', total: 25000 };
    // Never more back than what is left over the price kept.
    await expect(s.owner.mutation(edit, await s.args({ leavingEarly: leaving, refunds: [s.back(cash, 'cash', 25100)] }))).rejects.toThrow();
    await expect(s.owner.mutation(edit, await s.args({ leavingEarly: { ...leaving, total: 50100 } }))).rejects.toThrow('final rate');
    await expect(s.owner.mutation(edit, await s.args({ leavingEarly: { reason: 'Unwell' } }))).rejects.toThrow('kept');
    await s.owner.mutation(edit, await s.args({ expectedPrice: { total: 25000, currency: 'THB' }, leavingEarly: leaving, refunds: [s.back(cash, 'cash', 10000), s.back(online, 'stripe', 15000)] }));
    const after = await s.get(s.bookingId);
    expect(after).toMatchObject({ checkOut: TODAY, nights: 2, total: 25000, subtotal: 25000, discountAmount: 0, paymentStatus: 'paid', amountPaid: 50000, amountRefunded: 10000, rangeFinal: { rate: 12500, condition: 'Left early', by: 'owner@example.com' }, rangeOffer: { nights: 2, checkOut: TODAY, previousVersion: offer.version } });
    expect(after.rangeReview?.version).toBe(offer.version);
    expect(await s.t.run(ctx => ctx.db.get(online))).toMatchObject({ refunded: 0, rangeRefund: { amount: 15000, status: 'pending' } });
  });

  it('ends a price-range stay at its final rate for the nights slept, and may keep more or give more back', async () => {
    const final = { rate: 15000, condition: 'Pool', by: 'test', at: 1 };
    const range = { rangeOffer: offer, rangeFinal: final, subtotal: 90000, total: 90000 };
    const s = await inVilla({ ...range, paymentStatus: 'paid' });
    const cash = await s.pay('manual', 90000);
    expect((await s.quote({ leavingEarly: true })).leaving).toEqual({ slept: 30000 });
    await s.owner.mutation(edit, await s.args({ leavingEarly: { reason: 'Unwell', total: 30000 }, refunds: [s.back(cash, 'cash', 60000)] }));
    expect(await s.get(s.bookingId)).toMatchObject({ total: 30000, paymentStatus: 'paid', amountRefunded: 60000, rangeFinal: { rate: 15000, condition: 'Pool' } });
    // Not paid in full: the nights slept are still owed.
    const owing = await inVilla(range);
    await owing.pay('manual', 20000);
    await expect(owing.owner.mutation(edit, await owing.args({ leavingEarly: { reason: 'Unwell', total: 30001 } }))).rejects.toThrow('final rate');
    await owing.owner.mutation(edit, await owing.args({ leavingEarly: { reason: 'Unwell', total: 30000 } }));
    expect(await owing.get(owing.bookingId)).toMatchObject({ total: 30000, paymentStatus: 'pending' });
  });

  it('cancels the ticked massages after the new check-out, and tells the guest of none of it', async () => {
    const s = await inVilla();
    const jobs = await sendingOn(s.t);
    const later = async (days: number) => s.visit(s.bookingId, { guestEmail: 'guest@example.com', start: NOON + days * DAY, end: NOON + days * DAY + 3_600_000, blockedUntil: NOON + days * DAY + 3_600_000 });
    const [gone, kept] = [await later(2), await later(3)];
    const visits = [{ appointmentId: gone, expectedRevision: await s.revision(gone) }];
    await s.owner.mutation(edit, await s.args({ leavingEarly: { reason: 'Unwell', visits } }));
    expect(await s.get(gone)).toMatchObject({ status: 'cancelled', cancellationReason: 'Left early: Unwell' });
    expect((await s.get(kept)).status).toBe('booked');
    expect((await jobs({ waited: true })).filter(job => !/ skipped /.test(job))).toEqual([]);
  });
});

describe('a guest expected later than booked', () => {
  const stillComing = api.bookings.commands.updateBooking.stillComing;
  it('is off the did-not-arrive list for the day, in the history, and can still be a no-show', async () => {
    const s = await setup();
    const stay = await s.stay();
    await s.owner.mutation(stillComing, { bookingId: stay, expectedRevision: await s.revision(stay) });
    expect(await s.get(stay)).toMatchObject({ status: 'confirmed', stillComingOn: TODAY });
    expect((await s.owner.query(api.bookings.admin.getForAdmin, { bookingId: stay }))).toMatchObject({ stillComingOn: TODAY });
    expect((await s.owner.query(api.bookings.admin.bookingHistory, { bookingId: stay, paginationOpts: { numItems: 5, cursor: null } })).page[0]).toMatchObject({ kind: 'still_coming', actor: 'owner@example.com' });
    await expect(s.owner.mutation(stillComing, { bookingId: stay, expectedRevision: 0 })).rejects.toThrow('changed');
    await s.owner.mutation(api.bookings.commands.cancelStay.cancelStay, { bookingId: stay, expectedRevision: await s.revision(stay), noShow: true, notifyGuest: false });
    expect(await s.get(stay)).toMatchObject({ status: 'cancelled', noShow: true });
  });

  it('is only said of a guest who should have been here', async () => {
    const s = await setup();
    const stay = await s.stay({}, [TODAY, '2026-11-14']);
    await expect(s.owner.mutation(stillComing, { bookingId: stay, expectedRevision: await s.revision(stay) })).rejects.toThrow('should have arrived on an earlier day');
    const over = await s.stay({}, ['2026-11-07', '2026-11-09']);
    await expect(s.owner.mutation(stillComing, { bookingId: over, expectedRevision: await s.revision(over) })).rejects.toThrow('already over');
  });
});

describe('a guest who arrives after midnight', () => {
  const record = api.bookings.commands.updateBooking.recordStayStatus;
  const stillComing = api.bookings.commands.updateBooking.stillComing;
  /** 00:10 and 06:00 on the night after TODAY. */
  const NIGHT = Date.parse('2026-11-10T17:10:00Z'), MORNING = Date.parse('2026-11-10T23:00:00Z');
  const booked = async () => { const s = await setup(); const stay = await s.stay({}, [TODAY, '2026-11-14']); return { ...s, stay }; };

  it('is checked in without a reason, and is not yet a guest who never came', async () => {
    const s = await booked();
    vi.setSystemTime(NIGHT);
    await expect(s.owner.mutation(stillComing, { bookingId: s.stay, expectedRevision: await s.revision(s.stay) })).rejects.toThrow('should have arrived');
    await expect(s.owner.mutation(api.bookings.commands.cancelStay.cancelStay, { bookingId: s.stay, expectedRevision: await s.revision(s.stay), noShow: true, notifyGuest: false })).rejects.toThrow('06:00');
    await s.owner.mutation(record, { bookingId: s.stay, expectedRevision: await s.revision(s.stay), status: 'checked_in' });
    expect(await s.get(s.stay)).toMatchObject({ stayStatus: 'checked_in' });
  });

  it('did not arrive from 06:00, and checking them in then needs a reason', async () => {
    const s = await booked();
    vi.setSystemTime(MORNING);
    await expect(s.owner.mutation(record, { bookingId: s.stay, expectedRevision: await s.revision(s.stay), status: 'checked_in' })).rejects.toThrow('reason');
    await s.owner.mutation(stillComing, { bookingId: s.stay, expectedRevision: await s.revision(s.stay) });
    expect(await s.get(s.stay)).toMatchObject({ stillComingOn: '2026-11-11' });
  });

  it('lists a departed, unrecorded stay that still owes, for a month', async () => {
    const s = await setup();
    const owes = await s.stay({}, ['2026-10-12', '2026-10-14']);
    // Older than that: the customer debt list has it.
    await s.stay({}, ['2026-10-01', '2026-10-03']);
    await s.stay({ paymentStatus: 'paid', amountPaid: 10000 }, ['2026-10-05', '2026-10-07']);
    await s.stay({ stayStatus: 'checked_out' }, ['2026-10-09', '2026-10-11']);
    const listed = await s.owner.query(api.bookings.admin.listForAdmin, { from: '2026-11-03', to: '2026-11-11', bookingsOnly: true, includeRecordedStays: true });
    expect(listed.bookings.map(row => row._id)).toEqual([owes]);
    expect(listed.complete).toBe(true);
  });
});

describe('cancelling a massage', () => {
  const cancel = api.services.commands.cancelAppointment.cancelAppointment;

  /** A massage paid at the desk by card. */
  async function paidVisit() {
    const s = await setup();
    const visit = await s.visit();
    await s.owner.mutation(api.services.commands.markAppointmentPaid.markAppointmentPaid, { appointmentId: visit, expectedRevision: await s.revision(visit), method: 'card', idempotencyKey: 'pay-visit-card' });
    const { payments } = await s.owner.query(api.services.admin.getAppointmentFinancials, { appointmentId: visit });
    const refund = (amount: number) => ({ amount, currency: 'THB', method: 'card' as const, reason: 'Guest is unwell', idempotencyKey: 'back-visit-card', effectiveAt: NOON, paymentId: payments[0]._id });
    return { ...s, visit, refund };
  }

  it('records the refund in the same save, and a repeat changes nothing', async () => {
    const s = await paidVisit();
    const args = { appointmentId: s.visit, expectedRevision: await s.revision(s.visit), reason: 'Guest is unwell', refunds: [s.refund(700)] };
    await s.owner.mutation(cancel, args);
    expect(await s.get(s.visit)).toMatchObject({ status: 'cancelled', amountPaid: 1000, amountRefunded: 700 });
    const revision = await s.revision(s.visit);
    await s.owner.mutation(cancel, args);
    await expect(s.owner.mutation(cancel, { ...args, refunds: [s.refund(600)] })).rejects.toThrow('different details');
    expect([await s.revision(s.visit), (await s.get(s.visit)).amountRefunded]).toEqual([revision, 700]);
  });

  it('stays booked when the refund can not be recorded', async () => {
    const s = await paidVisit();
    await expect(s.owner.mutation(cancel, { appointmentId: s.visit, expectedRevision: await s.revision(s.visit), refunds: [s.refund(1100)] })).rejects.toThrow('left to refund');
    expect(await s.get(s.visit)).toMatchObject({ status: 'booked', amountRefunded: 0 });
  });
});

describe('money paid on a bill', () => {
  /** The bill paid with ฿60 cash and the rest by card. */
  async function paidTwoWays(s: Awaited<ReturnType<typeof setup>>, orderId: Id<'orders'>) {
    const { order, totals } = await s.order(orderId);
    await takePayment(s.owner, { orderId, idempotencyKey: 'paid-two-ways', expectedRevision: order.revision!, expectedDue: totals.due, tenders: [{ method: 'cash', amount: 600 }, { method: 'card', amount: totals.due - 600 }] });
  }

  it('names each way it was paid, less what went back that way, for a visit', async () => {
    const s = await setup();
    const visit = await s.visit();
    const orderId = await s.bill({ appointmentId: visit });
    await paidTwoWays(s, orderId);
    const ways = async () => (await s.owner.query(api.services.admin.getAppointmentFinancials, { appointmentId: visit })).orders[0];
    expect(await ways()).toMatchObject({ refundable: 1000, returnItems: false, ways: [{ method: 'card', amount: 900 }, { method: 'cash', amount: 100 }] });
    await s.owner.mutation(api.services.commands.cancelAppointment.cancelAppointment, {
      appointmentId: visit, expectedRevision: await s.revision(visit),
      refunds: [{ amount: 400, currency: 'THB', method: 'card', reason: 'Guest is unwell', idempotencyKey: 'back-card-0001', orderId }],
    });
    expect(await ways()).toMatchObject({ refundable: 600, ways: [{ method: 'cash', amount: 600 }] });
  });

  /** What the bill's own forms suggest to give back, one after the other, until everything went back. */
  it('never suggests more cash than came in, whatever else of the bill went back before', async () => {
    const s = await setup();
    const [one, two] = [await s.visit(), await s.visit()], stay = await s.stay({}, ['2026-11-12', '2026-11-14']);
    const orderId = await s.bill({ appointmentId: one }, { appointmentId: two }, { bookingId: stay });
    const { order, totals, lines } = await s.order(orderId);
    expect(totals.due).toBe(12500);
    await takePayment(s.owner, { orderId, idempotencyKey: 'paid-two-ways', expectedRevision: order.revision!, expectedDue: 12500, tenders: [{ method: 'cash', amount: 6500 }, { method: 'card', amount: 6000 }] });
    const water = lines.find(line => line.name === 'Water')!;
    const back: Record<string, number> = {};
    const add = (ways: { method: string; amount: number }[]) => { for (const { method, amount } of ways) back[method] = (back[method] ?? 0) + amount; };
    expect((await s.order(orderId)).refundWays).toEqual([{ method: 'cash', amount: 6500 }, { method: 'card', amount: 6000 }]);
    await s.owner.mutation(api.pos.commands.refundLine.refundLine, { orderId, lineId: water._id, amount: 500, currency: 'THB', method: 'cash', reason: 'Wrong charge', idempotencyKey: 'back-water-01' });
    add([{ method: 'cash', amount: 500 }]);
    for (const visit of [one, two]) {
      const { ways } = (await s.owner.query(api.services.admin.getAppointmentFinancials, { appointmentId: visit })).orders[0];
      add(ways);
      await s.owner.mutation(api.services.commands.cancelAppointment.cancelAppointment, { appointmentId: visit, expectedRevision: await s.revision(visit), refunds: ways.map(way => ({ ...way, currency: 'THB', reason: 'Guest is unwell', idempotencyKey: `back-${visit}-${way.method}`, orderId })) });
    }
    const paid = (await s.owner.query(api.bookings.admin.bookingFinancials, { bookingId: stay }))!.payments[0];
    add(paid.ways);
    expect(back).toEqual({ cash: 6500, card: 6000 });
    expect(paid.ways.reduce((sum, way) => sum + way.amount, 0)).toBe(10000);
  });

  it('names each way it was paid for a stay, and takes a refund for each', async () => {
    const s = await setup();
    const stay = await s.stay({}, ['2026-11-12', '2026-11-14']);
    const orderId = await s.bill({ bookingId: stay });
    await paidTwoWays(s, orderId);
    const paid = (await s.owner.query(api.bookings.admin.bookingFinancials, { bookingId: stay }))!.payments[0];
    expect(paid).toMatchObject({ refundable: 10000, ways: [{ method: 'card', amount: 9900 }, { method: 'cash', amount: 100 }] });
    await s.owner.mutation(api.bookings.commands.cancelStay.cancelStay, {
      bookingId: stay, expectedRevision: await s.revision(stay), notifyGuest: false,
      refunds: paid.ways.map(({ method, amount }, index) => ({ method, amount, currency: 'THB', reason: 'Changed plans', idempotencyKey: `back-stay-${index}`, paymentId: paid._id })),
    });
    expect(await s.get(stay)).toMatchObject({ status: 'cancelled', paymentStatus: 'refunded', amountRefunded: 10000 });
  });
});

describe('a no-show fee after a deposit', () => {
  const addFee = api.pos.commands.addAppointmentFee.addAppointmentFee;

  it('is at most the price less the deposit kept', async () => {
    const s = await setup();
    const visit = await s.visit(undefined, { status: 'no_show', amountPaid: 500, amountRefunded: 100 });
    await expect(s.owner.mutation(addFee, { appointmentId: visit, kind: 'no_show', amount: 601 })).rejects.toThrow('The deposit of ฿4 counts towards the fee, so it can be at most ฿6.');
    const { orderId } = await s.owner.mutation(addFee, { appointmentId: visit, kind: 'no_show', amount: 600 });
    expect((await s.order(orderId)).totals.due).toBe(600);
    // Giving the deposit back makes room for more; keeping more of it leaves the fee too high to take.
    await s.t.run(ctx => ctx.db.patch(visit, { amountRefunded: 0 }));
    expect((await s.order(orderId)).lines[0].sourceIssue).toMatchObject({ kind: 'settled' });
  });

  it('is nothing more once the deposit covers the price', async () => {
    const s = await setup();
    const visit = await s.visit(undefined, { status: 'no_show', amountPaid: 1000 });
    await expect(s.owner.mutation(addFee, { appointmentId: visit, kind: 'no_show', amount: 1 })).rejects.toThrow('The deposit covers the whole price, so no fee can be added.');
  });
});

describe('a no-show fee for a villa', () => {
  const addFee = api.pos.commands.addStayFee.addStayFee;
  async function missed(more: Partial<Doc<'bookings'>> = {}) {
    const s = await setup();
    const bookingId = await s.stay(more);
    const fee = (amount: number, idempotencyKey = 'stay-fee-0001') => s.owner.mutation(addFee, { bookingId, amount, idempotencyKey });
    const noShowStay = async () => s.owner.mutation(api.bookings.commands.cancelStay.cancelStay, { bookingId, expectedRevision: await s.revision(bookingId), noShow: true, notifyGuest: false });
    return { ...s, bookingId, fee, noShowStay };
  }

  it('names the guest and the stay on its bill, and charges once however often the button is tapped', async () => {
    const s = await missed({ amountPaid: 4000, customerLink: { source: 'staff', at: 1, by: 'owner@example.com' } });
    await expect(s.fee(5000)).rejects.toThrow('no-show');
    await s.noShowStay();
    await expect(s.fee(6001)).rejects.toThrow('at most');
    const { orderId, replayed } = await s.fee(5000);
    expect(replayed).toBe(false);
    // The answer was lost: the same tap again, and a colleague on another screen.
    expect(await s.fee(5000)).toEqual({ orderId, replayed: true });
    expect(await s.fee(5000, 'stay-fee-0002')).toEqual({ orderId, replayed: true });
    await expect(s.fee(4000)).rejects.toThrow('different');
    await expect(s.fee(4000, 'stay-fee-0003')).rejects.toThrow('already');
    expect(await s.t.run(ctx => ctx.db.query('orders').collect())).toHaveLength(1);
    const bill = await s.order(orderId);
    expect(bill.customer?.name).toBe('Example Customer');
    expect(bill.tripStay).toMatchObject({ bookingId: s.bookingId, guestName: 'Guest' });
    expect(bill.lines).toMatchObject([{ name: 'No-show fee · Villa', detail: '2026-11-09 → 2026-11-12 · VISIT · no-show', net: 5000, fee: { kind: 'no_show' } }]);
    expect(bill.totals.due).toBe(5000);
    const { page } = await s.owner.query(api.bookings.admin.bookingHistory, { bookingId: s.bookingId, paginationOpts: { numItems: 1, cursor: null } });
    expect(page[0]).toMatchObject({ kind: 'fee_added', actor: 'owner@example.com', after: { amount: 5000, orderId } });
    // Paid like any bill; the stay is still a no-show with its own money.
    await takePayment(s.owner, { orderId, idempotencyKey: 'pay-the-fee-1', expectedRevision: bill.order.revision!, expectedDue: 5000, expectedCustomerRevision: 0, tenders: [{ method: 'cash', amount: 5000 }] });
    expect(await s.get(s.bookingId)).toMatchObject({ status: 'cancelled', noShow: true, amountPaid: 4000 });
    await expect(s.fee(1000, 'stay-fee-0004')).rejects.toThrow('already');
  });

  it('is owed by the customer the app had linked by phone, though the no-show took that link off', async () => {
    const s = await missed({ guestPhone: '081 000 0001', guestEmail: 'customer@example.com', guestEmailNormalized: 'customer@example.com', customerLink: { source: 'auto', at: 1, by: 'system' } });
    await s.noShowStay();
    expect((await s.get(s.bookingId)).customerId).toBeUndefined();
    const { orderId } = await s.fee(5000);
    expect((await s.get(orderId)).customerId).toBe(s.customerId);
    expect((await s.owner.query(api.pos.customerHistory.customerUnpaid, { customerId: s.customerId, today: TODAY })).owed).toBe(5000);
  });

  it('can be added again after the bill was discarded, also for a guest without a profile', async () => {
    const s = await missed({ customerId: undefined });
    await s.noShowStay();
    const { orderId } = await s.fee(5000);
    expect((await s.order(orderId)).tripStay?.guestName).toBe('Guest');
    await s.owner.mutation(api.pos.commands.discardOrder.discardOrder, { orderId, expectedRevision: (await s.get(orderId)).revision!, idempotencyKey: 'discard-the-fee' });
    const again = await s.fee(3000, 'stay-fee-0002');
    expect(again.orderId).not.toBe(orderId);
    // The first bill can't come back next to it.
    await expect(s.owner.mutation(api.pos.commands.restoreOrder.restoreOrder, { orderId, expectedRevision: (await s.get(orderId)).revision!, idempotencyKey: 'restore-the-fee' })).rejects.toThrow('No-show fee · Villa is now on Order #2');
  });
});
