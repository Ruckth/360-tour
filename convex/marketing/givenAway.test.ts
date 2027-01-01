// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from 'vitest';
import { moneyDay } from '../../tests/support/money-day-fixture';
import { NOON } from '../../tests/support/voucher-desk-fixture';
import { api } from '../_generated/api';
import { givenOnLine, manualReduction } from '../shared/staffDiscount';
import { resortTodayIso } from '../shared/time';
import { reportsOn } from '../testing/reports.test-support';
import { givenAwayOf } from './private/givenAway';
import { ReadBudget } from '../lib/readBudget';

vi.setConfig({ testTimeout: 60_000 });
afterEach(() => { vi.useRealTimers(); });

const today = resortTodayIso(NOON), range = { from: today, to: today };
const { updateLine } = api.pos.commands.updateLine, { overrideLinePrice } = api.pos.commands.overrideLinePrice;

/** The money day, with a row at a staff discount, one at a custom price, a coupon, goodwill and a villa price. */
async function generous() {
  const s = await moneyDay();
  const lineOf = async (orderId: Parameters<typeof s.view>[0]) => (await s.view(orderId)).lines[0]!._id;
  const discounted = await s.bill(1_000_00);
  await s.owner.mutation(updateLine, { lineId: await lineOf(discounted), discount: { type: 'percent', value: 1000 } });
  await s.payBill(discounted, [{ method: 'cash', amount: 900_00 }]);
  // All of it: the bill sells nothing and brings nothing, and is still given away.
  const free = await s.bill(300_00);
  await s.owner.mutation(updateLine, { lineId: await lineOf(free), discount: { type: 'percent', value: 10000 } });
  await s.pay(free);
  const custom = await s.bill(800_00);
  await s.owner.mutation(overrideLinePrice, { lineId: await lineOf(custom), price: 500_00, note: 'Friend of the house' });
  await s.payBill(custom, [{ method: 'card', amount: 500_00 }]);
  await s.edit(s.grantId!, { kind: 'addGoodwill', input: { sessions: 1 } });
  await s.t.run(async ctx => {
    const stay = (await ctx.db.get(s.stays.online))!;
    await ctx.db.patch(stay._id, { priceOverride: { total: 6_000_00, quotedTotal: 8_000_00, reason: 'Long stay', by: 'owner@example.com', at: NOON } });
    const couponId = await ctx.db.insert('coupons', { code: 'SUN', status: 'active', currentVersion: 1, used: 0, discountGranted: 0, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' });
    await ctx.db.patch(discounted, { promotion: { couponId, couponVersion: 1, code: 'SUN', discount: 40_00, appliedAt: NOON, appliedBy: 'cashier@example.com' } });
  });
  await reportsOn(s.t);
  return { ...s, discounted, free, custom };
}

describe('given away', () => {
  it('adds up each way apart, with who and which bill, and a villa price in no sum', async () => {
    const s = await generous();
    const given = (await s.owner.query(api.marketing.report.givenAway, range))!;
    expect(given).toMatchObject({
      coupons: { amount: 40_00, count: 1, rows: [{ title: expect.stringContaining('SUN'), by: 'cashier@example.com' }] },
      discounts: { amount: 400_00, count: 2 }, customPrices: { amount: 300_00, count: 1 }, refunds: { amount: 250_00, count: 1 },
      villas: { list: 8_000_00, agreed: 6_000_00, count: 1 }, partial: false,
    });
    expect(given.discounts.rows.map(row => [row.open?.id, row.amount, row.by])).toEqual([[s.free, 300_00, 'owner@example.com'], [s.discounted, 100_00, 'owner@example.com']].sort((a, b) => Number(b[1]) - Number(a[1])));
    expect(given.customPrices.rows).toMatchObject([{ open: { kind: 'order', id: s.custom }, by: 'owner@example.com' }]);
    expect(given.refunds.rows).toMatchObject([{ amount: 250_00, by: 'owner@example.com', open: { kind: 'order' } }]);
    expect(given.goodwill).toMatchObject({ count: 1, units: 1, rows: [{ title: 'Package', units: 1, by: 'owner@example.com' }] });
    expect(given.villas.rows).toMatchObject([{ title: 'Stay STAY-1', list: 8_000_00, agreed: 6_000_00, open: { kind: 'stay', id: s.stays.online } }]);

    // The same amounts as Finance has for them.
    const finance = await s.owner.query(api.marketing.report.getReport, { ...range, basis: 'cash' });
    expect(given.refunds.amount).toBe(finance.events.filter(event => event.kind === 'refund').reduce((sum, event) => sum + event.amount, 0));
    expect(given.coupons.amount).toBe(finance.sales.reduce((sum, sale) => sum + sale.discount, 0));
    expect(given.goodwill.amount).toBe(finance.goodwillByDay.reduce((sum, row) => sum + row.faceValue, 0));
  });

  it('names who typed a staff discount, not who took the money, and nobody when the bill doesn’t say', async () => {
    const s = await moneyDay();
    await s.cashierMay({ discountLimitPercent: 5000 });
    const give = async (who: typeof s.owner, orderId: Awaited<ReturnType<typeof s.bill>>, value: number) =>
      await who.mutation(updateLine, { lineId: (await s.view(orderId)).lines[0]!._id, discount: { type: 'percent', value } });
    const first = await s.bill(1_000_00), changed = await s.bill(2_000_00), old = await s.bill(3_000_00);
    await give(s.cashier, first, 4000);
    // The last one to change it gave it; a quantity changed after it gives nothing.
    await give(s.owner, changed, 1000);
    await give(s.cashier, changed, 2000);
    await s.owner.mutation(updateLine, { lineId: (await s.view(changed)).lines[0]!._id, qtyChange: 1 });
    await give(s.cashier, old, 1000);
    await s.t.run(async ctx => { for (const row of await ctx.db.query('recordChanges').collect()) if (row.entityId === old) await ctx.db.delete(row._id); });
    for (const id of [first, changed, old]) await s.payBill(id, [{ method: 'cash', amount: (await s.view(id)).totals.due }]);
    const given = (await s.owner.query(api.marketing.report.givenAway, range))!;
    expect(new Map(given.discounts.rows.map(row => [row.open?.id, row.by]))).toEqual(new Map([[changed, 'cashier@example.com'], [first, 'cashier@example.com'], [old, undefined]]));
    expect(JSON.stringify(given)).not.toContain('lines');
  });

  it('is in the day it was given only', async () => {
    const s = await generous();
    const before = resortTodayIso(NOON - 86_400_000);
    expect(await s.owner.query(api.marketing.report.givenAway, { from: before, to: before })).toMatchObject({
      coupons: { amount: 0 }, discounts: { amount: 0 }, customPrices: { amount: 0 }, refunds: { amount: 0 }, goodwill: { amount: 0 }, villas: { count: 0 },
    });
  });

  it('shows amounts without who or which bill to someone who sees no names, and nothing without Reports', async () => {
    const s = await generous();
    const plain = await s.t.run(ctx => givenAwayOf(ctx, range, false));
    expect(plain.discounts).toEqual({ amount: 400_00, count: 2, rows: [] });
    expect(JSON.stringify(plain)).not.toMatch(/@|STAY-1/);
    for (const who of [s.cashier, s.manager]) await expect(who.query(api.marketing.report.givenAway, range)).rejects.toThrow();
    await expect(s.t.query(api.marketing.report.givenAway, range)).rejects.toThrow();
  });

  it('says so when there is more than one read takes', async () => {
    const s = await generous();
    expect((await s.t.run(ctx => givenAwayOf(ctx, range, true, new ReadBudget(12, 50)))).partial).toBe(true);
    await expect(s.owner.query(api.marketing.report.givenAway, { from: '2026-01-01', to: '2026-12-31' })).rejects.toThrow('92');
  });
});

describe('givenOnLine', () => {
  it('is what the discount limit counts, in two parts', () => {
    for (const line of [
      { unitPrice: 1_000_00, qty: 2 }, { unitPrice: 1_000_00, qty: 2, discount: { type: 'percent' as const, value: 1250 } },
      { unitPrice: 1_000_00, catalogUnitPrice: 1_200_00, qty: 1, priceOverride: { price: 900_00 }, discount: { type: 'amount' as const, value: 50_00 } },
    ]) {
      const { customPrice, discount } = givenOnLine(line);
      expect(customPrice + discount).toBe(manualReduction(line).reductionSatang);
    }
    // Dearer than the list is no gift; a session that pays for a visit isn't one either.
    expect(givenOnLine({ unitPrice: 100, qty: 1, priceOverride: { price: 150 } })).toEqual({ customPrice: 0, discount: 0 });
    expect(givenOnLine({ unitPrice: 100, qty: 1, priceOverride: { price: 0 }, coverage: {} })).toEqual({ customPrice: 0, discount: 0 });
  });
});
