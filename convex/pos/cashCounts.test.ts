// @vitest-environment edge-runtime
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import { moneyDay } from '../../tests/support/money-day-fixture';
import { bangkok, NOON, refusal } from '../../tests/support/voucher-desk-fixture';
import { expectedCash } from '../shared/cashCount';
import { resortTodayIso } from '../shared/time';

vi.setConfig({ testTimeout: 60_000 });
afterEach(() => { vi.useRealTimers(); });

const DAY = 86_400_000;
const today = resortTodayIso(NOON), yesterday = resortTodayIso(NOON - DAY);
const { count, day, describe: add } = api.pos.cashCounts;
/** The sample day: 1,000 + 400 + 600 in cash, 250 given back. */
const CASH = 1_750_00;

const drawer = async () => {
  const s = await moneyDay();
  let keys = 0;
  const counts = (who: typeof s.owner, counted: number, more: { day?: string; float?: number; clientKey?: string } = {}) =>
    who.mutation(count, { day: today, counted, float: 0, clientKey: `count-${++keys}`, ...more });
  return { ...s, counts, look: (who: typeof s.owner, on = today) => who.query(day, { day: on }) };
};

it('shows a cashier what was expected only after they counted, a manager at any time', async () => {
  const s = await drawer();
  const before = (await s.look(s.cashier))!;
  expect(before).toEqual({ otherDays: false, start: null, expected: null, counts: [] });
  expect((await s.look(s.manager))!.expected!.methods).toEqual((await s.owner.query(api.marketing.report.dayMoney, { day: today }))!.methods);

  await s.counts(s.cashier, 2_700_00, { float: 1_000_00 });
  const after = (await s.look(s.cashier))!;
  const { figures } = after.counts[0]!;
  expect(after.expected).not.toBeNull();
  expect([figures!.counted, expectedCash(figures!), figures!.changed]).toEqual([2_700_00, 1_000_00 + CASH, []]);
  expect(Object.fromEntries(figures!.methods.map(sum => [sum.method, sum.in - sum.out]))).toEqual({ cash: CASH, card: 2_500_00, transfer: 4_000_00, stripe: 500_00 });
});

it('tells a cashier who has not counted only who did and when', async () => {
  const s = await drawer();
  await s.counts(s.manager, 1_750_00);
  expect((await s.look(s.cashier))!).toMatchObject({ expected: null, counts: [{ by: 'manager@example.com', at: NOON, mine: false }] });
  expect((await s.look(s.cashier))!.counts[0]).not.toHaveProperty('figures');
});

it('corrects the first count by a second one, and keeps both', async () => {
  const s = await drawer();
  const first = await s.counts(s.cashier, 1_500_00, { float: 200_00 });
  // The second starts from the change the first gave.
  expect((await s.look(s.cashier))!.start).toEqual({ amount: 200_00, day: today });
  s.at(NOON + 60_000);
  await s.counts(s.manager, 1_950_00, { float: 200_00 });
  const { counts } = (await s.look(s.owner))!;
  expect(counts.map(row => [row.by, row.figures!.counted])).toEqual([['manager@example.com', 1_950_00], ['cashier@example.com', 1_500_00]]);
  expect(counts[1]!._id).toBe(first);
});

it('says what a refund and a payment after the count changed, and leaves the count as it was', async () => {
  const s = await drawer();
  await s.counts(s.manager, CASH);
  const [was] = await s.t.run(ctx => ctx.db.query('cashCounts').collect());
  const late = await s.bill(300_00);
  await s.payBill(late, [{ method: 'cash', amount: 300_00 }]);
  const { lines } = await s.view(late);
  await s.owner.mutation(api.pos.commands.refundLine.refundLine, { orderId: late, lineId: lines[0]!._id, amount: 50_00, idempotencyKey: 'late-refund', currency: 'THB', method: 'cash', reason: 'Shorter' });
  const [now] = (await s.look(s.manager))!.counts;
  expect(now!.figures!.changed).toEqual([{ method: 'cash', in: 300_00, out: 50_00 }]);
  expect(expectedCash(now!.figures!)).toBe(CASH);
  expect(await s.t.run(ctx => ctx.db.query('cashCounts').collect())).toEqual([was]);
});

it('is one count when the same save is sent twice', async () => {
  const s = await drawer();
  const id = await s.counts(s.cashier, 100_00, { clientKey: 'same' });
  expect(await s.counts(s.cashier, 100_00, { clientKey: 'same' })).toBe(id);
  expect((await s.look(s.cashier))!.counts).toHaveLength(1);
});

it('starts the next day with what the last count left', async () => {
  const s = await drawer();
  s.at(NOON - DAY);
  const countId = await s.counts(s.cashier, 5_000_00, { day: yesterday });
  s.at(NOON);
  expect((await s.look(s.cashier))!.start).toEqual({ amount: 5_000_00, day: yesterday });
  // Most of it went to the bank.
  s.at(NOON - DAY);
  await s.cashier.mutation(add, { countId, left: 1_000_00, note: ' Rest to the bank ' });
  expect((await s.look(s.cashier, yesterday))!.counts[0]!.figures).toMatchObject({ counted: 5_000_00, left: 1_000_00, note: 'Rest to the bank' });
  s.at(NOON);
  expect((await s.look(s.cashier))!.start).toEqual({ amount: 1_000_00, day: yesterday });
});

