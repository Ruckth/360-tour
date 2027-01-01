// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from 'vitest';
import { packageDesk } from '../../tests/support/package-desk-fixture';
import { bangkok, NOON } from '../../tests/support/voucher-desk-fixture';
import { api, internal } from '../_generated/api';
import { CUSTOMER_PERMISSIONS } from '../shared/customerPermissions';
import { resortTodayIso } from '../shared/time';
import { grantWorth } from './private/stillOwed';

/** "Still owed" on Packages & vouchers: what guests paid for and haven't used, through the commands staff use. */
const { owed } = api.pos.vouchers;
type Desk = Awaited<ReturnType<typeof packageDesk>>;
type Staff = Desk['owner'];
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const answer = (s: Desk, who: Staff = s.manager) => who.query(owed, { day: resortTodayIso(Date.now()) });
const none = { owed: 0, sold: 0, used: 0, givenBack: 0 };
const nothing = { vouchers: none, sessions: { ...none, count: 0 }, credit: none, goodwill: { amount: 0, sessions: 0 }, kept: 0, more: false };

describe('what a package has left is worth', () => {
  it('adds up to the price to the satang, whatever was used and given back', () => {
    const grant = { paidShare: 1_000_00, total: 3, returnedUnits: 0, usedUnits: [] as number[], paidUnits: 3 };
    expect(grantWorth(grant)).toBe(1_000_00);
    const oneUsed = grantWorth({ ...grant, usedUnits: [3], paidUnits: 2 }), oneBack = grantWorth({ ...grant, returnedUnits: 1, paidUnits: 2 });
    expect([oneUsed, oneBack]).toEqual([666_67, 666_67]);
    expect(grantWorth({ ...grant, returnedUnits: 1, usedUnits: [3], paidUnits: 1 })).toBe(333_34);
    // Sold before uses kept their number, and turned into a gift after its last day.
    expect(grantWorth({ paidShare: 1_000_00, total: 3, returnedUnits: 0, paidUnits: 1 })).toBe(333_33);
    expect(grantWorth({ ...grant, paidUnits: 0 })).toBe(0);
  });
});

