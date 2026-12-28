// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from 'vitest';
import { packageDesk } from '../../tests/support/package-desk-fixture';
import { NOON } from '../../tests/support/voucher-desk-fixture';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { refreshOrderMargins } from '../commerce/private/stockMargins';
import { feeLines } from '../marketing/private/profitRows';
import { lineSource } from '../services/private/pay/ledger';
import { PAY_DEFAULTS, type Group } from '../shared/staffPay/programme';
import { resortTodayIso } from '../shared/time';
import { displayOrderState } from './private/displayView';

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

  it('misses the price by at most a quarter of the sessions, in satang, when others go back than were refunded', { timeout: 30_000 }, async () => {
    const s = await packageDesk();
    await s.settings({ packageVatTiming: 'atUse' });
    const mia = await s.guest('Mia');
    const { orderId, lineId, grantId } = await s.sellPackage(mia, { price: 1_000_00, contents: [{ kind: 'session', units: 12, serviceIds: [s.services.thai], durationMins: [60] }] });
    const rows = [];
    for (let unit = 1; unit <= 12; unit++) rows.push(await s.useOne(grantId, mia));
    // The worst case of twelve: 2, 5, 8 and 11 stay used, the other eight come back, and the refund counts from the first.
    const back = rows.filter((_, index) => index % 3 !== 1);
    for (const row of back) await s.giveBack(row.orderId, [{ kind: 'restoreSession', lineId: row.lineId, useId: (await s.visitRow(row.appointmentId)).coverage!.useId }]);
    const paid = await s.giveBack(orderId, [{ kind: 'content', lineId, contentKey: 'part-1', units: 8 }]);
    const used = await Promise.all(rows.filter(row => !back.includes(row)).map(row => vatOf(s, row.lineId)));
    // The money itself is exact; only what the papers name as counted is 3 satang over.
    expect(paid).toBe(666_67);
    expect(paid + used.reduce((sum, base) => sum + base, 0)).toBe(1_000_03);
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

describe('before payment', () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  const papersOn = async (s: Desk) => {
    for (const name of ['CUSTOMER_VISIT_ENABLED', 'TAX_DOCUMENTS_ENABLED']) vi.stubEnv(name, 'true');
    await s.t.run(async ctx => {
      const branch = (await ctx.db.get(s.branches.main))!;
      await ctx.db.patch(branch._id, { issuer: { ...branch.issuer, legalName: 'Bay Resort Co., Ltd.', address: '9 Bay Road', taxId: '0105561000003' } });
    });
  };
  const invoice = async (s: Desk, customerId: Id<'customers'>, orderId: Id<'orders'>) => {
    const sent = await s.owner.mutation(api.pos.taxDocuments.issue, {
      customerId, buyer: { person: { name: 'Mali Example', address: '2 Hill Road' } }, language: 'both', operationKey: `invoice-${orderId}`,
      paper: { kind: 'invoice', source: { orderId }, expectedRevision: (await s.view(orderId)).order.revision, dueDate: resortTodayIso() },
    });
    expect(sent).toBeTruthy();
    return (await s.t.run(ctx => ctx.db.query('taxDocuments').order('desc').first()))!;
  };
  const display = (s: Desk, orderId: Id<'orders'>) => s.t.run(async ctx => {
    // A till whose Checkout is open on this bill.
    const lease = await ctx.db.query('displayDriverLeases').withIndex('by_tillId', q => q.eq('tillId', s.tillId)).unique();
    if (!lease) await ctx.db.insert('displayDriverLeases', { tillId: s.tillId, leaseId: 'lease', expiresAt: NOON + DAY });
    return await displayOrderState(ctx, { ...(await ctx.db.get(s.tillId))!, orderId, leaseId: lease?.leaseId ?? 'lease' });
  });
  type Contents = NonNullable<Parameters<Desk['make']>[0]>['contents'];

  it('names one VAT on the open bill, the guest\'s display, an invoice and the receipt', { timeout: 60_000 }, async () => {
    for (const packageVatTiming of ['atSale', 'atUse'] as const) for (const packageSplit of ['voucherFaceValue', 'normalPrice'] as const) {
      const s = await packageDesk();
      await papersOn(s);
      await s.settings({ packageVatTiming, packageSplit });
      const mia = await s.guest('Mia');
      const session = { kind: 'session' as const, units: 5, serviceIds: [s.services.thai], durationMins: [60] };
      const robe = { kind: 'product' as const, units: 1, variantId: s.robe.small }, gift = { kind: 'voucher' as const, faceValue: 500_00 };
      const choice = { kind: 'chooseProduct' as const, units: 1, productId: s.robe.productId };
      for (const [index, [contents, off, exempt]] of ([
        [[session], 0, false], [[session, robe, gift], 0, false], [[session, robe, gift], 333_00, false], [[session, robe, gift], 0, true],
        // Its price is a range: the package names its own worth of one session.
        [[{ ...session, referenceUnitPrice: 1_500_00 }, choice], 0, false],
      ] as [Contents, number, boolean][]).entries()) {
        await s.t.run(ctx => ctx.db.patch(s.robe.productId, { vatProfile: exempt ? 'exempt' : 'standard' }));
        const { packageId } = await s.make({ name: `Mix ${index}`, price: 6_900_00, contents });
        const { orderId, lineId } = await s.add(packageId, { customerId: mia, choices: contents!.some(part => part.kind === 'chooseProduct') ? [{ contentKey: 'part-2', variantId: s.robe.large }] : [] });
        if (off) await s.owner.mutation(api.pos.commands.updateLine.updateLine, { lineId, discount: { type: 'amount', value: off } });
        const open = (await s.view(orderId)).totals, shown = await display(s, orderId), asked = await invoice(s, mia, orderId);
        await s.pay(orderId);
        const settled = (await s.view(orderId)).totals, [paper] = await papers(s, orderId);
        const label = `${packageVatTiming} ${packageSplit} ${index}`;
        // `vatBase` is on a paid bill only.
        expect({ ...open, vatBase: paper.totals.vatBase }, label).toEqual(settled);
        expect(open.vatUnknown, label).toBeUndefined();
        expect(shown, label).toMatchObject({ state: 'order', vat: settled.vat });
        expect(asked.totals, label).toEqual(paper.totals);
        expect(asked.lines[0].vatLater, label).toBe(paper.lines[0].vatLater);
        expect(paper.totals.vat, label).toBe(settled.vat);
        if (index === 1 && packageSplit === 'voucherFaceValue') expect(settled.vat).toBe(packageVatTiming === 'atSale' ? 418_69 : 54_61);
      }
    }
  });

  it('says the VAT isn\'t known while the package can\'t be paid as it is, and makes no invoice of it', async () => {
    const s = await packageDesk();
    await papersOn(s);
    const mia = await s.guest('Mia');
    const { packageId } = await s.make();
    const { orderId } = await s.add(packageId, { customerId: mia });
    // The service has a price range since: nobody said what one session is worth.
    await s.t.run(ctx => ctx.db.patch(s.services.thai, { rangedPrice: { minimum: 1_000_00, maximum: 2_000_00, deposit: 500_00, conditions: 'By oil.' } }));
    expect((await s.view(orderId)).totals).toMatchObject({ vatUnknown: true, vat: 0, total: 5_400_00 });
    expect(await display(s, orderId)).toMatchObject({ state: 'order', vatUnknown: true });
    await expect(invoice(s, mia, orderId)).rejects.toMatchObject({ data: { message: expect.stringContaining("its VAT isn't known") } });
  });
});

describe('what else is worked out without VAT', () => {
  /** Sessions with a robe and a voucher inside, or sessions alone. */
  const kinds = (s: Desk) => [three(s), { price: 3_000_00, contents: [...three(s).contents, { kind: 'product' as const, units: 1, variantId: s.robe.small }, { kind: 'voucher' as const, faceValue: 500_00 }] }];
  it('pays the seller the same whenever the VAT counts, on the open bill and after payment', async () => {
    vi.stubEnv('STAFF_PAY_ENABLED', 'true');
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const { owner } = s;
    await owner.mutation(api.services.intake.setFulfillmentAccount, { staffId: s.therapist, email: 'owner@example.com' });
    const none = { kind: 'none' as const }, group: Group = { id: 'desk', name: 'Desk', overrides: [], rates: { service: none, product: none, session: none, stayAddon: none, package: { kind: 'percent', bps: 5_000 } } };
    await owner.mutation(api.services.pay.programme.save, { expectedVersion: 0, expectedInForce: 0, expectedScheduled: [], programme: { ...PAY_DEFAULTS, groups: [group, ...PAY_DEFAULTS.groups] }, reason: 'Opening rates' });
    await owner.mutation(api.services.pay.plans.set, { staffId: s.therapist, expectedLatestRowId: null, change: { group: { groupId: 'desk' } }, effectiveFrom: '2026-12-01', reason: 'Starting plan' });
    const earned: number[][] = [];
    for (const packageVatTiming of ['atSale', 'atUse'] as const) {
      await s.settings({ packageVatTiming });
      for (const [index, product] of kinds(s).entries()) {
        const { packageId } = await s.make({ ...product, name: `${packageVatTiming} ${index}` });
        const { orderId, lineId } = await s.add(packageId, { customerId: mia });
        const asked = await owner.query(api.services.pay.commission.forOrder, { orderId });
        const open = 'totals' in asked ? asked.totals[0].amount : 0;
        await s.pay(orderId);
        const paid = await s.t.run(async ctx => (await lineSource(ctx, (await ctx.db.get(orderId))!, (await ctx.db.get(lineId))!))!.base);
        // The rate is half of what counts.
        expect(Math.round(paid / 2), `${packageVatTiming} ${index}: open and paid`).toEqual(open);
        (earned[index] ??= []).push(paid);
      }
    }
    expect(earned[0]).toEqual([934_58, 934_58]);
    expect(earned[1][1]).toBe(earned[1][0]);
    vi.unstubAllEnvs();
  });

  it('leaves the VAT of a session out of what a product and a fee on the same bill earned', async () => {
    const s = await packageDesk();
    await s.settings({ packageVatTiming: 'atUse', saleSwitches: { products: 'everyone' } });
    const mia = await s.guest('Mia');
    const { grantId } = await s.sellPackage(mia, three(s));
    // At ฿300.00 beside ฿333.33 a share-out over both is a satang off the ฿19.63 on the receipt.
    await s.t.run(ctx => ctx.db.patch(s.robe.small, { price: 300_00 }));
    const row = await s.visitBill(await s.visit(mia));
    await s.owner.mutation(api.pos.retail.add, { branchId: s.branches.main, orderId: row.orderId, variantId: s.robe.small, quantity: 1, expectedPrice: 300_00, clientKey: 'robe-beside-session' });
    await s.use(row.lineId, grantId);
    await s.pay(row.orderId);
    expect((await papers(s, row.orderId))[0].totals).toMatchObject({ total: 300_00, vat: 19_63 });
    await s.t.run(ctx => refreshOrderMargins(ctx, row.orderId));
    expect(await s.t.run(ctx => ctx.db.query('stockMarginLines').collect())).toMatchObject([{ entries: [{ revenue: 300_00 - 19_63 }] }]);
    const lines = await s.t.run(ctx => ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', row.orderId)).collect());
    const bill = (await s.t.run(ctx => ctx.db.get(row.orderId)))!;
    const fees = lines.map(item => item.coverage ? item : { ...item, fee: { kind: 'no_show' as const, by: 'desk', at: NOON } });
    expect(feeLines(bill, '2026-12-27', fees, [])).toMatchObject([{ line: { kind: 'Fee', revenue: 300_00 - 19_63 } }]);
  });
});
