// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from 'vitest';
import { packageDesk } from '../../tests/support/package-desk-fixture';
import { NOON } from '../../tests/support/voucher-desk-fixture';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { resortTodayIso } from '../shared/time';

/** VAT on packages, at the sale (as every resort starts) or when each session is used (rules: docs/commerce/packages.md). */
const DAY = 86_400_000;
type Desk = Awaited<ReturnType<typeof packageDesk>>;
afterEach(() => { vi.useRealTimers(); });

const three = (s: Desk) => ({ price: 1_000_00, contents: [{ kind: 'session' as const, units: 3, serviceIds: [s.services.thai], durationMins: [60] }] });
const line = async (s: Desk, id: Id<'orderLines'>) => (await s.t.run(ctx => ctx.db.get(id)))!;
const vatOf = async (s: Desk, id: Id<'orderLines'>) => (await line(s, id)).saleSnapshot!.vatBase;
const report = (s: Desk, orderId: Id<'orders'>) => s.t.run(async ctx => (await ctx.db.query('reportSales').collect()).filter(row => row.sourceId === orderId));
const papers = (s: Desk, orderId: Id<'orders'>) => s.t.run(async ctx => (await ctx.db.query('receiptSnapshots').collect()).filter(row => row.orderId === orderId));

describe('at the sale', () => {
  it('counts the VAT once, and none when a session is used', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { orderId, lineId, grantId } = await s.sellPackage(mia, three(s));
    const used = await s.useOne(grantId, mia);
    expect([await vatOf(s, lineId), await vatOf(s, used.lineId)]).toEqual([1_000_00, 0]);
    expect(await report(s, orderId)).toMatchObject([{ sale: { vatBase: 1_000_00, vat: 65_42 } }]);
    expect(await report(s, used.orderId)).toEqual([]);
    expect(await papers(s, orderId)).toMatchObject([{ totals: { total: 1_000_00, vatBase: 1_000_00, exempt: 0, vat: 65_42 } }]);
    expect((await papers(s, orderId))[0].lines[0]).not.toHaveProperty('vatLater');
    expect((await papers(s, used.orderId))[0].lines[0]).not.toHaveProperty('prepaid');
  });
});

