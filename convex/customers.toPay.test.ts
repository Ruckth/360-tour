// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { insertFixture } from './testing/completeFixture.test-support';
import { NOON, TODAY, visitWorld } from './testing/customerVisit.test-support';
import { seedTestBranch } from './testing/staff.test-support';
import { takePayment } from './testing/takePayment.test-support';

/** "To pay" on the Money tab asks what Checkout asks: every debt once, to the satang. */
const modules = import.meta.glob('./**/*.ts');
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  for (const name of ['CUSTOMER_VISIT_ENABLED', 'TAX_DOCUMENTS_ENABLED']) vi.stubEnv(name, 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const LAST_MONTH = '2026-10-04';

async function setup() {
  const world = await visitWorld(modules);
  const { t, owner, customerId } = world;
  const other = await t.run(ctx => ctx.db.insert('customers', { name: 'Another Example', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
  const toPay = () => owner.query(api.pos.customerMoney.unpaid, { customerId, today: TODAY });
  const open = async (source: { bookingId?: Id<'bookings'>; appointmentId?: Id<'appointments'> }, payer?: Id<'customers'>) =>
    (await owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { ...source, ...(payer ? { customerId: payer } : {}) })).orderId;
  const bill = async (orderId: Id<'orders'>) => (await owner.query(api.pos.orders.getOrder, { orderId }))!;
  /** What Checkout asks for this one stay or visit. */
  const asks = async (source: { bookingId?: Id<'bookings'>; appointmentId?: Id<'appointments'> }) => (await bill(await open(source))).totals.due;
  const stay = (more: Partial<Doc<'bookings'>>, checkIn = LAST_MONTH) => world.stay(checkIn, '2026-12-01', { customerId }).then(async id => { await t.run(ctx => ctx.db.patch(id, more)); return id; });
  const visit = (more: Parameters<typeof world.appointment>[0] & { patch?: Partial<Doc<'appointments'>> } = {}) => world.appointment({ customerId, ...more }).then(async id => {
    if (more.patch) await t.run(ctx => ctx.db.patch(id, more.patch!));
    return id;
  });
  return { ...world, other, toPay, open, bill, asks, stay, visit };
}

describe('each amount is Checkout\'s', () => {
  it.each([
    ['a price raised after payment', { total: 15000, subtotal: 15000, amountPaid: 10000, paymentStatus: 'paid' as const }, 5000],
    ['a deposit paid', { amountPaid: 2500, paymentStatus: 'pending' as const }, 7500],
    ['a deposit fully refunded with the stay still on', { amountPaid: 2500, amountRefunded: 2500, paymentStatus: 'pending' as const }, 10000],
  ])('%s', async (_name, money, owed) => {
    const s = await setup();
    const bookingId = await s.stay(money);
    const list = await s.toPay();
    expect(list.items).toMatchObject([{ bookingId, owed, note: null, counted: true }]);
    expect(list.totals).toEqual([{ currency: 'THB', amount: owed }]);
    expect(await s.asks({ bookingId })).toBe(owed);
  });

  it('owes nothing on a waived provider refund or an older visit marked paid without a payment record', async () => {
    const s = await setup();
    await s.stay({ amountPaid: 10000, amountRefunded: 4000, providerRefundWaived: 4000, paymentStatus: 'paid' });
    await s.visit({ date: LAST_MONTH, status: 'completed', patch: { paymentStatus: 'paid' } });
    expect(await s.toPay()).toMatchObject({ items: [], bills: [], totals: [], mayBeMore: false });
  });

  it('lists a visit whose bill was voided, at what a new bill asks', async () => {
    const s = await setup();
    const appointmentId = await s.visit({ date: LAST_MONTH, status: 'completed' });
    await s.t.run(async ctx => {
      const orderId = await insertFixture(ctx, 'orders', { status: 'void', hasItems: true, itemCount: 1, total: 1000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: 1, updatedAt: 1 });
      await insertFixture(ctx, 'orderLines', { orderId, kind: 'appointment', appointmentId, name: 'Thai Massage', qty: 1, unitPrice: 1000, currency: 'THB', createdAt: 1 });
    });
    expect((await s.toPay()).items).toMatchObject([{ appointmentId, owed: 1000, counted: true }]);
    expect(await s.asks({ appointmentId })).toBe(1000);
  });

  it('takes today\'s visits and earlier ones that happened, however old, and leaves the ones to come', async () => {
    const s = await setup();
    const old = await s.visit({ date: '2025-02-01', status: 'completed' });
    const booked = await s.visit({ status: 'booked' });
    const arrived = await s.visit({ time: '15:00', status: 'arrived' });
    const inService = await s.visit({ time: '16:00', status: 'in_service' });
    await s.visit({ date: LAST_MONTH, status: 'booked' });
    await s.visit({ date: '2026-11-20' });
    await s.visit({ status: 'cancelled' });
    await s.visit({ status: 'no_show' });
    const list = await s.toPay();
    expect(list.items.map(item => item.appointmentId)).toEqual([old, booked, arrived, inService]);
    expect(list.totals).toEqual([{ currency: 'THB', amount: 4000 }]);
    for (const appointmentId of [old, booked, arrived, inService]) expect(await s.asks({ appointmentId })).toBe(1000);
  });

  it('keeps another currency in its own total', async () => {
    const s = await setup();
    await s.visit({ status: 'completed' });
    await s.visit({ time: '15:00', status: 'completed', patch: { currency: 'USD', price: 500 } });
    const list = await s.toPay();
    expect(list.totals).toEqual(expect.arrayContaining([{ currency: 'THB', amount: 1000 }, { currency: 'USD', amount: 500 }]));
    expect(list.items[1].note).toContain('THB only');
  });

  it('says there may be more when a bound cuts the list', async () => {
    const s = await setup();
    for (let index = 0; index < 61; index++) await s.visit({ date: LAST_MONTH, status: 'completed' });
    const list = await s.toPay();
    expect(list.items).toHaveLength(60);
    expect(list.mayBeMore).toBe(true);
  });
});

describe('a stay or visit on a bill', () => {
  it('is that bill, once: nobody\'s bill first, then this customer\'s when it is opened from their tab', async () => {
    const s = await setup();
    const appointmentId = await s.visit({ status: 'arrived' });
    const bookingId = await s.stay({ amountPaid: 2500 });
    // As the calendar opens it: nobody is put on the bill.
    const orderId = await s.open({ appointmentId });
    await s.t.run(ctx => ctx.db.patch(orderId, { customerId: undefined }));
    let list = await s.toPay();
    expect(list.otherBills).toMatchObject([{ _id: orderId, due: (await s.bill(orderId)).totals.due }]);
    expect(list.items.map(item => item.bookingId)).toEqual([bookingId]);
    expect(list.totals).toEqual([{ currency: 'THB', amount: 8500 }]);
    expect(await s.open({ appointmentId }, s.customerId)).toBe(orderId);
    list = await s.toPay();
    expect(list.bills).toMatchObject([{ _id: orderId, due: (await s.bill(orderId)).totals.due }]);
    expect(list.otherBills).toEqual([]);
    expect(list.totals).toEqual([{ currency: 'THB', amount: 8500 }]);
  });

  it('leaves a receipt on their list once it is paid, and nothing to pay', async () => {
    const s = await setup();
    const appointmentId = await s.visit({ status: 'completed' });
    const orderId = await s.open({ appointmentId }, s.customerId);
    const { order, totals } = await s.bill(orderId);
    await takePayment(s.owner, { orderId, idempotencyKey: 'paid-from-tab', expectedRevision: order.revision!, expectedDue: totals.due, expectedCustomerRevision: (await s.t.run(ctx => ctx.db.get(s.customerId)))!.revision ?? 0, tenders: [{ method: 'cash', amount: totals.due }] });
    expect(await s.toPay()).toMatchObject({ items: [], bills: [], totals: [], mayBeMore: false });
    const { rows } = await s.owner.query(api.pos.customerMoney.transactions, { customerId: s.customerId, cursor: null, kind: null, today: TODAY });
    expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'receipt', orderId, amount: 1000, paid: 1000 })]));
  });

  it('keeps the payer a bill already has, and names them only to someone who can open them', async () => {
    const s = await setup();
    const appointmentId = await s.visit({ status: 'arrived' });
    const orderId = await s.open({ appointmentId });
    await s.t.run(ctx => ctx.db.patch(orderId, { customerId: s.other }));
    expect(await s.open({ appointmentId }, s.customerId)).toBe(orderId);
    expect((await s.t.run(ctx => ctx.db.get(orderId)))!.customerId).toBe(s.other);
    expect(await s.toPay()).toMatchObject({ items: [{ appointmentId, elsewhere: true, counted: false, note: 'On Another Example\'s bill.' }], totals: [] });
    // The visit today opens this customer, not the other one.
    const desk = await s.person('desk', ['money']);
    const list = await desk.query(api.pos.customerMoney.unpaid, { customerId: s.customerId, today: TODAY });
    expect(list.items).toMatchObject([{ note: 'On another customer\'s bill.' }]);
    expect(JSON.stringify(list)).not.toContain('Another Example');
  });

  it('opened from the calendar is left as it was', async () => {
    const s = await setup();
    const appointmentId = await s.visit({ status: 'arrived' });
    const first = await s.open({ appointmentId });
    const before = await s.t.run(ctx => ctx.db.get(first));
    expect(await s.open({ appointmentId })).toBe(first);
    expect(await s.t.run(ctx => ctx.db.get(first))).toEqual(before);
  });

  it('is not given to a customer the viewer cannot open', async () => {
    const s = await setup();
    const appointmentId = await s.visit({ status: 'arrived' });
    const desk = await s.person('desk', ['money']);
    await expect(desk.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { appointmentId, customerId: s.other })).rejects.toThrow('isn\'t open to you');
    expect(await s.t.run(ctx => ctx.db.query('orders').take(5))).toEqual([]);
  });
});