it('ends a cashier’s day at midnight, and lets a manager count it afterwards', async () => {
  const s = await drawer();
  s.at(bangkok('2026-12-27T23:59:00'));
  const countId = await s.counts(s.cashier, 1_700_00);
  s.at(bangkok('2026-12-28T00:01:00'));
  await expect(s.look(s.cashier)).rejects.toMatchObject(refusal('COUNT_DAY_OVER'));
  await expect(s.counts(s.cashier, 1_750_00)).rejects.toMatchObject(refusal('COUNT_DAY_OVER'));
  await expect(s.cashier.mutation(add, { countId, note: 'Late', left: null })).rejects.toMatchObject(refusal('COUNT_DAY_OVER'));
  await s.counts(s.manager, 1_750_00);
  expect((await s.look(s.manager))!.counts.map(row => [row.at, row.figures!.counted])).toEqual([
    [bangkok('2026-12-28T00:01:00'), 1_750_00], [bangkok('2026-12-27T23:59:00'), 1_700_00],
  ]);
  // The new day is its own.
  expect((await s.look(s.cashier, '2026-12-28'))!).toMatchObject({ expected: null, counts: [], start: { amount: 1_750_00, day: today } });
});

it('goes over the end of the year', async () => {
  const s = await drawer();
  s.at(bangkok('2026-12-31T23:00:00'));
  await s.counts(s.cashier, 900_00, { day: '2026-12-31' });
  s.at(bangkok('2027-01-01T09:00:00'));
  const sale = await s.bill(500_00);
  await s.payBill(sale, [{ method: 'cash', amount: 500_00 }]);
  await s.counts(s.cashier, 1_400_00, { day: '2027-01-01', float: 900_00 });
  const first = (await s.look(s.cashier, '2027-01-01'))!;
  expect(first.start).toEqual({ amount: 900_00, day: '2027-01-01' });
  expect(expectedCash(first.counts[0]!.figures!)).toBe(1_400_00);
  expect((await s.look(s.manager, '2026-12-31'))!.counts[0]!.figures).toMatchObject({ methods: [], changed: [] });
});

it('refuses other days to a cashier, days to come to everybody, and people without the till here', async () => {
  const s = await drawer();
  await expect(s.look(s.cashier, yesterday)).rejects.toMatchObject(refusal('COUNT_DAY_OVER'));
  await expect(s.counts(s.cashier, 1, { day: yesterday })).rejects.toMatchObject(refusal('COUNT_DAY_OVER'));
  await expect(s.counts(s.owner, 1, { day: resortTodayIso(NOON + DAY) })).rejects.toMatchObject(refusal('COUNT_LATER'));
  await expect(s.counts(s.owner, -1)).rejects.toThrow('zero or more');
  await expect(s.counts(s.owner, 1.5)).rejects.toThrow('2 decimal places');

  // A manager of another branch, somebody with bookings only, and nobody at all.
  await s.t.run(async ctx => {
    const more = { createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' };
    await ctx.db.insert('staffGrants', { branchIds: [s.branches.town], role: 'manager', email: 'town@example.com', tokenIdentifier: 'town', ...more });
    await ctx.db.insert('staffGrants', { branchIds: [s.branches.main], role: 'cashier', customerAccess: ['book'], email: 'desk@example.com', tokenIdentifier: 'desk', ...more });
  });
  const as = (who: string) => s.t.withIdentity({ email: `${who}@example.com`, tokenIdentifier: who, emailVerified: true });
  for (const who of [as('town'), as('desk'), s.t]) {
    await expect(who.query(day, { day: today })).rejects.toThrow();
    await expect(who.mutation(count, { day: today, counted: 1, float: 0, clientKey: 'x' })).rejects.toThrow();
  }
  expect(await s.t.run(ctx => ctx.db.query('cashCounts').collect())).toEqual([]);
});

it('lets only the person who counted add to it', async () => {
  const s = await drawer();
  const countId = await s.counts(s.cashier, CASH);
  await expect(s.manager.mutation(add, { countId, note: 'x', left: null })).rejects.toMatchObject(refusal('COUNT_NOT_YOURS'));
  await expect(s.cashier.mutation(add, { countId, note: 'x'.repeat(501), left: null })).rejects.toMatchObject(refusal('COUNT_NOTE_LONG'));
});

it('leaves out what another branch sold, also a stay paid there', async () => {
  const s = await drawer();
  const town = await s.bill(5_000_00);
  await s.payBill(town, [{ method: 'cash', amount: 5_000_00 }]);
  await s.t.run(async ctx => { await ctx.db.patch(town, { stockBranchId: s.branches.town }); });
  const { expected } = (await s.look(s.manager))!;
  expect(expected!.otherBranches).toBe(true);
  expect(expected!.methods.find(sum => sum.method === 'cash')).toEqual({ method: 'cash', in: 2_000_00, out: 250_00 });
});

it('waits while the reports are being made', async () => {
  const s = await drawer();
  await s.t.run(async ctx => { const state = (await ctx.db.query('reportState').first())!; await ctx.db.patch(state._id, { filledAt: undefined }); });
  expect(await s.look(s.manager)).toBeNull();
  await expect(s.counts(s.manager, 1)).rejects.toMatchObject(refusal('COUNT_NOT_READY'));
});
