// @vitest-environment edge-runtime
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import { resortMidnight } from '../shared/time';
import { addCountStaff, countBase, seedCountItem } from '../testing/stockCount.test-support';
import { writeStockMovement } from './private/stockLedger';

/*
 * A count made in December and approved in January. It can be dated the day it was counted, so December's losses and
 * December's last day show it; the totals here are also worked out from the stock movements themselves.
 */

const count = api.commerce.stockCount;
const sv = api.commerce.stockValuation;
const UNIT = 100;
const NEW_YEAR = resortMidnight('2027-01-01');
const at = (date: string, hour = 9) => resortMidnight(date) + hour * 3_600_000;
const APPROVED = at('2027-01-05');

vi.setConfig({ testTimeout: 60_000 });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(at('2026-12-01'));
});
afterEach(() => { vi.useRealTimers(); });

/** Ten robes bought in December for 1 baht each, counted as seven on the 29th and sent for review. */
async function countedInDecember() {
  const base = await countBase();
  const { t, owner, lead, receiver, branchId, lines, drain, start } = base;
  const robe = await t.run(async ctx => {
    await addCountStaff(ctx, { email: 'ploy@example.com', tokenIdentifier: 'lead', role: 'manager', branchIds: [branchId], roles: { lead: true, receiver: true }, grantAt: [branchId] });
    await addCountStaff(ctx, { email: 'nok@example.com', tokenIdentifier: 'receiver', role: 'cashier', branchIds: [branchId], roles: { receiver: true }, grantAt: [branchId] });
    const categoryId = await ctx.db.insert('productCategories', { name: 'Spa shop', sort: 0 });
    return seedCountItem(ctx, branchId, categoryId, { name: 'Robe', sku: 'ROB-1' });
  });
  await owner.mutation(sv.start, { method: 'fifo', reason: 'Start valuation', settingsRevision: 0, key: 'start-valuation' });
  await drain();
  let keys = 0;
  const move = (delta: number, kind: 'sale' | 'purchase_receipt' | 'adjust') => t.run(ctx => writeStockMovement(ctx, {
    branchId, variantId: robe, delta, kind, sourceKey: `m${++keys}`, actor: 'till', allowNegative: true,
    ...(kind === 'purchase_receipt' ? { cost: { value: delta * UNIT } } : {}),
  }));
  await move(10, 'purchase_receipt');

  vi.setSystemTime(at('2026-12-29'));
  const sessionId = await start({ scope: { kind: 'items', variantIds: [robe] } });
  const [line] = await lines(sessionId);
  await receiver.mutation(count.saveCounts, { branchId, sessionId, entries: [{ lineId: line._id, quantity: 7, mode: 'replace', clientKey: 'c1', expectedRevision: line.revision }] });
  const countedAt = Date.now();
  await receiver.mutation(count.sendCountForReview, { branchId, sessionId });
  await lead.mutation(count.setCountReasons, { branchId, sessionId, entries: [{ lineId: line._id, reasonCode: 'entry_error', expectedRevision: line.revision + 1 }] });
  vi.setSystemTime(at('2027-01-02'));

  const preview = () => lead.query(count.countDating, { branchId, sessionId });
  const approve = async (dateAsCounted?: boolean) => {
    vi.setSystemTime(APPROVED);
    const { revision } = await lead.query(count.countReview, { branchId, sessionId });
    await lead.mutation(count.approveCount, { branchId, sessionId, operationKey: `approve-${++keys}`, expectedRevision: revision, ...(dateAsCounted === undefined ? {} : { dateAsCounted }) });
    await drain();
  };
  const movements = () => t.run(ctx => ctx.db.query('stockMovements').withIndex('by_variantId_and_createdAt', q => q.eq('variantId', robe)).collect());
  const posted = async () => (await movements()).find(row => row.kind === 'count')!;
  return { ...base, robe, sessionId, countedAt, move, preview, approve, movements, posted };
}
type Fixture = Awaited<ReturnType<typeof countedInDecember>>;

