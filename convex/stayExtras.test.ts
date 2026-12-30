// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { NOON, TODAY, visitWorld } from './testing/customerVisit.test-support';
import { takePayment } from './testing/takePayment.test-support';

/** Breakfast and pick-up sold for a stay: owed until paid, asked about at check-out, and named on the stay and on Today. */
const modules = import.meta.glob('./**/*.ts');
const BREAKFAST = 25050, PICK_UP = 80000;
const commands = api.pos.commands;
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOON }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function setup(more: Partial<Doc<'bookings'>> = {}) {
  const world = await visitWorld(modules);
  const { t, owner, customerId } = world;
  // A ฿100 villa, leaving today.
  const bookingId = await world.stay('2026-11-08', TODAY, { customerId });
  await t.run(ctx => ctx.db.patch(bookingId, { amountPaid: 10000, paymentStatus: 'paid', stayStatus: 'checked_in', ...more }));
  const addOn = (name: string, price: number, chargeUnit: Doc<'stayAddOns'>['chargeUnit']) => t.run(ctx => ctx.db.insert('stayAddOns', {
    name, description: '', price, currency: 'THB', chargeUnit, vatProfile: 'standard', noticeHours: 24, limit: { kind: 'none' }, propertyScope: 'all', propertyIds: [],
    requiresConfirmation: false, questionPreferences: {}, status: 'active', revision: 1, createdAt: 1, updatedAt: 1,
  }));
  const breakfast = await addOn('Breakfast', BREAKFAST, 'per_guest_per_morning'), pickUp = await addOn('Pick up', PICK_UP, 'per_item');
  /** On a bill of its own that names the stay, as "Link to a stay" at the till makes it. */
  const linked = async (stayAddOnId = breakfast, qty = 2, note?: string) =>
    (await owner.mutation(commands.addItem.addItem, { item: { kind: 'stay_addon', stayAddOnId, qty, tripBookingId: bookingId, ...(note ? { note } : {}) } })).orderId;
  const view = async (id = bookingId) => (await owner.query(api.bookings.admin.getForAdmin, { bookingId: id }))!;
  const stay = view;
  const today = async () => (await owner.query(api.bookings.admin.listForAdmin, { from: TODAY, to: '2026-11-11', bookingsOnly: true, includeRecordedStays: true })).bookings.find(row => row._id === bookingId)!;
  const order = async (orderId: Id<'orders'>) => (await owner.query(api.pos.orders.getOrder, { orderId }))!;
  const open = async () => (await owner.mutation(commands.openStayCheckout.openStayCheckout, { bookingId })).orderId;
  let sale = 0;
  const pay = async (orderId: Id<'orders'>) => {
    const view = await order(orderId);
    return takePayment(owner, { orderId, idempotencyKey: `extras-attempt-${++sale}`, expectedDue: view.totals.due, expectedRevision: view.order.revision, tenders: [{ method: 'cash', amount: view.totals.due }] });
  };
  const leave = (reason?: string) => owner.mutation(api.bookings.commands.updateBooking.recordStayStatus, { bookingId, expectedRevision: 0, status: 'checked_out', ...(reason ? { reason } : {}) });
  return { ...world, newStay: world.stay, view, bookingId, breakfast, pickUp, linked, stay, today, order, open, pay, leave };
}

