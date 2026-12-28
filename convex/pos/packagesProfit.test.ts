// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from 'vitest';
import { packageDesk } from '../../tests/support/package-desk-fixture';
import { NOON } from '../../tests/support/voucher-desk-fixture';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { profitLinesOf } from '../marketing/private/profitFacts';
import { readMarketingReport } from '../marketing/reportRead';
import { resortTodayIso } from '../shared/time';
import { expectSameProfit, expectStoredRows } from '../testing/reportCompare.test-support';
import { reportsOn } from '../testing/reports.test-support';
import { sessionBooks } from '../testing/sessionBooks.test-support';

/** What Profitability, Marketing and the papers say about a package after each command staff have for it. */
const DAY = 86_400_000, VISIT_DAY = resortTodayIso(NOON + DAY);
const ALL = { from: '2026-12-01', to: '2027-12-31' };
afterEach(() => { vi.useRealTimers(); });

/** Three massages for ฿1,000, which never divide evenly. */
async function desk(packageVatTiming: 'atSale' | 'atUse', price = 1_000_00) {
  const s = await packageDesk();
  await reportsOn(s.t);
  await s.settings({ packageVatTiming });
  const mia = await s.guest('Mia');
  const sold = await s.sellPackage(mia, { price, contents: [{ kind: 'session', units: 3, serviceIds: [s.services.thai], durationMins: [60] }] });
  const finish = async (id: Id<'appointments'>) => s.owner.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: id, status: 'completed', expectedRevision: (await s.visitRow(id)).revision ?? 0 });
  const restore = async (row: { orderId: Id<'orders'>; lineId: Id<'orderLines'>; appointmentId: Id<'appointments'> }) =>
    s.giveBack(row.orderId, [{ kind: 'restoreSession', lineId: row.lineId, useId: (await s.visitRow(row.appointmentId)).coverage!.useId }]);
  const lines = async (from = ALL.from, to = ALL.to) => (await s.t.run(ctx => profitLinesOf({ ...ctx }, from, to))).lines.map(line => [line.day, line.kind, line.revenue] as const);
  const marketing = async (basis: 'cash' | 'cohort' = 'cash') => {
    const { sales } = await s.t.run(ctx => readMarketingReport({ ...ctx }, { from: ALL.from, to: '2027-02-15', basis }));
    return sales.reduce((sum, sale: { vat?: number; refundedVat?: number }) => sum + (sale.vat ?? 0) - (sale.refundedVat ?? 0), 0);
  };
  const papers = (orderId: Id<'orders'>) => s.t.run(async ctx => (await ctx.db.query('receiptSnapshots').collect()).filter(row => row.orderId === orderId));
  const right = async (where: string) => {
    expect(await expectStoredRows(s.t, where), where).toEqual([]);
    await sessionBooks(s.t, where);
    return await expectSameProfit(s.t, where, [ALL, { from: VISIT_DAY, to: VISIT_DAY }]);
  };
  return { s, mia, ...sold, finish, restore, lines, marketing, papers, right };
}
const sum = (rows: readonly (readonly [string, string, number])[]) => rows.reduce((total, [, , revenue]) => total + revenue, 0);

