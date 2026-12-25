// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { insertFixture } from './testing/completeFixture.test-support';
import { NOON, TODAY, visitWorld } from './testing/customerVisit.test-support';

/** The Money tab's own endpoints (`pos/customerMoney`): who is sent what, and that a second tap changes nothing. */
const modules = import.meta.glob('./**/*.ts');
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  for (const name of ['CUSTOMER_VISIT_ENABLED', 'TAX_DOCUMENTS_ENABLED', 'GUEST_RECEIPT_LINKS_ENABLED']) vi.stubEnv(name, 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function setup() {
  const world = await visitWorld(modules);
  const seeded = await world.t.run(async ctx => {
    const paidAt = NOON - 86_400_000;
    const orderId = await insertFixture(ctx, 'orders', { customerId: world.customerId, status: 'paid', hasItems: true, itemCount: 1, total: 100000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: paidAt, updatedAt: paidAt, paidAt, receiptNumber: 7 });
    await insertFixture(ctx, 'orderLines', { orderId, kind: 'extra', name: 'Water', qty: 1, unitPrice: 100000, currency: 'THB', createdAt: 1 });
    await ctx.db.insert('orderPayments', { orderId, method: 'cash', amount: 100000, idempotencyKey: 'paid', createdBy: 'owner@example.com', createdAt: paidAt });
    const other = await ctx.db.insert('customers', { name: 'Another Example', createdBy: 'test', createdAt: 1, updatedAt: 1 });
    return { orderId, other };
  });
  return { ...world, ...seeded };
}
const args = (customerId: Id<'customers'>) => ({ customerId, cursor: null, kind: null, today: TODAY });

it('sends a front desk with money the list, and nothing to the same person without it', async () => {
  const s = await setup();
  const desk = await s.person('desk', ['money', 'openAll']), noMoney = await s.person('care', ['care', 'refund', 'openAll']);
  const list = await desk.query(api.pos.customerMoney.transactions, args(s.customerId));
  const { about, ...shared } = list;
  expect(shared).toEqual(await s.owner.query(api.pos.customerHistory.customerTransactions, args(s.customerId)));
  // What the receipt covers comes beside the rows, for the same person only.
  expect(about).toEqual([expect.objectContaining({ key: list.rows[0].key, methods: ['cash'] })]);
  // Without "open every customer", only someone who visits today is open, money included.
  await expect((await s.person('today', ['money'])).query(api.pos.customerMoney.transactions, args(s.customerId))).rejects.toThrow('isn\'t open to you');
  expect(list.rows).toMatchObject([{ kind: 'receipt', amount: 100000, paid: 100000 }]);
  expect(await desk.query(api.pos.customerMoney.payments, { customerId: s.customerId, kind: 'receipt', id: s.orderId })).toMatchObject({ payments: [{}] });
  await expect(noMoney.query(api.pos.customerMoney.transactions, args(s.customerId))).rejects.toThrow('Not authorized');
  await expect(noMoney.query(api.pos.customerMoney.balances, { customerId: s.customerId, today: TODAY })).rejects.toThrow('Not authorized');
  // Another customer's receipt is not read through this one.
  await expect(desk.query(api.pos.customerMoney.payments, { customerId: s.other, kind: 'receipt', id: s.orderId })).rejects.toThrow();
});

it('gives what can be refunded only with refund, and only of this customer', async () => {
  const s = await setup();
  const source = { orderId: s.orderId };
  const desk = await s.person('desk', ['money', 'openAll']), till = await s.person('till', ['money', 'refund', 'openAll']);
  await expect(desk.query(api.pos.customerMoney.refundTargets, { customerId: s.customerId, source })).rejects.toThrow('Not authorized');
  expect(await till.query(api.pos.customerMoney.refundTargets, { customerId: s.customerId, source })).toEqual({ appointments: [], bookings: [], goods: true });
  expect(await till.query(api.pos.customerMoney.refundTargets, { customerId: s.other, source })).toEqual({ appointments: [], bookings: [], goods: false });
});

it('keeps one record of a send and one paper however often the tap arrives', async () => {
  const s = await setup();
  const desk = await s.person('desk', ['money', 'openAll']);
  await s.t.run(async ctx => {
    const branch = (await ctx.db.get(s.branchId))!;
    await ctx.db.patch(branch._id, { issuer: { ...branch.issuer, legalName: 'Example Company', address: '2 Invented Road', taxId: '0105561000003', branchCode: '00000' } });
  });
  const bill = await s.t.run(ctx => insertFixture(ctx, 'orders', { customerId: s.customerId, status: 'draft', hasItems: true, itemCount: 1, total: 50000, currency: 'THB', revision: 1, createdBy: 'owner@example.com', createdAt: NOON, updatedAt: NOON }));
  await s.t.run(ctx => insertFixture(ctx, 'orderLines', { orderId: bill, kind: 'extra', name: 'Dinner', qty: 1, unitPrice: 50000, currency: 'THB', createdAt: 1 }));
  const invoice = {
    customerId: s.customerId, paper: { kind: 'invoice' as const, source: { orderId: bill }, expectedRevision: 1, dueDate: '2026-11-17' },
    buyer: { person: { name: 'Example Customer', address: '1 Invented Road' } }, language: 'en' as const, operationKey: 'one-invoice',
  };
  const first = await desk.mutation(api.pos.taxDocuments.issue, invoice);
  expect(await desk.mutation(api.pos.taxDocuments.issue, invoice)).toEqual(first);
  expect(await s.t.run(ctx => ctx.db.query('taxDocuments').take(5))).toHaveLength(1);
  // Sending the same tap twice.
  const [paper] = (await desk.query(api.pos.taxDocuments.list, { customerId: s.customerId, limit: 30 })).papers;
  const send = { paper: paper.ref, channel: 'email' as const, to: 'customer@example.com', operationKey: 'one-tap' };
  await desk.mutation(api.pos.taxDocuments.sendLink, send);
  await desk.mutation(api.pos.taxDocuments.sendLink, send);
  const sent = await s.t.run(ctx => ctx.db.query('paperEvents').take(10));
  expect(sent.filter(row => row.event.kind === 'sent')).toHaveLength(1);
  expect(await s.t.run(ctx => ctx.db.query('receiptLinks').take(5))).toHaveLength(1);
});
