// @vitest-environment edge-runtime
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { omit } from 'convex-helpers';
import { command, give, line, now, payment, receipt, selection, setup, snapshot, soldProduct, voucher } from '../../tests/support/return-items-fixture';
import { seedTestBranch } from '../testing/staff.test-support';
import { takePayment } from '../testing/takePayment.test-support';

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

type Setup = Awaited<ReturnType<typeof setup>>;

/** The list's rule worked out from the source rows alone, without the stored mark. */
const slowCheck = (s: Setup) => s.t.run(async ctx => {
  const ids: Id<'orders'>[] = [];
  for (const order of await ctx.db.query('orders').collect()) {
    if (order.status !== 'paid' || !order.hasItems) continue;
    const refunds = await ctx.db.query('orderRefunds').withIndex('by_orderId', q => q.eq('orderId', order._id)).collect();
    const back = order.returnedTotal ?? refunds.reduce((sum, row) => sum + row.amount, 0);
    const completed = await ctx.db.query('orderReturns').withIndex('by_orderId_and_status', q => q.eq('orderId', order._id).eq('status', 'completed')).first();
    if (back > 0 || (order.rowReturnedTotal ?? 0) > 0 || (order.returnedTotal !== undefined && completed)) ids.push(order._id);
  }
  return ids.sort();
});

/** Every page of the Returned list, newest change first and no order twice. */
async function listed(s: Setup) {
  const rows: { _id: Id<'orders'>; updatedAt: number }[] = [];
  let cursor: string | null = null;
  for (;;) {
    const result: { page: typeof rows; isDone: boolean; continueCursor: string } = await s.owner.query(api.pos.orders.listOrders, { filter: 'returned', paginationOpts: { numItems: 3, cursor } });
    rows.push(...result.page);
    if (result.isDone) break;
    cursor = result.continueCursor;
  }
  expect(new Set(rows.map(row => row._id)).size).toBe(rows.length);
  expect(rows.map(row => row.updatedAt)).toEqual(rows.map(row => row.updatedAt).sort((a, b) => b - a));
  return rows.map(row => row._id).sort();
}

const backfill = async (s: Setup) => {
  await s.t.mutation(internal.pos.returnedOrders.backfill, {});
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
};

/** Random sales and give-backs through the real commands: each kind the writers handle. */
async function randomTrade(s: Setup, rounds: number, seed: number) {
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const serviceId = await s.t.run(ctx => ctx.db.insert('services', {
    slug: `spa-${seed}`, name: 'Spa', description: '', category: 'Spa', durationMin: 60, bufferMin: 0,
    price: 100000, currency: 'THB', staffIds: [], status: 'active', createdAt: now, updatedAt: now,
  }));
  const done: string[] = [];
  for (let round = 0; round < rounds; round++) {
    const kind = ['waiting', 'cancelled', 'paidBack', 'halfPaid', 'voucherOnly', 'walkIn', 'kept'][Math.floor(random() * 7)];
    done.push(kind);
    s.date.mockReturnValue(now + round * 1000);
    if (kind === 'walkIn') {
      const { orderId, lineId } = await s.owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId } });
      const { order, totals } = (await s.owner.query(api.pos.orders.getOrder, { orderId }))!;
      await takePayment(s.owner, { orderId, idempotencyKey: `pay-walk-${seed}-${round}`, expectedDue: totals.due, expectedRevision: order.revision, tenders: [{ method: 'cash', amount: totals.due }], effectiveAt: now });
      if (random() < 0.7) await s.owner.mutation(api.pos.commands.refundLine.refundLine, { orderId, lineId, amount: 25000, idempotencyKey: `refund-walk-${round}-${Math.floor(seed)}`, currency: 'THB', method: 'cash', reason: 'Shorter' });
    } else if (kind === 'voucherOnly') {
      const args = await s.t.run(async ctx => {
        const orderId = await receipt(ctx, 600);
        const lineId = await line(ctx, orderId, 'service', 600);
        const voucherId = await voucher(ctx, { kind: 'sale', orderId, lineId }, await seedTestBranch(ctx), 0, { faceValue: 600 });
        await ctx.db.patch(lineId, { saleSnapshot: { ...snapshot('Massage', 600), tenderCells: [{ kind: 'voucher', voucherId, amount: 600 }] } });
        await payment(ctx, orderId, { method: 'voucher', voucherId, amount: 600 });
        return selection(orderId, [{ kind: 'line', lineId, units: 1 }], { clientKey: `voucher-${round}` });
      });
      await s.owner.mutation(command.authorize, args);
    } else {
      const { args } = await s.t.run(ctx => soldProduct(ctx));
      if (kind === 'kept') continue;
      const held = await s.owner.mutation(command.authorize, { ...args, clientKey: `return-${round}`, ...(kind === 'halfPaid' ? { destinations: [{ amount: 30, method: 'card' as const }, { amount: 70, method: 'cash' as const }] } : {}) });
      if (kind === 'paidBack' || kind === 'halfPaid') await s.owner.mutation(command.recordPayout, give(held));
      if (kind === 'cancelled') {
        const failed = await s.owner.mutation(command.recordPayout, { ...give(held), outcome: 'failed' });
        await s.owner.mutation(command.cancel, { returnId: failed.returnId, operatorRevision: failed.operatorRevision, tillId: 'desk-a' });
      }
    }
  }
  return done;
}

