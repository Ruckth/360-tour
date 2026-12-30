// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { insertOrder } from './pos/private/orderLinks';
import { bookingLine } from './pos/private/orderModel';
import { NOON, TODAY, visitWorld } from './testing/customerVisit.test-support';
import { insertFixture } from './testing/completeFixture.test-support';
import { takePayment, testTill } from './testing/takePayment.test-support';

/** Each extra on a bill is owed once and listed once, on the right guest's stay, whatever stays the bill is linked to, names or charges. */
const modules = import.meta.glob('./**/*.ts'), commands = api.pos.commands;
const VILLA = 10000, BREAKFAST = 25050, FLOWERS = 9999, EXTRAS = FLOWERS + 2 * BREAKFAST;
beforeEach(() => { vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true'); vi.useFakeTimers({ toFake: ['Date'], now: NOON }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

/** The guest's and their friend's stay, in two villas, each with the empty bill the app makes with a booking. */
async function world() {
  const s = await visitWorld(modules);
  const breakfast = await s.t.run(ctx => ctx.db.insert('stayAddOns', { name: 'Breakfast', description: '', price: BREAKFAST, currency: 'THB', chargeUnit: 'per_guest_per_morning', vatProfile: 'standard', noticeHours: 24, limit: { kind: 'none' }, propertyScope: 'all', propertyIds: [], requiresConfirmation: false, questionPreferences: {}, status: 'active', revision: 1, createdAt: 1, updatedAt: 1 }));
  const person = (name: string) => s.t.run(ctx => ctx.db.insert('customers', { name, createdBy: 't', createdAt: 1, updatedAt: 1 }));
  const guest = s.customerId, friend = await person('Example Friend'), company = await person('Example Company');
  const a = await s.stay('2026-11-08', TODAY, { customerId: guest }), b = await s.stay('2026-11-08', TODAY, { customerId: friend });
  const own = await s.t.run(async ctx => {
    const { _id, _creationTime, ...villa } = (await ctx.db.get(s.propertyId))!; void _id; void _creationTime;
    await ctx.db.patch(b, { propertyId: await ctx.db.insert('properties', { ...villa, slug: 'other', name: 'Other villa' }) });
    for (const id of [a, b]) await ctx.db.patch(id, { stayStatus: 'checked_in' });
    return { a: (await insertOrder(ctx, 'system', { bookingId: a }))._id, b: (await insertOrder(ctx, 'system', { bookingId: b }))._id };
  });
  const stay = async (id: Id<'bookings'>) => (await s.owner.query(api.bookings.admin.getForAdmin, { bookingId: id }))!;
  const both = () => Promise.all([stay(a), stay(b)]);
  const order = async (orderId: Id<'orders'>) => (await s.owner.query(api.pos.orders.getOrder, { orderId }))!;
  /** What the Money tab says this customer still has to pay. */
  const toPay = async (customerId: Id<'customers'>) => (await s.owner.query(api.pos.customerMoney.unpaid, { customerId, today: TODAY })).totals.reduce((sum, total) => sum + total.amount, 0);
  const add = (item: { flowers: true } | { trip?: Id<'bookings'> }, orderId?: Id<'orders'>) => s.owner.mutation(commands.addItem.addItem, {
    ...(orderId ? { orderId } : {}),
    item: 'flowers' in item ? { kind: 'extra', name: 'Flowers', price: FLOWERS } : { kind: 'stay_addon', stayAddOnId: breakfast, qty: 2, ...(item.trip ? { tripBookingId: item.trip } : {}) },
  }).then(added => added.orderId);
  const attach = (orderId: Id<'orders'>, bookingId: Id<'bookings'>) => s.owner.mutation(commands.attach.attach, { orderId, bookingId });
  const pays = (orderId: Id<'orders'>, customerId: Id<'customers'>) => s.owner.mutation(commands.linkCustomer.linkCustomer, { orderId, customerId });
  const settled = (...ids: Id<'bookings'>[]) => s.t.run(async ctx => { for (const id of ids) await ctx.db.patch(id, { amountPaid: VILLA, paymentStatus: 'paid' }); });
  const due = async (orderId: Id<'orders'>) => { const { totals, order: { revision } } = await order(orderId); return { orderId, expectedDue: totals.due, expectedRevision: revision! }; };
  const payer = (orderId: Id<'orders'>) => s.t.run(async ctx => { const id = (await ctx.db.get(orderId))!.customerId; return id ? [{ customerId: id, revision: (await ctx.db.get(id))!.revision ?? 0 }] : []; });
  const steps = {
    unpaid: async () => {},
    /** Half of it taken by card, the rest still to take. */
    'part paid': async (orderId: Id<'orders'>) => {
      const { at, load } = await testTill(s.owner), bill = await due(orderId), half = Math.floor(bill.expectedDue / 2);
      const started = await s.owner.mutation(commands.startPaymentAttempt.startPaymentAttempt, { ...at, load, ...bill, clientKey: 'extras-once-attempt', businessDate: TODAY, vouchers: [], customers: await payer(orderId), legs: [half, bill.expectedDue - half].map((amount, index) => ({ key: `part-${index + 1}`, method: 'card' as const, amount })) });
      if (started.status !== 'ready') throw new Error(started.status);
      const attempt = { ...at, attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, legKey: 'part-1' };
      await s.owner.mutation(commands.armPaymentLeg.armPaymentLeg, { ...attempt, load });
      expect((await s.owner.mutation(commands.recordPaymentLeg.recordPaymentLeg, { ...attempt, outcome: 'taken' })).status).not.toBe('refused');
    },
    paid: async (orderId: Id<'orders'>) => { const bill = await due(orderId); await takePayment(s.owner, { ...bill, idempotencyKey: 'extras-once-payment', expectedCustomerRevision: (await payer(orderId))[0]?.revision, tenders: [{ method: 'cash', amount: bill.expectedDue }] }); },
    /** Paid, then the money for breakfast and flowers given back. */
    refunded: async (orderId: Id<'orders'>) => {
      await steps.paid(orderId);
      for (const [index, line] of (await order(orderId)).lines.filter(row => row.kind === 'stay_addon' || row.kind === 'extra').entries()) {
        await s.owner.mutation(commands.refundLine.refundLine, { orderId, lineId: line._id, amount: line.unitPrice * line.qty, currency: 'THB', method: 'cash', reason: 'Not wanted', idempotencyKey: `extras-once-refund-${index}` });
      }
    },
    voided: async (orderId: Id<'orders'>) => { await steps.paid(orderId); await s.owner.mutation(commands.voidOrder.voidOrder, { orderId, reason: 'Entered twice' }); },
    /** The money never came in, so the villas are to pay again. */
    'recorded in error': async (orderId: Id<'orders'>) => {
      await steps.paid(orderId);
      await s.owner.mutation(commands.voidUnreceivedOrder.voidUnreceivedOrder, { orderId, expectedCorrectionRevision: 0, idempotencyKey: 'extras-once-unreceived', reason: 'Nothing received' });
    },
  };
  return { ...s, breakfast, guest, friend, company, a, b, own, both, order, toPay, add, attach, pays, settled, steps };
}
type World = Awaited<ReturnType<typeof world>>;

/** `owes`: the stay whose Balance due has the extras; `lists`: the one naming them once paid; `payer`: whose Money tab has them. */
type Shape = { owes: 0 | 1 | null; lists: 0 | 1; payer: 'guest' | 'friend'; villas: number; bill: (s: World) => Promise<Id<'orders'>> };
const SHAPES: Record<string, Shape> = {
  'one stay, its villa on the bill': { owes: 0, lists: 0, payer: 'guest', villas: 1, bill: async s => {
    await s.settled(s.b);
    const id = await s.add({ flowers: true });
    await s.attach(id, s.a);
    return await s.add({}, id);
  } },
  'one stay, its villa not on the bill': { owes: 0, lists: 0, payer: 'guest', villas: 0, bill: async s => {
    await s.settled(s.a, s.b);
    return await s.add({ flowers: true }, await s.add({ trip: s.a }));
  } },
  'two stays, both villas on the bill': { owes: 0, lists: 0, payer: 'guest', villas: 2, bill: async s => {
    const id = await s.add({ flowers: true });
    await s.attach(id, s.a);
    await s.attach(id, s.b);
    return await s.add({}, id);
  } },
  'two stays, no villa on the bill': { owes: 0, lists: 0, payer: 'guest', villas: 0, bill: async s => {
    await s.settled(s.a, s.b);
    return await s.add({ trip: s.b }, await s.add({ flowers: true }, s.own.a));
  } },
  'a bill with the friend\'s villa naming the guest\'s stay': { owes: 1, lists: 1, payer: 'friend', villas: 1, bill: async s => {
    await s.settled(s.a);
    const id = await s.add({ flowers: true });
    await s.pays(id, s.friend);
    await s.attach(id, s.b);
    return await s.add({ trip: s.a }, id);
  } },
  'a bill of the friend naming the guest\'s stay, no villa on it': { owes: null, lists: 0, payer: 'friend', villas: 0, bill: async s => {
    await s.settled(s.a, s.b);
    const id = await s.add({ flowers: true });
    await s.pays(id, s.friend);
    return await s.add({ trip: s.a }, id);
  } },
};

describe.each(Object.entries(SHAPES))('%s', (_, shape) => {
  it.each(['unpaid', 'part paid', 'paid', 'refunded', 'voided', 'recorded in error'] as const)('%s', async state => {
    const s = await world(), orderId = await shape.bill(s);
    await s.steps[state](orderId);
    const stays = await s.both(), open = state === 'unpaid' || state === 'part paid';
    expect(stays.map(stay => stay.extrasDue)).toEqual([0, 1].map(index => open && shape.owes === index ? EXTRAS : 0));
    // Named once, on that stay, until given back or voided.
    const named = [0, 1].map(index => open ? shape.owes === index : state === 'paid' && shape.lists === index);
    expect(stays.map(stay => stay.extras.filter(row => row.name === 'Breakfast').map(row => [row.qty, row.paid]))).toEqual(named.map(on => on ? [[2, state === 'paid']] : []));
    // An open bill is all in Balance due, except what only its payer owes; a paid or voided one is owed by nobody, one recorded in error leaves the villas.
    const villas = stays.reduce((sum, stay) => sum + stay.villaDue, 0);
    expect(villas).toBe(open || state === 'recorded in error' ? shape.villas * VILLA : 0);
    if (open) expect(villas + EXTRAS).toBe((await s.order(orderId)).totals.due);
    // The two guests' Money tabs together ask the same, and the extras are on the right one. A part of a shared bill isn't known while it is being paid.
    if (state === 'part paid') return;
    const [guest, friend] = [await s.toPay(s.guest), await s.toPay(s.friend)];
    expect(guest + friend).toBe(villas + (open ? EXTRAS : 0));
    if (open) expect(shape.payer === 'guest' ? guest : friend).toBeGreaterThanOrEqual(EXTRAS);
  });
});

it('a friend who treats the guest to a massage on their own bill still owes their own extras', async () => {
  const s = await world(), visit = await s.appointment({ customerId: s.guest });
  await s.t.run(async ctx => {
    await ctx.db.patch(visit, { bookingId: s.a });
    // The guest's own bill was paid at check-in, so the massage links the friend's bill to their stay.
    await ctx.db.patch(s.own.a, { status: 'paid' });
  });
  const orderId = await s.add({ flowers: true });
  await s.pays(orderId, s.friend);
  await s.owner.mutation(commands.attach.attach, { orderId, appointmentId: visit });
  await s.attach(orderId, s.b);
  // Neither stay's guests and nights are filled in for a breakfast on it: the bill is about both.
  expect((await s.order(orderId)).ownStay).toBeNull();
  await s.add({}, orderId);
  expect((await s.both()).map(stay => stay.extrasDue)).toEqual([0, EXTRAS]);
});

it('puts the extras of any mix of links, villas and payer on one stay, the payer\'s own where it can', async () => {
  const s = await world(), seen = { one: 0, none: 0 };
  const LINKS = ['none', 'opened for A', 'linked by a visit of A', 'names A'] as const;
  for (const link of LINKS) for (const villas of [[], [s.a], [s.b], [s.a, s.b], [s.b, s.a]]) for (const payer of [undefined, s.guest, s.friend, s.company]) for (const gone of [false, true]) {
    const orderId = await s.t.run(async ctx => {
      await ctx.db.patch(s.a, { status: gone ? 'cancelled' : 'confirmed' });
      const links: Partial<Doc<'orders'>> = link === 'names A' ? { tripBookingId: s.a } : link === 'none' ? {} : { bookingId: s.a, ...(link === 'linked by a visit of A' ? { implicitSourceLink: true } : {}) };
      const id = await insertFixture(ctx, 'orders', { orderNumber: 900, status: 'draft', hasItems: true, itemCount: 1, total: EXTRAS, currency: 'THB', revision: 1, createdBy: 't', createdAt: 1, updatedAt: 1, ...links, ...(payer ? { customerId: payer } : {}) });
      for (const bookingId of villas) await ctx.db.insert('orderLines', { orderId: id, ...await bookingLine(ctx, (await ctx.db.get(bookingId))!), createdAt: 1 });
      await insertFixture(ctx, 'orderLines', { orderId: id, kind: 'extra', name: 'Flowers', qty: 1, unitPrice: EXTRAS, currency: 'THB', createdAt: 1 });
      return id;
    });
    const label = `${link}, villas ${villas.map(id => id === s.a ? 'A' : 'B').join('+') || 'none'}, paid by ${payer === s.guest ? 'A' : payer === s.friend ? 'B' : payer ? 'a company' : 'nobody yet'}${gone ? ', A cancelled' : ''}`;
    const [a, b] = await s.both(), owed = [a.extrasDue, b.extrasDue];
    const onA = !gone && (link !== 'none' || villas.includes(s.a)), onB = villas.includes(s.b);
    const opened = onA && link === 'opened for A', someVilla = villas.some(id => id === s.b || !gone);
    // Nobody's stay only when no living stay is on it, or a stranger to them pays and no villa of theirs is.
    const nobody = !onA && !onB || !opened && !someVilla && payer !== undefined && payer !== s.guest;
    expect([...owed].sort((x, y) => x - y), label).toEqual(nobody ? [0, 0] : [0, EXTRAS]);
    if (!nobody && !opened && payer === s.friend && onB) expect(owed, label).toEqual([0, EXTRAS]);
    if (!nobody && (opened || payer === s.guest && onA)) expect(owed, label).toEqual([EXTRAS, 0]);
    // While nobody pays it, the Money tab asks the same guest for them; a cancelled stay's row has to come off first.
    if (payer === undefined && !nobody && !(gone && villas.includes(s.a))) {
      const villa = (id: Id<'bookings'>) => id === s.a && gone ? 0 : VILLA;
      expect([await s.toPay(s.guest), await s.toPay(s.friend)], label).toEqual([villa(s.a) + owed[0], villa(s.b) + owed[1]]);
    }
    seen[nobody ? 'none' : 'one']++;
    await s.t.run(async ctx => { for (const line of await ctx.db.query('orderLines').collect()) await ctx.db.delete(line._id); await ctx.db.delete(orderId); });
  }
  expect(seen.one).toBeGreaterThan(seen.none);
}, 60_000);
