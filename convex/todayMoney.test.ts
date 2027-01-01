// @vitest-environment edge-runtime
import { afterEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import { moneyDay } from '../tests/support/money-day-fixture';
import { NOON } from '../tests/support/voucher-desk-fixture';
import { moneyByMethod, tenderMoves } from './shared/moneyByMethod';
import { resortTodayIso } from './shared/time';

vi.setConfig({ testTimeout: 60_000 });
afterEach(() => { vi.useRealTimers(); });

const DAY = 86_400_000;
const today = resortTodayIso(NOON);

it('adds up one day of money to what Finance says for it and to the receipts it opens', async () => {
  const s = await moneyDay();
  const money = (await s.owner.query(api.marketing.report.dayMoney, { day: today, receipts: true }))!;
  // 1,000 + 2,000 + 3,000 + 900 + 600 at the till, 1,500 on the other stay. The voided bill and the package session add nothing.
  expect(money.in).toBe(9_000_00);
  expect(money.out).toBe(250_00);
  expect(Object.fromEntries(money.methods.map(sum => [sum.method, [sum.in, sum.out]]))).toEqual({
    cash: [2_000_00, 250_00], card: [2_500_00, 0], transfer: [4_000_00, 0], stripe: [500_00, 0],
  });
  expect(money.receipts!.reduce((sum, row) => sum + row.in, 0)).toBe(money.in);
  expect(money.receipts!.reduce((sum, row) => sum + row.out, 0)).toBe(money.out);
  expect(money.receipts!.map(row => row.kind).sort()).toEqual(['order', 'order', 'order', 'order', 'stay', 'stay']);

  const finance = await s.owner.query(api.marketing.report.getReport, { from: today, to: today, basis: 'cash' });
  const total = (kind: 'payment' | 'refund') => finance.events.filter(event => event.kind === kind && event.day === today).reduce((sum, event) => sum + event.amount, 0);
  expect([money.in, money.out]).toEqual([total('payment'), total('refund')]);

  // Yesterday holds the package's money, once.
  const yesterday = (await s.owner.query(api.marketing.report.dayMoney, { day: resortTodayIso(NOON - DAY) }))!;
  expect([yesterday.in, yesterday.out, yesterday.receipts]).toEqual([5_400_00, 0, undefined]);
});

it('says the same by method in Finance as on Today, a stay paid on a bill included', async () => {
  const s = await moneyDay();
  const byMethod = async (from: string) => {
    const finance = await s.owner.query(api.marketing.report.getReport, { from, to: today, basis: 'cash' });
    return Object.fromEntries(moneyByMethod(tenderMoves(finance.tenderByDay)).map(sum => [sum.method, [sum.in, sum.out]]));
  };
  const day = { cash: [2_000_00, 250_00], card: [2_500_00, 0], transfer: [4_000_00, 0], stripe: [500_00, 0] };
  expect(await byMethod(today)).toEqual(day);
  // With yesterday's package, paid by card.
  expect(await byMethod(resortTodayIso(NOON - DAY))).toEqual({ ...day, card: [7_900_00, 0] });
  // By sale date nothing changes: the stored days stay as they are.
  const marketing = await s.owner.query(api.marketing.report.getReport, { from: today, to: today, basis: 'cohort' });
  expect(marketing.tenderByDay.find(row => row.method === 'order')).toMatchObject({ moneyIn: 600_00 });
});

it('is for those who may see the company money: not for a cashier or a manager without Marketing', async () => {
  const s = await moneyDay();
  for (const who of [s.cashier, s.manager]) await expect(who.query(api.marketing.report.dayMoney, { day: today })).rejects.toThrow();
});