describe('extras count in Balance due', () => {
  it('names the bill\'s own stay to the till, so breakfast starts at guests × mornings without linking', async () => {
    const s = await setup({ guests: 3, nights: 2 });
    const orderId = await s.open();
    expect((await s.order(orderId)).ownStay).toMatchObject({ bookingId: s.bookingId, guests: 3, nights: 2, checkIn: '2026-11-08' });
    // A bill that only names the stay has it as `tripStay`; a paid bill sells nothing more.
    const linked = await s.linked();
    expect(await s.order(linked)).toMatchObject({ ownStay: null, tripStay: { bookingId: s.bookingId } });
    await s.owner.mutation(commands.addItem.addItem, { orderId, item: { kind: 'stay_addon', stayAddOnId: s.breakfast, qty: 6 } });
    await s.pay(orderId);
    expect((await s.order(orderId)).ownStay).toBeNull();
  });

  it('on a separate bill for the stay: owed, asked about at check-out, and never part of Take payment', async () => {
    const s = await setup();
    const orderId = await s.linked();
    const owed = { villaDue: 0, spaDue: 0, extrasDue: 2 * BREAKFAST, extrasApart: 2 * BREAKFAST };
    expect(await s.stay()).toMatchObject(owed);
    expect(await s.today()).toMatchObject(owed);
    await expect(s.leave()).rejects.toThrow(/still owes money/);
    await s.pay(orderId);
    expect(await s.stay()).toMatchObject({ extrasDue: 0, extrasApart: 0 });
    await s.leave();
  });

  it('on the stay\'s own bill: the bill Take payment opens asks exactly that, with its discount', async () => {
    const s = await setup({ amountPaid: 6000, paymentStatus: 'pending' });
    const orderId = await s.open();
    await s.owner.mutation(commands.addItem.addItem, { orderId, item: { kind: 'stay_addon', stayAddOnId: s.breakfast, qty: 3 } });
    const { lineId } = await s.owner.mutation(commands.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Flowers', price: 9999 } });
    await s.owner.mutation(commands.updateLine.updateLine, { lineId, discount: { type: 'percent', value: 1000 } });
    const { extrasDue, extrasApart, villaDue } = await s.stay();
    expect([villaDue, extrasApart]).toEqual([4000, 0]);
    expect(await s.open()).toBe(orderId);
    expect(villaDue + extrasDue).toBe((await s.order(orderId)).totals.due);
    expect(await s.today()).toMatchObject({ villaDue, extrasDue });
    await s.pay(orderId);
    expect(await s.stay()).toMatchObject({ villaDue: 0, extrasDue: 0 });
  });

  it('are the friend\'s who pays that bill, and nobody\'s once the stay is cancelled', async () => {
    const s = await setup();
    const orderId = await s.linked();
    const friend = await s.t.run(ctx => ctx.db.insert('customers', { name: 'Example Friend', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
    await s.owner.mutation(commands.linkCustomer.linkCustomer, { orderId, customerId: friend });
    expect(await s.stay()).toMatchObject({ extrasDue: 0 });
    await s.leave();
    await s.owner.mutation(commands.linkCustomer.linkCustomer, { orderId, customerId: s.customerId });
    expect(await s.stay()).toMatchObject({ extrasDue: 2 * BREAKFAST });
    await s.t.run(ctx => ctx.db.patch(s.bookingId, { status: 'cancelled' }));
    expect(await s.stay()).toMatchObject({ extrasDue: 0 });
  });

  describe('two stays on one bill', () => {
    async function two(ownBill: boolean) {
      const s = await setup({ amountPaid: 0, paymentStatus: 'pending' });
      const friend = await s.t.run(ctx => ctx.db.insert('customers', { name: 'Example Friend', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
      const friends = await s.newStay('2026-11-08', TODAY, { customerId: friend });
      // In a villa of their own.
      await s.t.run(async ctx => { const { _id, _creationTime, ...villa } = (await ctx.db.get(s.propertyId))!; void _id; void _creationTime; await ctx.db.patch(friends, { propertyId: await ctx.db.insert('properties', { ...villa, slug: 'other-villa', name: 'Other villa' }) }); });
      const orderId = ownBill ? await s.open() : (await s.owner.mutation(commands.addItem.addItem, { item: { kind: 'extra', name: 'Flowers', price: 9999 } })).orderId;
      if (!ownBill) await s.owner.mutation(commands.attach.attach, { orderId, bookingId: s.bookingId });
      await s.owner.mutation(commands.addItem.addItem, { orderId, item: { kind: 'stay_addon', stayAddOnId: s.breakfast, qty: 2 } });
      const alone = await s.view(), asked = (await s.order(orderId)).totals.due;
      await s.owner.mutation(commands.attach.attach, { orderId, bookingId: friends });
      const extras = 2 * BREAKFAST + (ownBill ? 0 : 9999);
      return { ...s, friends, orderId, alone, asked, extras };
    }
    const sum = (stay: { villaDue: number; spaDue: number; extrasDue: number }) => stay.villaDue + stay.spaDue + stay.extrasDue;

    it.each([['the first guest\'s own bill', true], ['a bill of the shop', false]])('counts each extra once, on %s', async (_, ownBill) => {
      const s = await two(ownBill);
      // One stay on it: all of them are that stay's, and its list says which.
      expect(sum(s.alone)).toBe(s.asked);
      expect(s.alone.extras.reduce((total, row) => total + (row.amount ?? 0), 0)).toBe(s.extras);
      const mine = await s.view(), theirs = await s.view(s.friends), due = (await s.order(s.orderId)).totals.due;
      expect([mine.extrasDue, theirs.extrasDue, theirs.extras]).toEqual([s.extras, 0, []]);
      expect(sum(mine) + sum(theirs)).toBe(due);
      const today = (await s.owner.query(api.bookings.admin.listForAdmin, { from: TODAY, to: '2026-11-11', bookingsOnly: true, includeRecordedStays: true })).bookings;
      expect(today.map(row => [row._id, row.extrasDue]).sort()).toEqual([[s.bookingId, s.extras], [s.friends, 0]].sort());
      await s.pay(s.orderId);
      expect([sum(await s.view()), sum(await s.view(s.friends)), (await s.view(s.friends)).extras]).toEqual([0, 0, []]);
      expect((await s.view()).extras).toHaveLength(1);
    });

    it('lets the friend check out once their villa is paid, whatever the other guest had', async () => {
      const s = await two(true);
      await s.t.run(async ctx => { for (const line of await ctx.db.query('orderLines').collect()) if (line.bookingId === s.friends) await ctx.db.delete(line._id); await ctx.db.patch(s.friends, { amountPaid: 10000, paymentStatus: 'paid', stayStatus: 'checked_in' }); });
      await s.owner.mutation(api.bookings.commands.updateBooking.recordStayStatus, { bookingId: s.friends, expectedRevision: 0, status: 'checked_out' });
      await expect(s.leave()).rejects.toThrow(/still owes money/);
    });
  });
});

describe('extras are named on the stay and on Today', () => {
  it('with quantity, note, pick-up time and flight, and whether they are paid', async () => {
    const s = await setup({ checkIn: TODAY, checkOut: '2026-11-13', stayStatus: undefined });
    const breakfast = await s.linked(s.breakfast, 12, 'No nuts');
    const { orderId: ride } = await s.owner.mutation(commands.addItem.addItem, { item: { kind: 'stay_addon', stayAddOnId: s.pickUp, qty: 1, tripBookingId: s.bookingId, date: TODAY, time: '14:30', flight: ' TG 208 ' } });
    await s.pay(breakfast);
    const rows = [
      { orderId: ride, name: 'Pick up', qty: 1, date: TODAY, time: '14:30', flight: 'TG 208', amount: PICK_UP, paid: false },
      { orderId: breakfast, name: 'Breakfast', qty: 12, detail: 'per guest per morning', note: 'No nuts', amount: 12 * BREAKFAST, paid: true },
    ];
    expect((await s.stay()).extras).toMatchObject(rows);
    expect((await s.today()).extras).toMatchObject(rows);
    // Every unpaid one is in the balance, so the list explains it.
    expect((await s.stay()).extras.reduce((sum, row) => row.paid ? sum : sum + (row.amount ?? 0), 0)).toBe((await s.stay()).extrasDue);
    // Never on the guest's paper.
    const papers = await s.t.run(ctx => ctx.db.query('receiptSnapshots').collect());
    expect(JSON.stringify(papers)).not.toContain('No nuts');
  });

  it('leave the list when they were given back, and refuse a time that is none', async () => {
    const s = await setup();
    const orderId = await s.linked(s.breakfast, 2);
    await s.pay(orderId);
    const [line] = (await s.order(orderId)).lines;
    await s.owner.mutation(commands.refundLine.refundLine, { orderId, lineId: line._id, amount: 2 * BREAKFAST, currency: 'THB', method: 'cash', reason: 'Kitchen closed', idempotencyKey: 'extras-refund-attempt-1' });
    expect((await s.stay()).extras).toEqual([]);
    await expect(s.owner.mutation(commands.addItem.addItem, { item: { kind: 'stay_addon', stayAddOnId: s.pickUp, tripBookingId: s.bookingId, time: '25:00' } })).rejects.toThrow(/HH:MM/);
  });
});
