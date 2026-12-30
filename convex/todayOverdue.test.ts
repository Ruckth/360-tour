// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueryCtx } from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';
import { api } from './_generated/api';
import { listForAdmin } from './bookings/admin';
import { addDaysIso } from './shared/dates';
import { resortDateTime } from './shared/time';
import { visitWorld } from './testing/customerVisit.test-support';

/** Today's read of departures nobody recorded: a month back, newest first, and only after today's guests. */
const reads = vi.hoisted(() => ({ maxRanges: 2000, budgets: [] as { ranges: number }[] }));
vi.mock('./lib/readBudget', async (original) => {
  const real = await original<typeof import('./lib/readBudget')>();
  const known = new WeakMap<object, InstanceType<typeof real.ReadBudget>>();
  return {
    ...real,
    readBudget: (ctx: object) => {
      let budget = known.get(ctx);
      if (!budget) {
        known.set(ctx, budget = new real.ReadBudget(real.READ_BUDGET_DOCUMENTS, reads.maxRanges));
        reads.budgets.push(budget);
      }
      return budget;
    },
  };
});

const modules = import.meta.glob('./**/*.ts');
const TODAY = '2027-01-01';
const ARGS = { from: addDaysIso(TODAY, -7), to: addDaysIso(TODAY, 1), bookingsOnly: true, includeRecordedStays: true };
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: resortDateTime(TODAY, '09:00') }); reads.maxRanges = 2000; reads.budgets.length = 0; });
afterEach(() => { vi.useRealTimers(); });

const copy = <T extends Doc<'bookings'> | Doc<'properties'>>(row: T) => Object.fromEntries(Object.entries(row).filter(([key]) => !key.startsWith('_'))) as Omit<T, '_id' | '_creationTime'>;

/** `villas` villas, each with one unpaid guest staying now and the old stays `old` names by their check-out day. */
async function world(villas: number, old: { checkOut: string; paid?: boolean }[] = []) {
  const w = await visitWorld(modules);
  const model = await w.stay('2026-12-31', '2027-01-03');
  await w.t.run(async ctx => {
    const stay = copy((await ctx.db.get(model))!);
    const firstVilla = (await ctx.db.query('properties').first())!;
    const villa = copy(firstVilla), first = firstVilla._id;
    await ctx.db.delete(model);
    const ids: Id<'properties'>[] = [first];
    for (let i = 1; i < villas; i++) ids.push(await ctx.db.insert('properties', { ...villa, slug: `villa-${i}`, name: `Villa ${i}` }));
    for (const propertyId of ids) {
      await ctx.db.insert('bookings', { ...stay, propertyId, guestName: 'Now' });
      for (const [index, { checkOut, paid }] of old.entries()) await ctx.db.insert('bookings', {
        ...stay, propertyId, guestName: `Old ${checkOut} ${index}`, checkIn: addDaysIso(checkOut, -1), checkOut,
        ...(paid ? { paymentStatus: 'paid' as const, amountPaid: stay.total * 100 } : {}),
      });
    }
  });
  const list = () => w.owner.query(api.bookings.admin.listForAdmin, ARGS);
  return { ...w, list };
}
const many = (count: number, paid = false) => Array.from({ length: count }, (_, index) => ({ checkOut: addDaysIso('2026-12-25', -(index % 20)), paid }));
const old = (rows: { guestName: string }[]) => rows.filter(row => row.guestName !== 'Now').map(row => row.guestName.split(' ')[1]).sort();

describe('departures nobody recorded', () => {
  it('lists what is owed from the last 30 days; older debts are the customer list’s', async () => {
    const s = await world(1, [{ checkOut: '2026-12-01' }, { checkOut: '2026-12-02' }, { checkOut: '2026-12-10', paid: true }, { checkOut: '2026-12-20' }]);
    const data = await s.list();
    expect(old(data.bookings)).toEqual(['2026-12-02', '2026-12-20']);
    expect(data.complete).toBe(true);
  });

  it('says it is partial past 50 of them in one villa', async () => {
    expect((await (await world(1, many(50, true))).list()).complete).toBe(true);
    expect((await (await world(1, many(51, true))).list()).complete).toBe(false);
  });

  it('works out money for the newest 100 only, and says it is partial', async () => {
    const s = await world(3, many(40));
    const data = await s.list();
    const listed = data.bookings.filter(row => row.guestName !== 'Now');
    expect(listed).toHaveLength(100);
    expect(data.complete).toBe(false);
    // Newest first: every stay of the newest days is in, the oldest are left out.
    expect(listed.filter(row => row.checkOut === '2026-12-25')).toHaveLength(6);
    expect(listed.filter(row => row.checkOut === '2026-12-06')).toHaveLength(0);
  });

  it('works out today’s guests’ money first, so a cut list never shows one of them owing nothing', async () => {
    const s = await world(3, many(10));
    reads.maxRanges = 45;
    const data = await s.list();
    expect(data.complete).toBe(false);
    expect(data.bookings.filter(row => row.guestName === 'Now').map(row => row.villaDue)).toEqual([10000, 10000, 10000]);
    expect(data.bookings.filter(row => row.villaDue === 0)).toEqual([]);
  });

  it.each([[5, 0], [5, 10], [5, 50], [30, 0], [30, 10], [30, 50]])('%i villas with %i old stays each stay far inside the read limit', async (villas, count) => {
    const s = await world(villas, many(count));
    const measured = await s.owner.run(async ctx => {
      const invoke: (ctx: QueryCtx, args: typeof ARGS) => Promise<{ bookings: (Doc<'bookings'> & { villaDue: number })[]; complete: boolean }> = Reflect.get(listForAdmin, '_handler');
      const queries = vi.spyOn(ctx.db, 'query');
      reads.budgets.length = 0;
      const data = await invoke(ctx, ARGS);
      const today = data.bookings.filter(row => row.guestName === 'Now');
      return {
        queries: queries.mock.calls.length, ranges: Math.max(...reads.budgets.map(budget => budget.ranges)),
        owing: today.filter(row => row.villaDue > 0).length, listed: data.bookings.length, complete: data.complete,
      };
    });
    if (process.env.SHOW_READS) console.log(villas, count, JSON.stringify(measured));
    expect(measured.owing).toBe(villas);
    expect(measured.listed).toBe(villas + Math.min(villas * count, 100));
    expect(measured.complete).toBe(villas * count <= 100);
    expect(measured.queries).toBeLessThan(800);
    expect(measured.ranges).toBeLessThan(800);
  });
});