it('takes nothing from a Money tab that was left open when the visit page was switched off', async () => {
  const s = await setup();
  const appointmentId = await s.visit({ status: 'completed' });
  const orderId = await s.open({ appointmentId });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
  const call = api.pos.commands.openOrderForLink.openOrderForLink;
  await expect(s.owner.mutation(call, { appointmentId, customerId: s.customerId })).rejects.toThrow('switched off');
  await expect(s.owner.mutation(call, { orderId, customerId: s.customerId })).rejects.toThrow('switched off');
  expect((await s.t.run(ctx => ctx.db.get(orderId)))!.customerId).toBeUndefined();
  // Refused before a bill is opened for one that has none.
  const next = await s.visit({ time: '15:00', status: 'completed' });
  await expect(s.owner.mutation(call, { appointmentId: next, customerId: s.customerId })).rejects.toThrow('switched off');
  expect(await s.t.run(ctx => ctx.db.query('orderLines').withIndex('by_appointmentId', q => q.eq('appointmentId', next)).take(1))).toEqual([]);
  // Checkout's own calls stay as they are.
  expect(await s.open({ appointmentId })).toBe(orderId);
});

it('shows a desk of one branch none of another branch\'s sales, papers or refunds', async () => {
  const s = await setup();
  const appointmentId = await s.visit({ status: 'arrived' });
  const far = await s.t.run(ctx => seedTestBranch(ctx, 'second'));
  await s.t.run(async ctx => {
    const branch = (await ctx.db.get(far))!;
    await ctx.db.patch(far, { issuer: { ...branch.issuer, legalName: 'Example Company', address: '2 Invented Road', taxId: '0105561000003', branchCode: '00001' } });
  });
  const order = (status: 'draft' | 'paid') => s.t.run(async ctx => {
    const orderId = await insertFixture(ctx, 'orders', {
      customerId: s.customerId, status, stockBranchId: far, hasItems: true, itemCount: 1, total: 50000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: NOON, updatedAt: NOON,
      ...(status === 'paid' ? { paidAt: NOON, receiptNumber: 9 } : {}),
    });
    await insertFixture(ctx, 'orderLines', { orderId, kind: 'extra', name: 'Dinner', qty: 1, unitPrice: 50000, currency: 'THB', createdAt: 1 });
    return orderId;
  });
  const bill = await order('draft'), receipt = await order('paid');
  await s.owner.mutation(api.pos.taxDocuments.issue, {
    customerId: s.customerId, paper: { kind: 'invoice', source: { orderId: bill }, expectedRevision: 1, dueDate: '2026-11-17' },
    buyer: { person: { name: 'Example Customer', address: '1 Invented Road' } }, language: 'en', operationKey: 'far-invoice',
  });
  const [paper] = (await s.owner.query(api.pos.taxDocuments.list, { customerId: s.customerId, limit: 30 })).papers;
  // A visit of theirs on a bill the far branch opened.
  const carried = await s.open({ appointmentId });
  await s.t.run(ctx => ctx.db.patch(carried, { stockBranchId: far, customerId: undefined }));
  const desk = await s.person('near', ['money', 'refund', 'openAll']);
  const about = { customerId: s.customerId };
  const list = await desk.query(api.pos.customerMoney.unpaid, { ...about, today: TODAY });
  expect(list).toMatchObject({ bills: [], otherBills: [], totals: [], items: [{ elsewhere: true, note: 'On a bill of another branch.' }] });
  expect((await desk.query(api.pos.customerMoney.transactions, { ...about, cursor: null, kind: null, today: TODAY })).rows.map(row => row.kind)).not.toContain('receipt');
  await expect(desk.query(api.pos.customerMoney.payments, { ...about, kind: 'receipt', id: receipt })).rejects.toThrow();
  expect((await desk.query(api.pos.taxDocuments.list, { ...about, limit: 30 })).papers).toEqual([]);
  await expect(desk.query(api.pos.taxDocuments.get, { paper: paper.ref })).rejects.toThrow('isn\'t open to you');
  expect(await desk.query(api.pos.customerMoney.refundTargets, { ...about, source: { orderId: receipt } })).toEqual({ appointments: [], bookings: [], goods: false });
  // The owner reads all of it.
  expect((await s.toPay()).bills).toMatchObject([{ _id: bill }]);
});