describe('at each use', () => {
  it('counts nothing at the sale and each session\'s share when it is used, to the satang', async () => {
    const s = await packageDesk();
    await s.settings({ packageVatTiming: 'atUse' });
    const mia = await s.guest('Mia');
    const { orderId, lineId, grantId } = await s.sellPackage(mia, three(s));
    // The setting changes back; what was sold keeps its own terms.
    await s.settings({ packageVatTiming: 'atSale' });
    expect(await vatOf(s, lineId)).toBe(0);
    const uses = [await s.useOne(grantId, mia), await s.useOne(grantId, mia), await s.useOne(grantId, mia)];
    const bases = await Promise.all(uses.map(use => vatOf(s, use.lineId)));
    expect(bases).toEqual([333_33, 333_34, 333_33]);
    expect((await report(s, orderId))[0].sale).toMatchObject({ collected: 1_000_00, saleValue: 1_000_00, vatBase: 0, vat: 0 });
    expect((await report(s, uses[0].orderId))[0].sale).toMatchObject({ collected: 0, saleValue: 0, vatBase: 333_33, vat: 21_81 });
    // The bill at the desk is ฿0 and says no VAT; the papers say what counts and when.
    expect((await s.view(uses[0].orderId)).totals).toMatchObject({ total: 0, vat: 0 });
    expect((await papers(s, orderId))[0]).toMatchObject({ totals: { total: 1_000_00, vatBase: 0, vat: 0 }, lines: [{ vatLater: true }] });
    expect((await papers(s, uses[0].orderId))[0]).toMatchObject({ totals: { total: 0, vatBase: 0, exempt: 0, vat: 0 }, lines: [{ prepaid: 333_33, covered: 0 }] });
  });

  it('adds no VAT of the session to what else is paid on the bill', async () => {
    const s = await packageDesk();
    await s.settings({ packageVatTiming: 'atUse' });
    const mia = await s.guest('Mia');
    const { grantId } = await s.sellPackage(mia, three(s));
    const row = await s.visitBill(await s.visit(mia));
    await s.owner.mutation(api.pos.commands.addItem.addItem, { orderId: row.orderId, item: { kind: 'extra', name: 'Spa oil', price: 107_00 } });
    await s.use(row.lineId, grantId);
    await s.pay(row.orderId);
    expect((await s.view(row.orderId)).totals).toMatchObject({ total: 107_00, vat: 7_00 });
    expect((await papers(s, row.orderId))[0].totals).toMatchObject({ total: 107_00, vatBase: 107_00, vat: 7_00 });
    expect((await report(s, row.orderId))[0].sale).toMatchObject({ collected: 107_00, vatBase: 107_00 + 333_33 });
  });

  it('counts no VAT on a goodwill session, nor on a session given back unused', async () => {
    const s = await packageDesk();
    await s.settings({ packageVatTiming: 'atUse' });
    const mia = await s.guest('Mia');
    const { orderId, lineId, grantId } = await s.sellPackage(mia, three(s));
    await s.edit(grantId, { kind: 'addGoodwill', input: { sessions: 1 } });
    expect(await vatOf(s, (await s.useOne(grantId, mia)).lineId)).toBe(0);
    // One used, two paid back, in turn: used and paid back together are the price.
    const back = await s.giveBack(orderId, [{ kind: 'content', lineId, contentKey: 'part-1', units: 1 }]);
    const used = await vatOf(s, (await s.useOne(grantId, mia)).lineId);
    const last = await s.giveBack(orderId, [{ kind: 'content', lineId, contentKey: 'part-1', units: 1 }]);
    expect([back + used + last, used]).toEqual([1_000_00, 333_33]);
    for (const paper of (await papers(s, orderId)).filter(row => row.kind === 'refund')) expect(paper.totals).toMatchObject({ vatBase: 0, vat: 0 });
  });

  it('takes the VAT back with a session given back, on that day, and charges the visit on its own', async () => {
    const s = await packageDesk();
    await s.settings({ packageVatTiming: 'atUse' });
    const mia = await s.guest('Mia');
    const { grantId } = await s.sellPackage(mia, three(s));
    const row = await s.useOne(grantId, mia);
    s.at(NOON + 2 * DAY);
    const { coverage } = await s.visitRow(row.appointmentId);
    await s.giveBack(row.orderId, [{ kind: 'restoreSession', lineId: row.lineId, useId: coverage!.useId }]);
    const day = resortTodayIso(NOON + 2 * DAY);
    const rows = await report(s, row.orderId);
    expect(rows.map(item => item.day)).toEqual([resortTodayIso(NOON), day]);
    expect(rows[1].sale).toMatchObject({ vatBase: 333_33, returnedVat: { base: 0, days: [{ day, amount: 333_33, vat: 21_81 }] } });
    const again = await s.visitBill(row.appointmentId);
    await s.pay(again.orderId);
    expect(await vatOf(s, again.lineId)).toBe(1_200_00);
    // The session is there again, and counts again when it is used.
    expect(await vatOf(s, (await s.useOne(grantId, mia)).lineId)).toBe(333_33);
  });
});

it('gives back the VAT of the part that goes back, whatever else the package holds', async () => {
  for (const [packageVatTiming, sessionsBase] of [['atSale', 5_565_22], ['atUse', 0]] as const) {
    const s = await packageDesk();
    await s.settings({ packageVatTiming });
    // Sessions, a robe and a ฿500 voucher: the voucher never has VAT, the robe always at the sale.
    const { orderId, lineId } = await s.sellPackage(await s.guest('Mia'), { price: 6_900_00, contents: [
      { kind: 'session', units: 5, serviceIds: [s.services.thai], durationMins: [60] }, { kind: 'product', units: 1, variantId: s.robe.small }, { kind: 'voucher', faceValue: 500_00 },
    ] });
    expect(await vatOf(s, lineId)).toBe(sessionsBase + 834_78);
    await s.giveBack(orderId, [{ kind: 'content', lineId, contentKey: 'part-1', units: 5 }]);
    const [, refund] = await papers(s, orderId);
    expect(refund).toMatchObject({ kind: 'refund', totals: { total: 5_565_22, vatBase: sessionsBase, exempt: 5_565_22 - sessionsBase } });
  }
});
