// @vitest-environment edge-runtime
import { ConvexError } from 'convex/values';
import { afterEach, expect, it, vi } from 'vitest';
import { NOON, voucherDesk } from '../../tests/support/voucher-desk-fixture';
import { api, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { resortTodayIso } from '../shared/time';

/**
 * Random steps over gift vouchers, with the test's own cash book beside the app's. After every step each ledger adds
 * up, and every satang taken is a sale, still owed on a voucher, or lost at a last day. A month that is over keeps its
 * "Expired, unused" whatever happens next.
 */
const DAY = 86_400_000, STEPS = 60;
afterEach(() => { vi.useRealTimers(); });

/** Numbers that repeat for a seed (mulberry32). */
const random = (seed: number) => () => {
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

it.each([11, 24, 42, 52])('keeps every satang through random steps (seed %i)', async seed => {
  const next = random(seed), int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <T,>(items: readonly T[]) => items[Math.floor(next() * items.length)];
  const s = await voucherDesk();
  const all = <T extends 'vouchers' | 'voucherEntries' | 'orderLines' | 'orders'>(table: T) => s.t.run(ctx => ctx.db.query(table).collect()) as Promise<Doc<T>[]>;
  let now = NOON, cash = 0;
  const paid = new Map<Id<'orders'>, number>(), closed = new Map<string, { paid: number; count: number }>(), done = new Set<string>();
  const products = await Promise.all([9, 33].map(async days => (await s.owner.mutation(api.commerce.vouchers.saveProduct, { name: `${days} days`, amount: 1_234_00, days, onSale: true })).templateId));

  const usable = async () => (await all('vouchers')).filter(row => row.status === 'active' && !row.pause && row.effectiveExpiresAt! > now && row.paidBalance + row.goodwillBalance > 0);
  const take = async (orderId: Id<'orders'>, uses: Parameters<typeof s.pay>[1] = []) => {
    const { totals } = await s.view(orderId), external = totals.due - uses.reduce((sum, use) => sum + use.paid + use.goodwill, 0);
    expect(await s.pay(orderId, uses)).toMatchObject({ status: 'settled' });
    paid.set(orderId, external);
    cash += external;
  };
  /** Gives back one row of a paid bill, and what is owed in money for it. */
  const giveBack = async (voucherRow: boolean) => {
    const row = pick((await all('orderLines')).filter(line => paid.has(line.orderId) && (line.kind === 'voucher') === voucherRow && !line.saleSnapshot?.returnedAmount));
    if (!row) return;
    let state = await s.returnLine(row.orderId, row._id, voucherRow);
    for (const [index, { key, amount }] of state.claims.entries()) {
      const at = () => ({ returnId: state.returnId, tillId: s.tillId, operatorRevision: state.operatorRevision, destinationKey: key });
      if (state.claims[index].state === 'owed') state = await s.owner.mutation(api.pos.commands.returnItems.arm, at()) as typeof state;
      state = await s.owner.mutation(api.pos.commands.returnItems.recordPayout, { ...at(), outcome: 'given' }) as typeof state;
      cash -= amount;
    }
  };
  const change = async (kind: Parameters<typeof s.change>[1]['kind'], input: object = {}) => {
    const row = pick(await all('vouchers'));
    if (row) await s.change(row._id, { kind, input } as Parameters<typeof s.change>[1]);
  };
  const day = (days: number) => resortTodayIso(now + days * DAY);

  const steps = {
    sell: async () => {
      const { orderId } = await s.owner.mutation(api.pos.vouchers.addToOrder, { item: next() < 0.7 ? { templateId: pick(products) } : { amount: int(100, 20_000) * 100 } });
      if (next() < 0.4) await s.owner.mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Spa oil', price: int(1, 900_00) } });
      await take(orderId);
    },
    use: async () => {
      const orderId = await s.bill(int(1, 2_000_00));
      let { due } = (await s.view(orderId)).totals;
      const uses = [];
      for (const row of (await usable()).sort(() => next() - 0.5).slice(0, int(1, 2))) {
        await s.enter(orderId, await s.codeOf(row._id));
        const goodwill = Math.min(due, row.goodwillBalance), value = Math.min(due - goodwill, next() < 0.6 ? row.paidBalance : int(0, row.paidBalance));
        if (goodwill + value) uses.push({ voucherId: row._id, paid: value, goodwill });
        due -= goodwill + value;
      }
      await take(orderId, uses);
    },
    returnGoods: () => giveBack(false),
    returnVoucher: () => giveBack(true),
    void: async () => {
      const orderId = pick([...paid.keys()]);
      await s.voidBill(orderId);
      cash -= paid.get(orderId)!;
      paid.delete(orderId);
    },
    addGoodwill: () => change('addGoodwill', { amount: int(1, 50_00) }),
    pause: () => change('pause'),
    resume: () => change('resume'),
    extend: () => change('extend', { lastDay: day(int(1, 40)) }),
    shorten: () => change('shorten', { lastDay: day(int(0, 5)), consent: 'Agreed' }),
    disable: () => change('disable'),
    reissue: () => change('reissue'),
    time: async () => {
      now += int(1, 12) * DAY + int(0, 86_399) * 1000;
      s.at(now);
      if (next() < 0.7) await s.t.mutation(internal.pos.vouchers.expireVouchers, {});
    },
  };

  async function check(step: string) {
    const [vouchers, entries, lines, orders] = await Promise.all([all('vouchers'), all('voucherEntries'), all('orderLines'), all('orders')]);
    for (const { _id, paidBalance, goodwillBalance } of vouchers) {
      let last = { paid: 0, goodwill: 0 };
      for (const { before, after } of entries.filter(entry => entry.voucherId === _id)) {
        expect(before, `${step}: each entry starts where the last one ended`).toEqual(last);
        expect(Math.min(after.paid, after.goodwill), `${step}: never below zero`).toBeGreaterThanOrEqual(0);
        last = after;
      }
      expect(last, `${step}: the ledger is the balance`).toEqual({ paid: paidBalance, goodwill: goodwillBalance });
    }
    const live = new Set(orders.filter(order => order.status === 'paid').map(order => order._id));
    const goods = lines.filter(line => live.has(line.orderId) && line.kind !== 'voucher').reduce((sum, { saleSnapshot }) => sum + saleSnapshot!.paidShare - saleSnapshot!.returnedAmount, 0);
    const owed = vouchers.reduce((sum, row) => sum + row.paidBalance, 0);
    const lost = entries.filter(entry => entry.kind === 'expire').reduce((sum, entry) => sum + entry.before.paid - entry.after.paid, 0);
    expect(goods + owed + lost, `${step}: sold + owed + lost = money taken`).toBe(cash);

    const { lastMonth } = await s.owner.query(api.pos.vouchers.expiredUnused, {}), month = resortTodayIso(now).slice(0, 7);
    if (closed.has(month)) expect(lastMonth, `${step}: a month that is over stays as it was`).toEqual(closed.get(month));
    closed.set(month, lastMonth);
  }

  await steps.sell();
  for (let step = 0; step < STEPS; step++) {
    const name = pick([...Object.keys(steps), 'sell', 'use', 'use', 'use', 'time', 'time'] as Array<keyof typeof steps>);
    // A step the voucher doesn't allow is refused whole: the books stay as they were.
    try { await steps[name](); done.add(name); } catch (error) { if (!(error instanceof ConvexError)) throw error; }
    await check(`step ${step} ${name}`);
  }
  expect([...done]).toEqual(expect.arrayContaining(['sell', 'use', 'time']));
}, 60_000);