describe.each(['atSale', 'atUse'] as const)('with VAT %s', timing => {
  it('a delivered visit keeps what it earned through every other change of its package', async () => {
    const d = await desk(timing), { s, grantId } = d;
    const used = await s.useOne(grantId, d.mia);
    s.at(NOON + 2 * DAY);
    await d.finish(used.appointmentId);
    await d.right('used');
    const earned = await d.lines();
    expect(earned).toEqual([[VISIT_DAY, 'Service', 311_52]]);
    const changes = [
      { kind: 'extend', input: { lastDay: '2027-09-01' } }, { kind: 'pause', input: {} }, { kind: 'resume', input: {} }, { kind: 'addGoodwill', input: { sessions: 2 } }, { kind: 'removeGoodwill', input: { sessions: 1 } },
      { kind: 'transfer', input: { customerId: await s.guest('Noi'), consent: 'Yes' } }, { kind: 'shorten', input: { lastDay: '2027-01-20', consent: 'Yes' } },
    ] as const;
    for (const change of changes) {
      await s.edit(grantId, change as Parameters<typeof s.edit>[1]);
      await d.right(change.kind);
      expect(await d.lines(), change.kind).toEqual(earned);
    }
    await s.giveBack(d.orderId, [{ kind: 'content', lineId: d.lineId, contentKey: 'part-1', units: 1 }], 'Noi agreed');
    await d.right('one paid back');
    s.at(NOON + 60 * DAY);
    await d.right('ended');
    await s.giveBack(d.orderId, [{ kind: 'content', lineId: d.lineId, contentKey: 'part-1', units: 1 }], 'Noi agreed');
    await d.right('the rest paid back');
    expect(await d.lines()).toEqual(earned);
  });

  it('used whole, it earned the price less the VAT that Marketing and the papers name', async () => {
    const d = await desk(timing), { s } = d;
    const uses = [];
    // Given back and used again in between: each session still counts once.
    for (let n = 0; n < 3; n++) uses.push(await s.useOne(d.grantId, d.mia));
    s.at(NOON + 2 * DAY);
    for (const use of uses) await d.finish(use.appointmentId);
    await d.restore(uses[0]);
    await d.right('one given back');
    const again = await s.useOne(d.grantId, d.mia);
    s.at(NOON + 4 * DAY);
    await d.finish(again.appointmentId);
    await d.right('and used by another visit');
    const vat = timing === 'atSale' ? 65_42 : 21_81 * 3;
    expect(sum(await d.lines())).toBe(1_000_00 - vat);
    expect([await d.marketing('cash'), await d.marketing('cohort')]).toEqual([vat, vat]);
    const [sale] = await d.papers(d.orderId);
    expect(sale.totals.vat).toBe(timing === 'atSale' ? vat : 0);
  });

  it('partly used and partly paid back, both add up to the price', async () => {
    const d = await desk(timing), { s } = d;
    const first = await s.useOne(d.grantId, d.mia);
    const back = await s.giveBack(d.orderId, [{ kind: 'content', lineId: d.lineId, contentKey: 'part-1', units: 1 }]);
    const last = await s.useOne(d.grantId, d.mia);
    s.at(NOON + 2 * DAY);
    for (const use of [first, last]) await d.finish(use.appointmentId);
    await d.right('used, paid back, used');
    const papers = await d.papers(d.orderId), refund = papers.find(row => row.kind === 'refund')!;
    const vat = timing === 'atSale' ? papers[0].totals.vat - refund.totals.vat : await d.marketing();
    expect(sum(await d.lines()) + vat + back).toBe(1_000_00);
  });

  it('two visits on one bill with something else: each has the VAT of its own', async () => {
    const d = await desk(timing), { s } = d;
    const one = await s.visitBill(await s.visit(d.mia)), two = await s.visitBill(await s.visit(d.mia), one.orderId);
    await s.owner.mutation(api.pos.commands.addItem.addItem, { orderId: one.orderId, item: { kind: 'extra', name: 'Spa oil', price: 99_99 } });
    for (const row of [one, two]) await s.use(row.lineId, d.grantId);
    await s.pay(one.orderId);
    s.at(NOON + 2 * DAY);
    for (const row of [one, two]) await d.finish(row.appointmentId);
    await d.right('two on one bill');
    const [paper] = await d.papers(one.orderId), before = await d.marketing();
    expect(paper.totals.vat).toBe(6_54);
    expect(before).toBe(6_54 + (timing === 'atSale' ? 65_42 : 2 * 21_81));
    await d.restore(two);
    await d.right('one of them given back');
    expect(before - await d.marketing()).toBe(timing === 'atSale' ? 0 : 21_81);
  });

  it('a visit paid with money beside one a package paid for has only the VAT of its own money', async () => {
    const d = await desk(timing, 900_00), { s } = d;
    const covered = await s.visitBill(await s.visit(d.mia)), paid = await s.visitBill(await s.visit(d.mia, s.services.oil), covered.orderId);
    await s.use(covered.lineId, d.grantId);
    await s.pay(covered.orderId);
    s.at(NOON + 2 * DAY);
    for (const row of [covered, paid]) await d.finish(row.appointmentId);
    await d.right('money and a session on one bill');
    const [paper] = await d.papers(covered.orderId);
    expect(paper.totals).toMatchObject({ total: 1_800_00, vat: 117_76 });
    expect((await d.lines()).map(([, , revenue]) => revenue).sort()).toEqual([1_800_00 - 117_76, 280_37].sort());
  });

  it('the sale can be voided once its only session came back, and the visit stays right', async () => {
    const d = await desk(timing), { s } = d;
    const used = await s.useOne(d.grantId, d.mia);
    s.at(NOON + 2 * DAY);
    await d.finish(used.appointmentId);
    await d.restore(used);
    const delivered = await d.lines();
    await s.voidBill(d.orderId);
    await d.right('voided');
    expect(await d.lines()).toEqual(delivered);
    expect(sum(delivered)).toBe(0);
  });

  it.each([['days before the session went back', -3], ['the same moment', 0], ['later', 1]])('money taken instead counts once, dated %s', async (_, days) => {
    const d = await desk(timing), { s } = d;
    const used = await s.useOne(d.grantId, d.mia);
    s.at(NOON + 5 * DAY);
    await d.finish(used.appointmentId);
    await d.restore(used);
    s.at(NOON + 7 * DAY);
    const row = await s.visitRow(used.appointmentId), effectiveAt = NOON + (5 + days) * DAY;
    await s.owner.mutation(api.services.commands.markAppointmentPaid.markAppointmentPaid, { appointmentId: row._id, expectedRevision: row.revision ?? 0, method: 'cash', effectiveAt, idempotencyKey: 'instead-of-session' });
    const found = await d.right('paid instead');
    expect(found.before).toBe(days < 0 ? 1 : 0);
    const day = resortTodayIso(NOON + 5 * DAY);
    expect((await d.lines()).sort()).toEqual([[VISIT_DAY, 'Service', 311_52], [day, 'Refund', -311_52], [resortTodayIso(effectiveAt), 'Settlement', 1_121_50]].sort());
    // Each day opened alone finds the same.
    expect(sum(await d.lines(resortTodayIso(effectiveAt), resortTodayIso(effectiveAt)))).toBe(days === 0 ? 1_121_50 - 311_52 : 1_121_50);
  });

  it('money dated before the visit itself counts on the visit’s day', async () => {
    const d = await desk(timing), { s } = d;
    const used = await s.useOne(d.grantId, d.mia);
    await d.restore(used);
    s.at(NOON + 2 * DAY);
    const row = await s.visitRow(used.appointmentId);
    await s.owner.mutation(api.services.commands.markAppointmentPaid.markAppointmentPaid, { appointmentId: row._id, expectedRevision: row.revision ?? 0, method: 'cash', effectiveAt: NOON - 4 * DAY, idempotencyKey: 'early-money' });
    await d.finish(row._id);
    await d.right('paid early');
    expect(sum(await d.lines(VISIT_DAY, VISIT_DAY))).toBe(1_121_50);
    expect(await d.lines(ALL.from, resortTodayIso(NOON))).toEqual([]);
  });
});

it('a package sold on the bill of a visit that an older one pays for has the VAT its receipt says', async () => {
  const d = await desk('atUse', 900_00), { s } = d;
  await s.settings({ packageVatTiming: 'atSale' });
  const { packageId } = await s.make({ name: 'One', price: 1_800_00, contents: [{ kind: 'session', units: 1, serviceIds: [s.services.thai], durationMins: [60] }] });
  const { orderId, lineId } = await s.add(packageId, { customerId: d.mia });
  const covered = await s.visitBill(await s.visit(d.mia), orderId);
  await s.use(covered.lineId, d.grantId);
  await s.pay(covered.orderId);
  const { contents } = (await s.t.run(ctx => ctx.db.get(lineId)))!.saleSnapshot!;
  const used = await s.useOne(contents[0].grantId!, d.mia);
  s.at(NOON + 2 * DAY);
  await d.finish(used.appointmentId);
  await d.right('sold beside a session');
  expect((await d.papers(covered.orderId))[0].totals.vat).toBe(117_76);
  expect(sum(await d.lines())).toBe(1_800_00 - 117_76);
});
