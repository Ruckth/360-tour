// @vitest-environment edge-runtime
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import { moneyDay } from '../../tests/support/money-day-fixture';
import { bangkok, NOON, refusal } from '../../tests/support/voucher-desk-fixture';
import { expectedCash } from '../shared/cashCount';
import { resortTodayIso } from '../shared/time';
import { remakeSource } from '../marketing/private/reportRows';
import { takePayment } from '../testing/takePayment.test-support';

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

/** A manager and a cashier of another branch, somebody with bookings only, and nobody at all. */
async function strangers(s: Awaited<ReturnType<typeof drawer>>) {
  await s.t.run(async ctx => {
    const more = { createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' };
    await ctx.db.insert('staffGrants', { branchIds: [s.branches.town], role: 'manager', email: 'town@example.com', tokenIdentifier: 'town', ...more });
    await ctx.db.insert('staffGrants', { branchIds: [s.branches.town], role: 'cashier', email: 'till@example.com', tokenIdentifier: 'till', ...more });
    await ctx.db.insert('staffGrants', { branchIds: [s.branches.main], role: 'cashier', customerAccess: ['book'], email: 'desk@example.com', tokenIdentifier: 'desk', ...more });
  });
  return [...['town', 'till', 'desk'].map(who => s.t.withIdentity({ email: `${who}@example.com`, tokenIdentifier: who, emailVerified: true })), s.t];
}
const refused = async (who: Awaited<ReturnType<typeof strangers>>[number]) => {
  await expect(who.query(day, { day: today })).rejects.toThrow();
  await expect(who.mutation(count, { day: today, counted: 1, float: 0, clientKey: 'x' })).rejects.toThrow();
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

it('lets a cashier count and save the evening before until 06:00, then only a manager', async () => {
  const s = await drawer();
  const at = (time: string) => { s.at(bangkok(time)); };
  at('2026-12-27T23:59:00');
  await s.counts(s.cashier, 1_700_00);
  at('2026-12-28T00:30:00');
  const half = await s.counts(s.cashier, 1_710_00);
  await s.cashier.mutation(add, { countId: half, note: 'Late', left: 500_00 });
  at('2026-12-28T05:59:59');
  const last = await s.counts(s.cashier, 1_720_00);
  const kept = (await s.look(s.cashier))!;
  expect(kept.expected).not.toBeNull();
  expect(kept.counts.map(row => [row.at, row.figures!.counted])).toEqual([
    [bangkok('2026-12-28T05:59:59'), 1_720_00], [bangkok('2026-12-28T00:30:00'), 1_710_00], [bangkok('2026-12-27T23:59:00'), 1_700_00],
  ]);

  at('2026-12-28T06:00:00');
  await expect(s.look(s.cashier)).rejects.toMatchObject(refusal('COUNT_DAY_OVER'));
  await expect(s.counts(s.cashier, 1_750_00)).rejects.toMatchObject(refusal('COUNT_DAY_OVER'));
  await expect(s.cashier.mutation(add, { countId: last, note: 'Later', left: null })).rejects.toMatchObject(refusal('COUNT_DAY_OVER'));
  await s.counts(s.manager, 1_750_00);
  expect((await s.look(s.manager))!.counts.map(row => row.figures!.counted)).toEqual([1_750_00, 1_720_00, 1_710_00, 1_700_00]);
  // The new day is its own. It begins with what was left, said at the second count and not taken back since.
  expect((await s.look(s.cashier, '2026-12-28'))!).toMatchObject({ expected: null, counts: [], start: { amount: 500_00, day: today } });
});

it('gives the hours after midnight to the evening before only, and to nobody else', async () => {
  const s = await drawer();
  const others = await strangers(s);
  s.at(bangkok('2026-12-28T00:30:00'));
  // Two evenings back is a manager's, and the day that began is open too.
  await expect(s.look(s.cashier, yesterday)).rejects.toMatchObject(refusal('COUNT_DAY_OVER'));
  await expect(s.counts(s.cashier, 1, { day: yesterday })).rejects.toMatchObject(refusal('COUNT_DAY_OVER'));
  await expect(s.counts(s.cashier, 1, { day: '2026-12-29' })).rejects.toMatchObject(refusal('COUNT_LATER'));
  expect((await s.look(s.cashier, '2026-12-28'))!.counts).toEqual([]);
  // What was expected that evening still shows only after this cashier counted it.
  expect(await s.look(s.cashier)).toMatchObject({ otherDays: false, expected: null });
  for (const who of others) await refused(who);
  expect(await s.t.run(ctx => ctx.db.query('cashCounts').collect())).toEqual([]);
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

  for (const who of await strangers(s)) await refused(who);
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

it('leaves out a massage another branch’s cashier sold, whose bill names no branch', async () => {
  const s = await drawer();
  const [, till] = await strangers(s) as (typeof s.owner)[];
  const before = (await s.look(s.manager))!.expected!;
  expect(before.otherBranches).toBe(false);
  const { orderId } = await till!.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId: s.services.thai } });
  const sale = async (who: typeof s.owner, id: typeof orderId) => {
    const { order, totals } = await s.view(id, who);
    await takePayment(who, { orderId: id, idempotencyKey: `sale:${id}`, expectedRevision: order.revision, expectedDue: totals.due, tenders: [{ method: 'cash', amount: totals.due }], effectiveAt: Date.now() });
    return { order, due: totals.due };
  };
  const { order } = await sale(till!, orderId);
  expect([order.stockBranchId, order.creditBranchId]).toEqual([undefined, undefined]);
  expect((await s.look(s.manager))!.expected).toEqual({ ...before, otherBranches: true });
  // The same massage sold by the resort's own cashier is in its drawer, and the bill says nothing more than before.
  const own = (await s.cashier.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId: s.services.thai } })).orderId;
  const { due } = await sale(s.cashier, own);
  expect((await s.look(s.manager))!.expected!.methods.find(sum => sum.method === 'cash')).toEqual({ method: 'cash', in: CASH + 250_00 + due, out: 250_00 });
  expect(await s.t.run(async ctx => [(await ctx.db.get(orderId))!.paidAtBranchId, 'paidAtBranchId' in (await ctx.db.get(own))!])).toEqual([s.branches.town, false]);
});

