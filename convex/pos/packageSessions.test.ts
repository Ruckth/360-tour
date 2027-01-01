// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from 'vitest';
import { packageDesk } from '../../tests/support/package-desk-fixture';
import { api } from '../_generated/api';
import { sessionsExtended } from '../shared/commerce/returns';
import { resortTodayIso } from '../shared/time';

/**
 * A sold package's sheet draws its sessions one by one and says what can go back in money. Here both are held against the
 * commands themselves: the return that gives the money back, and the edits that extend it or pass it on.
 */

const DAY = 86_400_000;
type Desk = Awaited<ReturnType<typeof packageDesk>>;
type Sold = Awaited<ReturnType<Desk['sellPackage']>>;
type Case = { name: string; sold: Partial<Parameters<Desk['make']>[0]>; keep?: boolean; then?: (s: Desk, sold: Sold, mia: Awaited<ReturnType<Desk['guest']>>) => Promise<unknown>;
  draws: { used: number; paid: number; goodwill: number; returned: number }; back: { sessions: number; amount: number } };
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const end = async (s: Desk, sold: Sold) => s.at((await s.grant(sold.grantId)).expiresAt);
const gift = (s: Desk, sold: Sold, sessions: number) => s.edit(sold.grantId, { kind: 'addGoodwill', input: { sessions } });
const returnOne = (s: Desk, sold: Sold) => s.giveBack(sold.orderId, [{ kind: 'content', lineId: sold.lineId, contentKey: 'part-1', units: 1 }]);
const thirds = (s: Desk) => ({ price: 1_000_00, contents: [{ kind: 'session' as const, units: 3, serviceIds: [s.services.thai], durationMins: [60] }] });

const CASES: Case[] = [
  { name: 'untouched', sold: {}, draws: { used: 0, paid: 5, goodwill: 0, returned: 0 }, back: { sessions: 5, amount: 5_400_00 } },
  { name: 'part-used', sold: {}, then: async (s, sold, mia) => { await s.useOne(sold.grantId, mia); await s.useOne(sold.grantId, mia); },
    draws: { used: 2, paid: 3, goodwill: 0, returned: 0 }, back: { sessions: 3, amount: 3_240_00 } },
  { name: 'with goodwill, which is used first and never refunded', sold: {}, then: async (s, sold, mia) => { await gift(s, sold, 2); await s.useOne(sold.grantId, mia); },
    draws: { used: 1, paid: 5, goodwill: 1, returned: 0 }, back: { sessions: 5, amount: 5_400_00 } },
  { name: 'part-returned and part-used', sold: {}, then: async (s, sold, mia) => { await returnOne(s, sold); await s.useOne(sold.grantId, mia); },
    draws: { used: 1, paid: 3, goodwill: 0, returned: 1 }, back: { sessions: 3, amount: 3_240_00 } },
  { name: 'ended, its money kept', sold: {}, then: async (s, sold, mia) => { await s.useOne(sold.grantId, mia); await gift(s, sold, 1); await end(s, sold); },
    draws: { used: 1, paid: 4, goodwill: 1, returned: 0 }, back: { sessions: 4, amount: 4_320_00 } },
  { name: 'ended, its money gone', sold: {}, keep: false, then: async (s, sold, mia) => { await s.useOne(sold.grantId, mia); await gift(s, sold, 1); await end(s, sold); },
    draws: { used: 1, paid: 4, goodwill: 1, returned: 0 }, back: { sessions: 0, amount: 0 } },
  // Checkout rules give the whole price of a package nobody used back for a week, also after a short one ended.
  { name: 'ended in the week an unused package is refunded in full', sold: { days: 3 }, keep: false, then: end,
    draws: { used: 0, paid: 5, goodwill: 0, returned: 0 }, back: { sessions: 5, amount: 5_400_00 } },
  { name: 'ended in that week, but used once', sold: { days: 3 }, keep: false, then: async (s, sold, mia) => { await s.useOne(sold.grantId, mia); await end(s, sold); },
    draws: { used: 1, paid: 4, goodwill: 0, returned: 0 }, back: { sessions: 0, amount: 0 } },
];

/** The paid sessions and the money a return of the whole package gives back now, from Return items itself. */
async function returned(s: Desk, { orderId, lineId, grantId }: Sold) {
  const gifts = (await s.grant(grantId)).goodwillUnits;
  try {
    const { rows } = await s.owner.query(api.pos.commands.returnItems.preview, await s.selection(orderId, [{ kind: 'cancelPackage', lineId }], 'Yes'));
    const parts = rows.flatMap(row => row.parts).filter(part => part.kind === 'session');
    // Where only the gift is left to take off, the return names no session and no money.
    if (!parts.length) return { sessions: 0, amount: 0 };
    return { sessions: parts.reduce((sum, part) => sum + part.units!, 0) - gifts, amount: parts.reduce((sum, part) => sum + part.amount, 0) };
  } catch (error) {
    expect((error as { data?: { code?: string } }).data?.code).toBe('RETURN_NOTHING_LEFT');
    return { sessions: 0, amount: 0 };
  }
}
const drawn = async (s: Desk, grantId: Sold['grantId']) => {
  const { used, paid, goodwill, returned, refund, state, keepsValue } = (await s.packageSheet(grantId))!;
  return { dots: { used, paid, goodwill, returned }, refund, ended: state === 'expired', keepsValue };
};
const sell = async (s: Desk, { sold: product, keep = true, then }: Omit<Case, 'name' | 'draws' | 'back'>) => {
  const mia = await s.guest('Mia');
  if (!keep) await s.settings({ preserveExpiredPackageValue: false });
  const sold = await s.sellPackage(mia, product);
  await then?.(s, sold, mia);
  return sold;
};

