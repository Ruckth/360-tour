// @vitest-environment edge-runtime
import { ConvexError } from 'convex/values';
import { afterEach, expect, it, vi } from 'vitest';
import { packageDesk } from '../../tests/support/package-desk-fixture';
import { seededRandom } from '../../tests/support/random';
import { NOON } from '../../tests/support/voucher-desk-fixture';
import { api, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { resortTodayIso } from '../shared/time';
import { expectSameProfit, expectStoredRows } from '../testing/reportCompare.test-support';
import { reportsOn } from '../testing/reports.test-support';
import { sessionBooks } from '../testing/sessionBooks.test-support';

/**
 * Random steps over session packages, with the test's own cash book beside the app's: sold, used, given back, passed on,
 * paused, ended, voided. After every step each session is somewhere (left, used or given back), each ledger adds up, no
 * visit is paid twice, and every satang taken is kept for something sold, still owed on a voucher, or lost. The stored
 * rows of the reports are what the records make now, and every used session earned its share less its VAT.
 */
const DAY = 86_400_000, STEPS = 80;
afterEach(() => { vi.useRealTimers(); });

const reached = new Set<string>(), profit = { before: 0, packages: 0 };
it.each([3, 11, 24, 35])('keeps every session and every satang through random steps (seed %i)', async seed => {
  const { next, int, pick } = seededRandom(seed);
  const s = await packageDesk();
  await reportsOn(s.t);
  const all = <T extends 'sessionGrants' | 'sessionUses' | 'vouchers' | 'voucherEntries' | 'orderLines' | 'orders' | 'appointments' | 'orderReturns'>(table: T) => s.t.run(ctx => ctx.db.query(table).collect()) as Promise<Doc<T>[]>;
  const guests = await Promise.all(['Mia', 'Noi', 'Ton'].map(name => s.guest(name)));
  let now = NOON, cash = 0;
  const paid = new Map<Id<'orders'>, number>(), done = new Set<string>();
  const thai = (units: number) => ({ kind: 'session' as const, units, serviceIds: [s.services.thai], durationMins: [60] });
  // Prices that never divide evenly, a voucher inside, and two kinds of sessions sold together.
  const products = [
    { price: 1_000_00, contents: [thai(3)] },
    { price: 7_777_00, contents: [thai(4), { kind: 'session' as const, units: 3, serviceIds: [s.services.thai, s.services.oil], durationMins: [60] }, { kind: 'voucher' as const, faceValue: 500_00 }] },
    { price: 3_331_00, contents: [thai(2), { kind: 'product' as const, units: 1, variantId: s.robe.small }] },
  ];

  const take = async (orderId: Id<'orders'>, uses: Parameters<typeof s.pay>[1] = []) => {
    const external = (await s.view(orderId)).totals.due - uses.reduce((sum, use) => sum + use.paid + use.goodwill, 0);
    expect(await s.pay(orderId, uses)).toMatchObject({ status: 'settled' });
    paid.set(orderId, external);
    cash += external;
  };
  const change = async (kind: Parameters<typeof s.edit>[1]['kind'], input: object = {}) => {
    const row = pick(await all('sessionGrants'));
    if (row) await s.edit(row._id, { kind, input } as Parameters<typeof s.edit>[1]);
  };
  const money = (row: Doc<'appointments'>, effectiveAt: number) => s.owner.mutation(api.services.commands.markAppointmentPaid.markAppointmentPaid, {
    appointmentId: row._id, expectedRevision: row.revision ?? 0, method: 'cash', effectiveAt, idempotencyKey: `visit-money-${effectiveAt}-${row._id}` });
  const packageRows = async () => (await all('orderLines')).filter(line => line.kind === 'package' && paid.has(line.orderId));
  const day = (days: number) => resortTodayIso(now + days * DAY);

  const steps = {
    sell: async () => {
      const { packageId } = await s.make({ name: `Package ${int(1, 999)}`, days: int(5, 40), ...pick(products) });
      const { orderId } = await s.add(packageId, { customerId: pick(guests) });
      await take(orderId);
    },
    use: async () => {
      const guest = pick(guests), first = await s.visitBill(await s.visit(guest));
      const [offered] = (await s.offered(first.orderId)).visits;
      const option = offered && pick(offered.options.filter(({ problem }) => !problem));
      if (option) await s.use(first.lineId, option.grantId);
      // Another visit on the same bill, with the same package while it has a session for it.
      if (option && next() < 0.4) {
        const second = await s.visitBill(await s.visit(guest), first.orderId);
        if (option.left > 1) await s.use(second.lineId, option.grantId);
      }
      await take(first.orderId);
    },
    giveBackSession: async () => {
      const row = pick((await all('appointments')).filter(visit => visit.coverage));
      if (!row) return;
      const line = (await all('orderLines')).find(item => item.coverage?.useId === row.coverage!.useId)!;
      cash -= await s.giveBack(line.orderId, [{ kind: 'restoreSession', lineId: line._id, useId: row.coverage!.useId }]);
      // Sometimes the guest pays for that same visit instead.
      if (next() < 0.5) await take((await s.visitBill(row._id)).orderId);
    },
    // Finished once it took place; the desk may write it down days later.
    finish: async () => {
      const row = pick((await all('appointments')).filter(visit => visit.status === 'booked' && visit.end < now));
      if (row) await s.owner.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: row._id, status: 'completed', expectedRevision: row.revision ?? 0 });
    },
    // Paid in money after its session went back, some of it days before that and only written down now.
    payInstead: async () => {
      const returned = new Set((await all('orderReturns')).flatMap(row => (row.visitReturns ?? []).map(quote => quote.appointmentId)));
      const row = pick((await all('appointments')).filter(visit => returned.has(visit._id) && !visit.coverage && visit.paymentStatus === 'unpaid'));
      if (row) await money(row, now - int(0, 6) * DAY);
    },
    cancelPackage: async () => {
      const row = pick(await packageRows());
      if (row) cash -= await s.giveBack(row.orderId, [{ kind: 'cancelPackage', lineId: row._id }], 'The holder agreed');
    },
    refundOne: async () => {
      const row = pick(await packageRows());
      if (row) cash -= await s.giveBack(row.orderId, [{ kind: 'content', lineId: row._id, contentKey: 'part-1', units: 1 }], 'The holder agreed');
    },
    useVoucher: async () => {
      const row = pick((await all('vouchers')).filter(voucher => voucher.paidBalance > 0));
      if (!row) return;
      const orderId = await s.bill(int(1, 900_00));
      await s.enter(orderId, await s.codeOf(row._id));
      await take(orderId, [{ voucherId: row._id, paid: Math.min(row.paidBalance, (await s.view(orderId)).totals.due), goodwill: 0 }]);
    },
    // The latest sale: an older one is mostly used, and then a void is refused.
    void: async () => {
      const row = (await packageRows()).pop();
      if (!row) return;
      await s.voidBill(row.orderId);
      cash -= paid.get(row.orderId)!;
      paid.delete(row.orderId);
    },
    passOn: () => change('transfer', { customerId: pick(guests), consent: 'Agreed at the desk' }),
    addGoodwill: () => change('addGoodwill', { sessions: int(1, 2) }),
    removeGoodwill: () => change('removeGoodwill', { sessions: 1 }),
    pause: () => change('pause'),
    resume: () => change('resume'),
    extend: () => change('extend', { lastDay: day(int(1, 60)) }),
    shorten: () => change('shorten', { lastDay: day(int(0, 5)), consent: 'Agreed' }),
    terms: async () => { await s.settings({ preserveExpiredPackageValue: next() < 0.5, packageVatTiming: next() < 0.5 ? 'atSale' : 'atUse' }); },
    time: async () => {
      now += int(1, 9) * DAY + int(0, 86_399) * 1000;
      s.at(now);
      await s.t.mutation(internal.pos.vouchers.expireVouchers, {});
    },
  };

  async function check(step: string) {
    const [grants, uses, vouchers, entries, lines, orders, visits] = await Promise.all([all('sessionGrants'), all('sessionUses'), all('vouchers'), all('voucherEntries'), all('orderLines'), all('orders'), all('appointments')]);
    for (const grant of grants) {
      const own = uses.filter(use => use.grantId === grant._id);
      let last = { paid: 0, goodwill: 0 };
      for (const { before, after } of own) {
        expect(before, `${step}: each entry starts where the last one ended`).toEqual(last);
        expect(Math.min(after.paid, after.goodwill), `${step}: never below zero`).toBeGreaterThanOrEqual(0);
        last = after;
      }
      expect(last, `${step}: the ledger is the balance`).toEqual({ paid: grant.paidUnits, goodwill: grant.goodwillUnits });
      const covered = visits.filter(visit => visit.coverage?.grantId === grant._id);
      expect(covered.length, `${step}: each used session has one visit`).toBe(grant.used);
      const goodwill = own.filter(use => use.kind === 'edit').reduce((sum, use) => sum + use.after.goodwill - use.before.goodwill, 0);
      // Extended after they ended under terms that end them: they came back as goodwill.
      const ended = own.filter(use => use.kind === 'edit').reduce((sum, use) => sum + use.before.paid - use.after.paid, 0);
      // A gift ends with the package: one given back after the last day is gone.
      const goneGifts = own.filter(use => use.kind === 'restore' && use.after.paid + use.after.goodwill === use.before.paid + use.before.goodwill).length;
      const goodwillBack = own.filter(use => use.kind === 'cancel').reduce((sum, use) => sum + use.before.goodwill - use.after.goodwill, 0);
      expect(grant.paidUnits + grant.goodwillUnits + grant.used + grant.returnedUnits, `${step}: every session is left, used or given back`).toBe(grant.total + goodwill - ended - goodwillBack - goneGifts);
    }
    // VAT at each use: what was used and what went back are the shares of those sessions, whatever the order.
    for (const grant of grants) {
      const sold = lines.find(line => line._id === grant.lineId)!.saleSnapshot!.contents.find(part => part.grantId === grant._id)!;
      const paidUses = uses.filter(use => use.grantId === grant._id && use.kind === 'use' && use.bucket === 'paid' && use.activeAppointmentId);
      const counted = paidUses.reduce((sum, use) => sum + lines.find(line => line._id === use.lineId)!.saleSnapshot!.vatBase, 0);
      if (grant.terms.packageVatTiming === 'atSale') { expect(counted, `${step}: no VAT at a use`).toBe(0); continue; }
      expect(sold.vatBase, `${step}: no VAT at the sale`).toBe(0);
      if (grant.returnedUnits !== sold.returnedUnits) continue; // voided
      const restored = uses.filter(use => use.grantId === grant._id && use.kind === 'restore').length;
      // At most about a quarter of the number of sessions, in satang, once for the package (docs/commerce/packages.md).
      const gap = Math.max(1, Math.ceil(grant.total / 4));
      const share = grant.paidShare * (paidUses.length + grant.returnedUnits) / grant.total;
      expect(Math.abs(counted + sold.returnedAmount - share), `${step}: VAT follows the sessions`).toBeLessThanOrEqual(gap);
      // A refund counts from the first session on, also where a later one came back and is the free one: then it can miss.
      if (paidUses.length + grant.returnedUnits === grant.total && !(restored && grant.returnedUnits)) expect(counted + sold.returnedAmount, `${step}: to the satang`).toBe(grant.paidShare);
    }
    // A visit is paid once: with a session on a ฿0 row, or with money.
    const live = new Set(orders.filter(order => order.status === 'paid').map(order => order._id));
    for (const visit of visits) if (visit.coverage) expect(visit.amountPaid, `${step}: a session's visit took no money`).toBe(0);
    const kept = lines.filter(line => live.has(line.orderId)).reduce((sum, { saleSnapshot, coverage }) => {
      if (coverage) expect(saleSnapshot!.paidShare, `${step}: a session's row is ฿0`).toBe(0);
      const inVoucher = saleSnapshot!.contents.filter(part => part.voucherId).reduce((total, part) => total + part.paidShare - part.returnedAmount, 0);
      return sum + saleSnapshot!.paidShare - saleSnapshot!.returnedAmount - inVoucher;
    }, 0);
    const owed = vouchers.reduce((sum, row) => sum + row.paidBalance, 0);
    const lost = entries.filter(entry => entry.kind === 'expire').reduce((sum, entry) => sum + entry.before.paid - entry.after.paid, 0);
    expect(kept + owed + lost, `${step}: kept + owed + lost = money taken`).toBe(cash);
  }

  const seen = { before: 0, packages: 0 };
  await steps.sell();
  for (let step = 0; step < STEPS; step++) {
    const name = pick([...Object.keys(steps), 'sell', 'use', 'use', 'use', 'use', 'giveBackSession', 'giveBackSession', 'finish', 'finish', 'finish', 'payInstead', 'payInstead', 'time', 'resume', 'void'] as Array<keyof typeof steps>);
    // A step the package doesn't allow is refused whole: the books stay as they were.
    try { await steps[name](); done.add(name); reached.add(name); } catch (error) { if (!(error instanceof ConvexError)) throw error; }
    await check(`step ${step} ${name}`);
    expect(await expectStoredRows(s.t, `seed ${seed}, step ${step} ${name}`)).toEqual([]);
    await sessionBooks(s.t, `seed ${seed}, step ${step} ${name}`);
    if (step % 20 !== 19) continue;
    const found = await expectSameProfit(s.t, `seed ${seed}, step ${step}`, [{ from: '2026-12-01', to: '2028-12-31' }, { from: '2026-12-01', to: '2027-01-31' }]);
    seen.before += found.before; seen.packages += found.packages;
  }
  expect([...done]).toEqual(expect.arrayContaining(['sell', 'use', 'time', 'giveBackSession', 'cancelPackage']));
  profit.before += seen.before; profit.packages += seen.packages;
}, 180_000);

it('reached every kind of step in the runs above', () => {
  expect([...reached].sort()).toEqual(['addGoodwill', 'cancelPackage', 'extend', 'finish', 'giveBackSession', 'passOn', 'pause', 'payInstead', 'refundOne', 'removeGoodwill', 'resume', 'sell', 'shorten', 'terms', 'time', 'use', 'useVoucher', 'void']);
  // Visits paid in money that carries a day before their session went back, and sessions taken or given back on a delivered visit.
  expect(Math.min(profit.before, profit.packages)).toBeGreaterThan(0);
});