it('lists exactly the orders that came back, from the marks the writers leave', { timeout: 60_000 }, async () => {
  const s = await setup();
  await backfill(s);
  const kinds = await randomTrade(s, 40, 5);
  expect(new Set(kinds).size).toBe(7);
  const expected = await slowCheck(s);
  expect(expected.length).toBeGreaterThan(10);
  expect(await listed(s)).toEqual(expected);
});

it('reads the old way until the last batch, however many batches there are', { timeout: 60_000 }, async () => {
  const s = await setup();
  const { args } = await s.t.run(ctx => soldProduct(ctx));
  const held = await s.owner.mutation(command.authorize, { ...args, clientKey: 'last-of-many' });
  await s.owner.mutation(command.recordPayout, give(held));
  await s.t.run(async ctx => {
    const back = (await ctx.db.query('orders').collect()).find(order => order.returned)!;
    await ctx.db.patch(back._id, { returned: undefined });
    // More than one batch, with the returned one last.
    const sale = omit(back, ['_id', '_creationTime']);
    for (let n = 0; n < 150; n++) await ctx.db.insert('orders', { ...sale, orderNumber: 5000 + n, receiptNumber: undefined, returned: undefined, returnedTotal: 0, rowReturnedTotal: 0, updatedAt: now - n });
    await ctx.db.insert('orders', { ...sale, orderNumber: 6000, receiptNumber: undefined, returned: undefined, updatedAt: now + 1 });
  });
  const expected = await slowCheck(s);
  expect(expected.length).toBeGreaterThan(1);
  expect(await s.t.mutation(internal.pos.returnedOrders.backfill, {})).toMatchObject({ isDone: false });
  expect(await s.t.run(ctx => ctx.db.query('listBackfills').first())).toBeNull();
  expect(await listed(s)).toEqual(expected);
  await s.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await s.t.run(ctx => ctx.db.query('listBackfills').collect())).toHaveLength(1);
  expect(await listed(s)).toEqual(expected);
});

it('lists the same before and after the backfill, which is safe to run again', { timeout: 60_000 }, async () => {
  const s = await setup();
  await randomTrade(s, 40, 23);
  // Orders from before the mark existed.
  await s.t.run(async ctx => { for (const order of await ctx.db.query('orders').collect()) await ctx.db.patch(order._id, { returned: undefined }); });
  const expected = await slowCheck(s);
  expect(await listed(s)).toEqual(expected);
  await backfill(s);
  expect(await listed(s)).toEqual(expected);
  expect(await s.t.mutation(internal.pos.returnedOrders.backfill, {})).toEqual({ marked: 0, isDone: true });
  expect(await s.t.run(ctx => ctx.db.query('listBackfills').collect())).toHaveLength(1);
});