it('waits for sales that are being added, and says so on a count when one could not be', async () => {
  const s = await drawer();
  const sold = await s.bill(1_000_00);
  await s.payBill(sold, [{ method: 'cash', amount: 1_000_00 }]);
  await s.t.run(async ctx => {
    for (const row of await ctx.db.query('reportSales').withIndex('by_sourceId', q => q.eq('sourceId', sold)).collect()) await ctx.db.delete(row._id);
  });
  // Past the sample's own `run`, which makes waiting rows at once.
  await s.owner.run(async ctx => { await ctx.db.insert('reportGaps', { waiting: [{ id: sold }] }); });
  await expect(s.counts(s.cashier, 2_750_00)).rejects.toMatchObject(refusal('COUNT_SALES_COMING'));
  await s.owner.run(async ctx => {
    for (const old of await ctx.db.query('reportGaps').collect()) await ctx.db.delete(old._id);
    await ctx.db.insert('reportGaps', { failed: sold });
  });
  await s.counts(s.cashier, 2_750_00);
  expect((await s.look(s.cashier))!.counts[0]!.figures).toMatchObject({ salesMissing: true, changed: [] });
  // Added later: the count keeps saying why it was off.
  await s.t.run(async ctx => {
    for (const old of await ctx.db.query('reportGaps').collect()) await ctx.db.delete(old._id);
    await remakeSource(ctx as never, sold);
  });
  expect((await s.look(s.cashier))!.counts[0]!.figures).toMatchObject({ salesMissing: true, changed: [{ method: 'cash', in: 1_000_00, out: 0 }] });
  await s.counts(s.cashier, 2_750_00);
  const again = (await s.look(s.cashier))!.counts[0]!.figures!;
  expect([again.salesMissing, expectedCash(again)]).toEqual([undefined, 2_750_00]);
});

it('keeps what stays for the next day when the drawer is counted again, unless there is less', async () => {
  const s = await drawer();
  const first = await s.counts(s.cashier, 2_000_00);
  await s.cashier.mutation(add, { countId: first, note: null, left: 1_000_00 });
  await s.counts(s.cashier, 1_750_00);
  s.at(NOON + DAY);
  expect((await s.look(s.manager, resortTodayIso(NOON + DAY)))!.start).toEqual({ amount: 1_000_00, day: today });
  s.at(NOON);
  await s.counts(s.cashier, 900_00);
  expect((await s.look(s.cashier))!.counts[0]!.figures!.left).toBeUndefined();
});

it('waits while the reports are being made', async () => {
  const s = await drawer();
  await s.t.run(async ctx => { const state = (await ctx.db.query('reportState').first())!; await ctx.db.patch(state._id, { filledAt: undefined }); });
  expect(await s.look(s.manager)).toBeNull();
  await expect(s.counts(s.manager, 1)).rejects.toMatchObject(refusal('COUNT_NOT_READY'));
});