describe('the sessions and the money a package sheet draws', () => {
  it.each(CASES)('$name: what a return would really give back', { timeout: 30_000 }, async ({ draws, back, ...how }) => {
    const s = await packageDesk();
    const sold = await sell(s, how);
    const now = await drawn(s, sold.grantId);
    expect(now.dots).toEqual(draws);
    expect(now.refund).toEqual(back);
    // A gift alone can be taken off with a return too: no money, no paid session.
    expect(await returned(s, sold)).toEqual(back);
  });

  it.each(CASES)('$name: what Extend really leaves', { timeout: 30_000 }, async ({ draws, back, ...how }) => {
    const s = await packageDesk();
    const sold = await sell(s, how);
    const before = await drawn(s, sold.grantId);
    const next = sessionsExtended({ ...before.dots, ended: before.ended, keepsValue: before.keepsValue });
    await s.edit(sold.grantId, { kind: 'extend', input: { lastDay: resortTodayIso((await s.grant(sold.grantId)).expiresAt + 30 * DAY) } });
    const after = await drawn(s, sold.grantId);
    expect(after.dots).toEqual({ ...draws, ...next });
    // Sessions that come back as a gift lose their money, also what a return would still have given.
    expect(after.refund).toEqual(next.paid ? { sessions: next.paid, amount: back.amount } : { sessions: 0, amount: 0 });
    expect(await returned(s, sold)).toEqual(after.refund);
  });

  it('passes every unused session on, and the same money can still go back', { timeout: 30_000 }, async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia'), noi = await s.guest('Noi');
    const sold = await s.sellPackage(mia, { price: 9_000_00, contents: [
      { kind: 'session', units: 5, serviceIds: [s.services.thai], durationMins: [60] }, { kind: 'session', units: 2, serviceIds: [s.services.oil], durationMins: [60] }] });
    const [thai, oil] = sold.grants;
    await s.useOne(thai, mia);
    await s.edit(oil, { kind: 'addGoodwill', input: { sessions: 1 } });
    const before = [await drawn(s, thai), await drawn(s, oil)];
    const sheet = (await s.packageSheet(thai))!;
    // The other part moves with it: its own sessions and its own money.
    expect(sheet.together).toEqual([{ services: ['Oil massage'], left: 3, paid: 2, goodwill: 1, refund: before[1].refund }]);
    await s.edit(thai, { kind: 'transfer', input: { customerId: noi, consent: 'Yes' } });
    expect([await drawn(s, thai), await drawn(s, oil)]).toEqual(before);
    const { amount } = await s.owner.query(api.pos.commands.returnItems.preview, await s.selection(sold.orderId, [{ kind: 'cancelPackage', lineId: sold.lineId }], 'Yes'));
    expect(amount).toBe(before[0].refund!.amount + before[1].refund!.amount);
  });

  it('adds up to the satang for a price that doesn\'t divide, whatever was used, given back or returned', { timeout: 30_000 }, async () => {
    const s = await packageDesk();
    const mia = await s.guest('Mia');
    const sold = await s.sellPackage(mia, thirds(s));
    const same = async (amount: number) => {
      expect((await drawn(s, sold.grantId)).refund!.amount).toBe(amount);
      expect((await returned(s, sold)).amount).toBe(amount);
    };
    await same(1_000_00);
    expect(await returnOne(s, sold)).toBe(333_33);
    await same(666_67);
    await s.useOne(sold.grantId, mia);
    await same(333_34);
  });

  it('shows no money while a return is open, nor to who can\'t open the receipt', { timeout: 30_000 }, async () => {
    const s = await packageDesk();
    const { grantId, orderId, lineId } = await s.sellPackage(await s.guest('Mia'));
    expect((await s.packageSheet(grantId, s.cashier))!.refund).toEqual({ sessions: 5, amount: 5_400_00 });
    // The next day a cashier can't open this receipt any more.
    s.at(Date.now() + DAY);
    expect(await s.packageSheet(grantId, s.cashier)).toMatchObject({ paid: 5, refund: null });
    expect((await s.packageSheet(grantId, s.manager))!.refund).toEqual({ sessions: 5, amount: 5_400_00 });
    await s.owner.mutation(api.pos.commands.returnItems.authorize, await s.selection(orderId, [{ kind: 'content', lineId, contentKey: 'part-1', units: 1 }]));
    expect(await s.packageSheet(grantId)).toMatchObject({ state: 'held', refund: null });
  });
});
