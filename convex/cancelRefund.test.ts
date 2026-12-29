// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { NOON, TODAY, visitWorld } from './testing/customerVisit.test-support';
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