describe('still owed', () => {
  it('counts vouchers, sessions and credit apart, with what was sold and used this month', { timeout: 30_000 }, async () => {
    const s = await packageDesk();
    expect(await answer(s)).toEqual(nothing);
    const mia = await s.guest('Mia');
    const { grantId, orderId, lineId } = await s.sellPackage(mia);
    const { voucherId, code } = await s.sell();
    await s.t.run(async ctx => {
      const row = (await ctx.db.query('commerceSettings').first())!;
      await ctx.db.patch(row._id, { saleSwitches: { ...row.saleSwitches, credit: 'everyone' }, revision: row.revision + 1 });
    });
    const topUp = await s.owner.mutation(api.pos.checkoutCredit.addCreditTopUp, { customerId: mia, amount: 600_00 });
    await s.pay(topUp.orderId);
    expect(await answer(s)).toEqual({
      ...nothing, vouchers: { ...none, owed: 1_000_00, sold: 1_000_00 }, sessions: { ...none, owed: 5_400_00, sold: 5_400_00, count: 5 }, credit: { ...none, owed: 600_00, sold: 600_00 },
    });

    // ฿300 of the voucher and one session are used; a gift of either is no debt.
    const bill = await s.bill(300_00);
    await s.enter(bill, code);
    await s.pay(bill, [{ voucherId, paid: 300_00, goodwill: 0 }]);
    await s.useOne(grantId, mia);
    await s.change(voucherId, { kind: 'addGoodwill', input: { amount: 50_00 } });
    await s.edit(grantId, { kind: 'addGoodwill', input: { sessions: 2 } });
    expect(await answer(s)).toMatchObject({
      vouchers: { owed: 700_00, sold: 1_000_00, used: 300_00 }, sessions: { owed: 4_320_00, sold: 5_400_00, used: 1_080_00, count: 4 }, goodwill: { amount: 50_00, sessions: 2 },
    });

    // The rest of the package is refunded: nothing owed, and the month says it went back.
    expect(await s.giveBack(orderId, [{ kind: 'cancelPackage', lineId }])).toBe(4_320_00);
    expect((await answer(s))!.sessions).toEqual({ owed: 0, sold: 5_400_00, used: 1_080_00, givenBack: 4_320_00, count: 0 });
  });

  it('takes off "used" what a refund put back on the voucher', async () => {
    const s = await packageDesk();
    const { voucherId, code } = await s.sell();
    const bill = await s.bill(300_00);
    await s.enter(bill, code);
    await s.pay(bill, [{ voucherId, paid: 300_00, goodwill: 0 }]);
    await s.returnLine(bill, (await s.view(bill)).lines[0]._id);
    expect((await answer(s))!.vouchers).toEqual({ ...none, owed: 1_000_00, sold: 1_000_00 });
  });

  it('starts the month anew at midnight in Bangkok, over the end of a year', async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    s.at(bangkok('2026-12-31T23:59:00'));
    const { grantId } = await s.sellPackage(mia);
    await s.sell();
    expect(await answer(s)).toMatchObject({ vouchers: { sold: 1_000_00 }, sessions: { sold: 5_400_00 } });
    s.at(bangkok('2027-01-01T00:01:00'));
    await s.useOne(grantId, mia);
    expect(await answer(s)).toMatchObject({ vouchers: { owed: 1_000_00, sold: 0 }, sessions: { owed: 4_320_00, sold: 0, used: 1_080_00 } });
  });

  it('drops a voucher after its last day, and says what an ended package still holds', async () => {
    const s = await packageDesk();
    const { templateId } = await s.manager.mutation(api.commerce.vouchers.saveProduct, { name: 'Short', amount: 1_000_00, days: 4, onSale: true });
    await s.sell({ item: { templateId } });
    const stopped = await s.sell({ item: { templateId } });
    await s.sellPackage(await s.guest('Mia'), { days: 4 });
    // Stopped, its value never left: a new code brings it back.
    await s.change(stopped.voucherId, { kind: 'disable', input: {} });
    s.at(bangkok('2026-12-31T23:59:00'));
    expect(await answer(s)).toMatchObject({ vouchers: { owed: 2_000_00 }, sessions: { owed: 5_400_00 }, kept: 0 });
    s.at(bangkok('2027-01-01T00:00:00'));
    const after = { ...nothing, kept: 5_400_00 };
    expect(await answer(s)).toEqual(after);
    await s.t.mutation(internal.pos.vouchers.expireVouchers, {});
    expect(await answer(s)).toEqual(after);
  });

  it('keeps nothing of a package sold under terms that end with it', async () => {
    const s = await packageDesk();
    await s.settings({ preserveExpiredPackageValue: false });
    await s.sellPackage(await s.guest('Mia'), { days: 4 });
    s.at(NOON + 10 * 86_400_000);
    expect(await answer(s)).toEqual(nothing);
  });

  it('counts only the branches a person works at, and all of them for the owner', async () => {
    const s = await packageDesk();
    await s.sell({ branchId: s.branches.town });
    await s.sell();
    expect((await answer(s))!.vouchers).toEqual({ ...none, owed: 1_000_00, sold: 1_000_00 });
    expect((await answer(s, s.owner))!.vouchers).toEqual({ ...none, owed: 2_000_00, sold: 2_000_00 });
  });

  it('refuses who can\'t see amounts of every guest: a cashier, and a manager with bookings or today\'s guests only', async () => {
    const s = await packageDesk();
    await s.sell();
    await expect(answer(s, s.cashier)).rejects.toThrow();
    const list = (customerAccess: typeof CUSTOMER_PERMISSIONS[number][]) => s.t.run(async ctx => {
      const grant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'manager@example.com')).unique())!;
      await ctx.db.patch(grant._id, { customerAccess });
    });
    await list(['book']);
    expect(await answer(s)).toBeNull();
    await list(CUSTOMER_PERMISSIONS.filter(key => key !== 'openAll'));
    expect(await answer(s)).toBeNull();
  });

  it('counts every package that still runs or is paused, however many were sold and used up since', async () => {
    const s = await packageDesk(), mia = await s.guest('Mia');
    const paused = await s.sellPackage(mia, { days: 4 });
    await s.edit(paused.grantId, { kind: 'pause', input: {} });
    await s.sellPackage(mia, { days: 300 });
    await s.t.run(async ctx => {
      const sold = (await ctx.db.get(paused.grantId))!, row = { ...sold, _id: undefined, _creationTime: undefined, pause: undefined, used: sold.total, paidUnits: 0 };
      for (let index = 0; index < 1_990; index++) await ctx.db.insert('sessionGrants', { ...row, expiresAt: NOON - 86_400_000 });
      for (let index = 0; index < 1_990; index++) await ctx.db.insert('sessionGrants', { ...row, expiresAt: NOON + 200 * 86_400_000 });
    });
    s.at(NOON + 10 * 86_400_000);
    expect(await answer(s)).toMatchObject({ more: false, sessions: { owed: 10_800_00, count: 10 } });
  });

  it('says "at least" once there is more than one answer reads', async () => {
    const s = await packageDesk();
    const { voucherId } = await s.sell();
    await s.t.run(async ctx => {
      const { faceValue, goodwillBalance, issuedExpiresAt, effectiveExpiresAt, status, branchId, source, revision, settingsRevision, terms } = (await ctx.db.get(voucherId))!;
      const row = { faceValue, goodwillBalance, issuedExpiresAt, effectiveExpiresAt, status, branchId, source, revision, settingsRevision, terms, paidBalance: 1_00 };
      for (let index = 0; index < 2_000; index++) await ctx.db.insert('vouchers', row);
    });
    expect(await answer(s)).toMatchObject({ more: true, vouchers: { sold: 1_000_00 } });
  });
});