const lossUnits = async (f: Fixture, month: string) => {
  const result = await f.owner.query(api.commerce.stockMargins.losses, { branchId: f.branchId, allBranches: false, month });
  if (!result.started) throw new Error('not valued');
  return result.rows.reduce((sum, row) => sum + row.lostUnits, 0);
};
/** What the stock page shows for the last day of December: today's totals, less every cost row written since. */
async function endOfDecember(f: Fixture) {
  const paginationOpts = { numItems: 100, cursor: null };
  const now = await f.owner.query(sv.monthEndItemsPage, { branchId: f.branchId, allBranches: false, paginationOpts });
  const since = await f.owner.query(sv.sinceMonthPage, { branchId: f.branchId, allBranches: false, month: '2026-12', paginationOpts });
  expect([now.isDone, since.isDone]).toEqual([true, true]);
  const sum = (rows: { quantity: number; value: number }[], key: 'quantity' | 'value') => rows.reduce((total, row) => total + row[key], 0);
  return { quantity: sum(now.page, 'quantity') - sum(since.page, 'quantity'), value: sum(now.page, 'value') - sum(since.page, 'value') };
}
/** Robes on the shelf at the end of December, from the movements alone. */
const unitsBeforeNewYear = async (f: Fixture) => (await f.movements()).filter(row => row.createdAt < NEW_YEAR).reduce((sum, row) => sum + row.delta, 0);

it('dates a December count approved in January to the day it was counted', async () => {
  const f = await countedInDecember();
  vi.setSystemTime(at('2027-01-03'));
  await f.move(-2, 'sale');
  await f.move(10, 'purchase_receipt');
  await expect(f.preview()).resolves.toEqual({ month: '2026-12', closed: false, checked: 1, today: 0, more: false });
  await f.approve(true);
  await expect(f.posted()).resolves.toMatchObject({ delta: -3, createdAt: f.countedAt, postedAt: APPROVED });
  expect(await unitsBeforeNewYear(f)).toBe(7);
  expect(await endOfDecember(f)).toEqual({ quantity: 7, value: 7 * UNIT });
  expect(await lossUnits(f, '2026-12')).toBe(3);
  expect(await lossUnits(f, '2027-01')).toBe(0);
  await expect(f.level(f.robe)).resolves.toMatchObject({ onHand: 15 });
});

it.each([false, undefined])('dates it today when the approver asks for that, or is not asked (%s)', async choice => {
  const f = await countedInDecember();
  await f.approve(choice);
  const movement = await f.posted();
  expect(movement).toMatchObject({ delta: -3, createdAt: APPROVED });
  expect(movement.postedAt).toBeUndefined();
  expect(await endOfDecember(f)).toEqual({ quantity: 10, value: 10 * UNIT });
  expect(await lossUnits(f, '2027-01')).toBe(3);
});

it('dates it today once December is closed, and says so before approving', async () => {
  const f = await countedInDecember();
  await f.t.run(ctx => ctx.db.insert('payMonths', { month: '2026-12', status: 'closed', revision: 1 }));
  await expect(f.preview()).resolves.toEqual({ month: '2026-12', closed: true, checked: 0, today: 0, more: false });
  await f.approve(true);
  await expect(f.posted()).resolves.toMatchObject({ createdAt: APPROVED });
  expect(await endOfDecember(f)).toEqual({ quantity: 10, value: 10 * UNIT });
});

it('dates a line today when what was there at the count no longer covers the shortage', async () => {
  const f = await countedInDecember();
  vi.setSystemTime(at('2027-01-03'));
  // Eight of the ten left after the count, so seven can't have been on the shelf; a delivery came in after.
  await f.move(-8, 'sale');
  await f.move(10, 'purchase_receipt');
  await expect(f.preview()).resolves.toMatchObject({ checked: 1, today: 1 });
  await f.approve(true);
  await expect(f.posted()).resolves.toMatchObject({ delta: -3, createdAt: APPROVED });
  expect(await unitsBeforeNewYear(f)).toBe(10);
  expect(await endOfDecember(f)).toEqual({ quantity: 10, value: 10 * UNIT });
});

it('dates a line today when the stock was corrected after the count', async () => {
  const f = await countedInDecember();
  vi.setSystemTime(at('2026-12-30'));
  await f.move(-1, 'adjust');
  vi.setSystemTime(at('2027-01-02'));
  await expect(f.preview()).resolves.toMatchObject({ checked: 1, today: 1 });
  await f.approve(true);
  await expect(f.posted()).resolves.toMatchObject({ createdAt: APPROVED });
});

it('asks nothing about a count made this month', async () => {
  const f = await countedInDecember();
  vi.setSystemTime(at('2026-12-30'));
  await expect(f.preview()).resolves.toBeNull();
});
