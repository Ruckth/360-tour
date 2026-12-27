// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { omit } from 'convex-helpers';
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { countDb } from '../tests/support/count-reads';
import { insertRow } from '../tests/support/schema-rows';
import { api, internal } from './_generated/api';
import type { Id, TableNames } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import { watchReportSources } from './auth/private/reportSources';
import { MAX_BATCH_DELETE } from './bookings/private/stays';
import { readMarketingReport } from './marketing/reportRead';
import schema from './schema';
import { insertFixture } from './testing/completeFixture.test-support';
import { NOON, visitWorld } from './testing/customerVisit.test-support';
import { expectStoredRows } from './testing/reportCompare.test-support';
import { makeWaiting, reportsOn } from './testing/reports.test-support';
import { REPORT_RULES, REPORT_TABLES, REPORT_TABLE_NAMES } from './shared/reportSources';

const modules = import.meta.glob('./**/*.ts');
const DAY = 86_400_000, reports = internal.marketing.reportRows;
let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOON }); vi.stubEnv('STAFF_PAY_ENABLED', 'true'); errors = vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const at = { currency: 'THB', effectiveAt: NOON, recordedAt: NOON, status: 'recorded', method: 'cash' };
/** A paid bill of one item, a paid stay and a paid visit, written by hand. */
const bill = async (ctx: MutationCtx, amount = 500, more: Record<string, unknown> = {}) => {
  const orderId = await insertRow(ctx, 'orders', { status: 'paid', currency: 'THB', total: amount, paidAt: NOON, paymentEffectiveAt: NOON, orderNumber: 7, ...more });
  const lineId = await insertRow(ctx, 'orderLines', { orderId, kind: 'product', name: 'Oil', unitPrice: amount, qty: 1, currency: 'THB' });
  await insertRow(ctx, 'orderPayments', { orderId, amount, createdAt: NOON });
  return { orderId, lineId };
};
const stay = async (ctx: MutationCtx, amount = 900, more: Record<string, unknown> = {}) => {
  const bookingId = await insertRow(ctx, 'bookings', { guestName: 'Guest', status: 'confirmed', currency: 'THB', total: amount, amountPaid: amount, createdAt: NOON, confirmationCode: 'STAY', ...more });
  if (amount) await insertRow(ctx, 'bookingPayments', { bookingId, amount, origin: 'manual', ...at });
  return bookingId;
};
const world = async (limits?: Parameters<typeof visitWorld>[1]) => { const made = await visitWorld(modules, limits); await reportsOn(made.t); return made; };
type World = Awaited<ReturnType<typeof world>>;
const all = <T extends TableNames>(t: World['t'], table: T) => t.run(ctx => ctx.db.query(table).collect());
/** What one mutation writes through the wrapper, counted, before and after its rows are made. */
const counted = (t: World['t'], write: (db: MutationCtx['db']) => Promise<unknown>) => t.withIdentity({}).run(async ctx => {
  const { db, stats } = countDb(ctx.db), watched = watchReportSources({ ...ctx, db } as MutationCtx);
  await write(watched.db);
  return { ranges: stats.ranges, writes: stats.writes };
});
const report = (t: World['t']) => t.run(ctx => readMarketingReport(ctx, { from: '2026-11-10', to: '2026-11-10', basis: 'cash' }));

describe('what a write costs', () => {
  it('reads nothing extra for a table or a field the reports don’t use, nor where the row says whose it is', async () => {
    const { t, customerId } = await world();
    const { orderId, lineId, bookingId } = await t.run(async ctx => ({ ...await bill(ctx), bookingId: await stay(ctx) }));
    expect(await counted(t, db => db.patch(customerId, { name: 'Someone' }))).toEqual({ ranges: 0, writes: 1 });
    expect(await counted(t, db => db.patch(bookingId, { adminNotes: 'Late' }))).toEqual({ ranges: 0, writes: 1 });
    expect(await counted(t, db => db.patch(bookingId, { guestName: 'Someone' }))).toEqual({ ranges: 0, writes: 1 });
    expect(await counted(t, db => db.patch(lineId, { unitPrice: 600 }))).toEqual({ ranges: 0, writes: 1 });
    expect(await counted(t, db => db.insert('orderPayments', { orderId, method: 'cash', amount: 5, idempotencyKey: 'x', createdBy: 'x', createdAt: NOON }))).toEqual({ ranges: 0, writes: 1 });
    // Only a row that may leave its owner, or goes, is read first.
    expect(await counted(t, db => db.patch(lineId, { orderId }))).toEqual({ ranges: 1, writes: 1 });
    expect(await counted(t, db => db.delete(lineId))).toEqual({ ranges: 1, writes: 1 });
  });

  it('makes nothing for a bill nobody paid yet, however often it changes', async () => {
    const { t, owner } = await world();
    const make = vi.fn();
    const { orderId, lineId } = await owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Water', price: 500 } });
    await t.withIdentity({}).run(async ctx => {
      const { db, remake } = watchReportSources({ ...ctx, runMutation: make } as unknown as MutationCtx);
      await db.patch(lineId, { qty: 2 });
      await db.patch(orderId, { due: 1000 });
      await remake();
    });
    expect(make).not.toHaveBeenCalled();
    expect(await all(t, 'reportSales')).toEqual([]);
  });

  it('knows every table and index the rows are made from', async () => {
    // What makes the rows may read the watched tables only, and the rows themselves.
    const { t } = await world();
    const ids = await t.run(async ctx => ({ ...await bill(ctx, 500, { bookingId: await stay(ctx) }) }));
    const read = await t.withIdentity({}).run(async ctx => {
      const tables = new Set<string>(), all = Object.keys(schema.tables) as TableNames[];
      const db = new Proxy(ctx.db, { get(target, name, self) {
        const value = Reflect.get(target, name, self);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          if (name === 'query') tables.add(args[0] as string);
          if (name === 'get') tables.add(all.find(table => target.normalizeId(table, args[0] as string))!);
          return value.apply(target, args);
        };
      } });
      const { billRows, stayRows } = await import('./marketing/private/saleRows');
      const made = await billRows({ ...ctx, db }, ids.orderId);
      expect(made.sales).toHaveLength(1);
      await stayRows({ ...ctx, db }, (await ctx.db.get(ids.orderId))!.bookingId!);
      return [...tables];
    });
    expect(read.filter(table => !(REPORT_TABLE_NAMES as string[]).includes(table))).toEqual([]);
    for (const table of REPORT_TABLE_NAMES) for (const owner of REPORT_TABLES[table].owners) expect(REPORT_TABLES[table].fields).toContain(owner);
  });
});

describe('a change is followed', () => {
  it('to both bills when a row moves, and through a rule and its line to the bill', async () => {
    const { t, staffId } = await world();
    const [one, two] = await t.run(async ctx => [await bill(ctx, 500), await bill(ctx, 700)]);
    await t.run(ctx => ctx.db.patch(one.lineId, { orderId: two.orderId }));
    await expectStoredRows(t, 'moved line');
    expect((await all(t, 'commissionGaps')).map(gap => gap.orderId)).toEqual([two.orderId, two.orderId]);
    const { lineId, ruleId } = await t.run(async ctx => {
      const { orderId } = await bill(ctx, 300), lineId = await insertRow(ctx, 'orderLines', { orderId, kind: 'service', name: 'Massage', unitPrice: 300, qty: 1, currency: 'THB' });
      return { lineId, ruleId: await insertRow(ctx, 'commissionSourceRules', { sourceKey: `line:${lineId}`, shares: [{ staffId, bps: 10000 }] }) };
    });
    expect((await all(t, 'commissionGaps')).map(gap => gap.lineId)).not.toContain(lineId);
    await t.run(ctx => ctx.db.patch(ruleId, { shares: undefined }));
    expect((await all(t, 'commissionGaps')).map(gap => gap.lineId)).toContain(lineId);
  });

  it('to the visit whose money a bill gave back, when that bill goes', async () => {
    const { t } = await world();
    const { orderId, appointmentId } = await t.run(async ctx => {
      const { orderId } = await bill(ctx), appointmentId = await insertRow(ctx, 'appointments', { guestName: 'Guest', currency: 'THB', amountPaid: 700 });
      await insertRow(ctx, 'appointmentPayments', { appointmentId, amount: 700, ...at });
      await insertRow(ctx, 'appointmentRefunds', { appointmentId, orderId, amount: 200, ...at, status: undefined });
      return { orderId, appointmentId };
    });
    const refunds = async () => Object.fromEntries((await all(t, 'reportSales')).map(row => [row.sourceId, row.sale?.refunded]));
    expect(await refunds()).toEqual({ [orderId]: 200, [appointmentId]: 0 });
    await t.run(ctx => ctx.db.delete(orderId));
    expect(await refunds()).toEqual({ [appointmentId]: 200 });
  });

  it('to everything on a stay that changes villa or goes', async () => {
    const { t, propertyId } = await world();
    const { bookingId, second } = await t.run(async ctx => {
      const bookingId = await stay(ctx, 900, { propertyId });
      await bill(ctx, 500, { bookingId });
      const appointmentId = await insertRow(ctx, 'appointments', { guestName: 'Guest', bookingId, currency: 'THB', amountPaid: 700 });
      await insertRow(ctx, 'appointmentPayments', { appointmentId, amount: 700, ...at });
      const villa = omit((await ctx.db.get(propertyId))!, ['_id', '_creationTime']);
      return { bookingId, second: await ctx.db.insert('properties', { ...villa, slug: 'garden' }) };
    });
    const villas = async () => (await all(t, 'reportSales')).map(row => row.sale?.propertyId);
    expect(await villas()).toEqual([propertyId, propertyId, propertyId]);
    await t.run(ctx => ctx.db.patch(bookingId, { propertyId: second }));
    expect(await villas()).toEqual([second, second, second]);
    await t.run(ctx => ctx.db.delete(bookingId));
    expect(await villas()).toEqual([undefined, undefined]);
    await expectStoredRows(t, 'gone');
  });

  it('by a job when more than three sales change at once, and the report says they are being updated', async () => {
    const { t } = await world();
    const raw = t.withIdentity({});
    await raw.run(async ctx => {
      const { db, remake } = watchReportSources(ctx as MutationCtx);
      for (let index = 0; index < 60; index++) await bill({ ...ctx, db } as MutationCtx, 100 + index);
      await remake();
    });
    expect(await raw.run(ctx => ctx.db.query('reportSales').collect())).toEqual([]);
    const { reportHealth } = await import('./marketing/model');
    expect(await raw.run(ctx => reportHealth(ctx, 'marketing', true))).toMatchObject({ ready: true, updating: 60, late: [] });
    await makeWaiting(t);
    expect(await raw.run(ctx => reportHealth(ctx, 'marketing', true))).toMatchObject({ updating: 0 });
    await expectStoredRows(t, 'after the job');
    expect((await report(t)).sales).toHaveLength(60);
  });
});

describe('when rows can’t be made', () => {
  it('keeps the money, names the sale to people who may see it, and clears the name once it is right', async () => {
    const { t, owner } = await world();
    // Money on a stay with no payment row: the report can't say which day it belongs to.
    const bookingId = await t.run(ctx => insertRow(ctx, 'bookings', { guestName: 'Someone Private', status: 'confirmed', currency: 'THB', amountPaid: 900, createdAt: NOON, confirmationCode: 'STAY9' }));
    expect((await t.run(ctx => ctx.db.get(bookingId)))?.amountPaid).toBe(900);
    expect(await all(t, 'reportGaps')).toMatchObject([{ failed: bookingId }]);
    const read = () => owner.query(api.marketing.report.getReport, { from: '2026-11-10', to: '2026-11-10', basis: 'cash' });
    expect((await read()).health).toMatchObject({ ready: true, late: [{ title: 'Stay STAY9' }] });
    // The log names no guest.
    expect(errors.mock.calls.length).toBeGreaterThan(0);
    expect(JSON.stringify(errors.mock.calls)).not.toContain('Private');
    await t.run(ctx => insertRow(ctx, 'bookingPayments', { bookingId, amount: 900, origin: 'manual', ...at }));
    expect((await read()).health.late).toEqual([]);
    expect((await read()).sales).toMatchObject([{ collected: 900 }]);
  });

  it('counts every one, names twenty, and tells Month about the bills among many failed stays', async () => {
    const { t } = await world();
    await t.withIdentity({}).run(async ctx => {
      for (let index = 0; index < 30; index++) await ctx.db.insert('reportGaps', { failed: await stay(ctx, 0) });
      for (let index = 0; index < 3; index++) await ctx.db.insert('reportGaps', { failed: (await bill(ctx, 500, { orderNumber: 40 + index })).orderId });
    });
    const { reportHealth } = await import('./marketing/model');
    const [marketing, month] = await t.run(ctx => Promise.all([reportHealth(ctx, 'marketing', true), reportHealth(ctx, 'missingSeller', true)]));
    expect(marketing.late).toHaveLength(33);
    expect(marketing.late.filter(sale => sale.title)).toHaveLength(20);
    // A failed stay changes nothing on Month, so it is not named there.
    expect(month.late.map(sale => sale.title)).toEqual(['Order #40', 'Order #41', 'Order #42']);
  });

  it('never stops the write, even when the transaction has little room left', async () => {
    // A mutation that has used nearly all it may read: the rows wait for the job instead.
    const { t } = await world({ databaseQueries: 400, documentsRead: 3000, bytesRead: 1 << 24 });
    const bookingId = await t.run(ctx => stay(ctx));
    const raw = t.withIdentity({});
    await raw.run(async ctx => {
      const { db, remake } = watchReportSources(ctx as MutationCtx);
      for (let index = 0; index < 330; index++) await ctx.db.get(bookingId);
      await db.patch(bookingId, { guestName: 'Renamed' });
      await remake();
    });
    expect(await raw.run(ctx => ctx.db.get(bookingId))).toMatchObject({ guestName: 'Renamed' });
    expect((await raw.run(ctx => ctx.db.query('reportGaps').collect()))).toMatchObject([{ waiting: [{ id: bookingId }] }]);
    await makeWaiting(t);
    await expectStoredRows(t, 'afterwards');
  });

  it('calls nothing at all with the last reads, because running out while a nested function loads can’t be caught', async () => {
    const { t } = await world({ databaseQueries: 400, documentsRead: 3000, bytesRead: 1 << 24 });
    const bookingId = await t.run(ctx => stay(ctx)), nested = vi.fn();
    await t.withIdentity({}).run(async ctx => {
      const { db, remake } = watchReportSources({ ...ctx, runMutation: nested } as unknown as MutationCtx);
      for (let index = 0; index < 370; index++) await ctx.db.get(bookingId);
      await db.patch(bookingId, { guestName: 'Renamed' });
      await remake();
    });
    expect(nested).not.toHaveBeenCalled();
    expect(errors).toHaveBeenCalledWith('Reports: rows not put off', 'Error');
    expect(await t.withIdentity({}).run(ctx => ctx.db.get(bookingId))).toMatchObject({ guestName: 'Renamed' });
  });

  it('gives the nested mutation only the room beside a reserve, and when that is too little notes the sale for the job', async () => {
    const { t } = await world({ databaseQueries: 1000, documentsRead: 1000, bytesRead: 1 << 24 }), { orderId } = await t.run(ctx => bill(ctx));
    const given: { documentsRead?: number; databaseQueries?: number }[] = [];
    await t.withIdentity({}).run(async ctx => {
      const nested = ctx.runMutation as (...args: unknown[]) => Promise<unknown>;
      const { db, remake } = watchReportSources({ ...ctx, runMutation: async (...args: unknown[]) => {
        given.push((args[2] as { transactionLimits: object }).transactionLimits);
        // As Convex does when the nested part passes its own limit; the test database has no such limit.
        if (given.length === 1) throw new Error('Too many documents read');
        return nested(...args);
      } } as unknown as MutationCtx);
      for (let index = 0; index < 400; index++) await ctx.db.get(orderId);
      await db.patch(orderId, { orderNumber: 8 });
      await remake();
    });
    expect(given).toMatchObject([{ documentsRead: 1000 - 402 - 200, databaseQueries: 1000 - 401 - 100 }, { documentsRead: 1000 - 402 - 20 }]);
    expect(errors).toHaveBeenCalledWith('Reports: rows not made', 'Error');
    const raw = t.withIdentity({});
    expect(await raw.run(ctx => ctx.db.get(orderId))).toMatchObject({ orderNumber: 8 });
    expect(await raw.run(ctx => ctx.db.query('reportGaps').collect())).toMatchObject([{ waiting: [{ id: orderId }] }]);
    await makeWaiting(t);
    await expectStoredRows(t, 'afterwards');
  });
});

describe('the largest bulk edits, within Convex’s own limits', () => {
  it(`deletes ${MAX_BATCH_DELETE} stays at once`, async () => {
    const { t, owner, propertyId } = await world(true);
    const ids: Id<'bookings'>[] = [];
    await t.withIdentity({}).run(async ctx => { for (let index = 0; index < MAX_BATCH_DELETE; index++) ids.push(await insertFixture(ctx as MutationCtx, 'bookings', {
      propertyId, guestName: 'Guest', guestPhone: '', checkIn: '2027-01-01', checkOut: '2027-01-02', guests: 1, nights: 1, subtotal: 1, discountAmount: 0, total: 1, currency: 'THB', paymentStatus: 'pending', status: 'cancelled', source: 'admin', createdAt: NOON - 90 * DAY })); });
    expect(await owner.mutation(api.bookings.commands.deleteBookings.deleteBookings, { bookingIds: ids })).toMatchObject({ deleted: MAX_BATCH_DELETE });
    await makeWaiting(t);
    await expectStoredRows(t, 'deleted');
    expect(await all(t, 'reportGaps')).toEqual([]);
  });

  it('writes 1,500 sales in one mutation, more names than one row holds', async () => {
    const { t } = await world(true), raw = t.withIdentity({});
    await raw.run(async ctx => {
      const { db, remake } = watchReportSources(ctx as MutationCtx);
      for (let index = 0; index < 1500; index++) await db.insert('bookings', { propertyId: (await ctx.db.query('properties').first())!._id, guestName: 'Guest', guestPhone: '', guestPhoneDigits: '', checkIn: '2027-01-01', checkOut: '2027-01-02', guests: 1, nights: 1, subtotal: 1, discountAmount: 0, total: 1, currency: 'THB', paymentStatus: 'pending', status: 'cancelled', source: 'admin', createdAt: NOON, amountPaid: 0, amountRefunded: 0 });
      await remake();
    });
    expect((await raw.run(ctx => ctx.db.query('reportGaps').collect())).map(gap => gap.waiting?.length)).toEqual([1000, 500]);
  });
});

describe('the first fill', () => {
  const old = async (count: number, state?: { rules: number; filledAt: number }) => {
    const made = await visitWorld(modules);
    await made.t.run(async ctx => { for (let index = 0; index < count; index++) { await bill(ctx, 100 + index); await stay(ctx, 200 + index); } if (state) await ctx.db.insert('reportState', state); });
    return made;
  };
  const run = async (t: World['t']) => { for (let round = 0; round < 60; round++) { await new Promise(resolve => { setTimeout(resolve, 0); }); await t.finishInProgressScheduledFunctions(); } };
  const ready = async (t: World['t']) => (await all(t, 'reportState'))[0];

  it('shows no figures before it, starts by itself at night, and ends with every sale', async () => {
    const { t, owner } = await old(40);
    const read = () => owner.query(api.marketing.report.getReport, { from: '2026-11-10', to: '2026-11-10', basis: 'cash' });
    expect(await read()).toMatchObject({ sales: [], events: [], health: { ready: false } });
    await t.mutation(reports.check, {});
    await run(t);
    expect(await ready(t)).toMatchObject({ rules: REPORT_RULES, filledAt: NOON });
    await expectStoredRows(t, 'filled');
    expect((await read()).sales).toHaveLength(80);
    expect((await read()).health).toMatchObject({ ready: true, updating: 0, late: [], fixes: [] });
  });

  it('shows no figures while it is half done', async () => {
    const { t, owner } = await old(40);
    await t.mutation(reports.fill, {});
    // The first page of bills has its rows now; the others and every stay have none.
    expect((await all(t, 'reportSales')).length).toBeGreaterThan(0);
    expect(await ready(t)).not.toHaveProperty('filledAt');
    expect(await owner.query(api.marketing.report.getReport, { from: '2026-11-10', to: '2026-11-10', basis: 'cash' })).toMatchObject({ sales: [], events: [], health: { ready: false } });
    await run(t);
    expect(await ready(t)).toMatchObject({ filledAt: NOON });
  });

  it('starts again for rows of older rules, and hides the figures until it is done', async () => {
    const { t, owner } = await old(2, { rules: REPORT_RULES - 1, filledAt: 1 });
    expect((await owner.query(api.marketing.report.getReport, { from: '2026-11-10', to: '2026-11-10', basis: 'cash' })).health.ready).toBe(false);
    await t.mutation(reports.check, {});
    await run(t);
    expect(await ready(t)).toMatchObject({ rules: REPORT_RULES, filledAt: NOON });
    await expectStoredRows(t, 'filled again');
  });

  it('is started once: a fill under way is left alone, one that stopped half an hour ago is not', async () => {
    const { t } = await old(1);
    const scheduled = async () => (await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())).filter(job => job.name.includes('fill')).length;
    await t.run(ctx => ctx.db.insert('reportState', { rules: REPORT_RULES, fillStartedAt: NOON - 60_000 }));
    await t.mutation(reports.check, {});
    expect(await scheduled()).toBe(0);
    vi.setSystemTime(NOON + 31 * 60_000);
    await t.mutation(reports.check, {});
    expect(await scheduled()).toBe(1);
    await run(t);
  });

  it('names a sale it can’t make and still finishes', async () => {
    const { t, owner } = await old(1);
    await t.run(ctx => insertRow(ctx, 'bookings', { status: 'confirmed', currency: 'THB', amountPaid: 900, createdAt: NOON, confirmationCode: 'ODD1' }));
    await t.mutation(reports.fill, {});
    await run(t);
    expect((await owner.query(api.marketing.report.getReport, { from: '2026-11-10', to: '2026-11-10', basis: 'cash' })).health).toMatchObject({ ready: true, late: [{ title: 'Stay ODD1' }] });
  });
});

describe('the nightly check', () => {
  const night = async (t: World['t']) => {
    await t.mutation(reports.check, {});
    // Its pages wait a minute for what is under way; here they are run at once.
    let next: { step: string; cursor: string | null; since: number; pages: number } | undefined;
    for (let page = 0; page < 200; page++) {
      const jobs = (await t.withIdentity({}).run(ctx => ctx.db.system.query('_scheduled_functions').collect())).filter(job => job.name.includes('check')), args = jobs[jobs.length - 1]!.args[0] as { next: typeof next };
      if (JSON.stringify(args.next) === JSON.stringify(next)) return;
      next = args.next;
      await t.mutation(reports.check, { next: next as never });
    }
  };

  it('puts right what a change past every command left wrong, says so for 30 days with both amounts, and logs no name', async () => {
    const { t, owner } = await world();
    const { bookingId, orderId } = await t.run(async ctx => ({ bookingId: await stay(ctx, 900, { guestName: 'Someone Private' }), ...await bill(ctx) }));
    await t.withIdentity({}).run(async ctx => {
      // As the dashboard would: no builder of ours sees it.
      const payment = (await ctx.db.query('bookingPayments').first())!;
      await ctx.db.patch(payment._id, { amount: 1200 });
      await ctx.db.delete((await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', orderId)).first())!._id);
    });
    await night(t);
    await expectStoredRows(t, 'after the night');
    expect(await all(t, 'reportFixes')).toMatchObject([{ report: 'missingSeller', sourceId: orderId, was: 500, now: 0 }, { report: 'marketing', sourceId: bookingId, was: 900, now: 1200 }]);
    const logged = errors.mock.calls.filter((call: unknown[]) => call[0] === 'Reports: corrected');
    expect(logged).toHaveLength(2);
    expect(JSON.stringify(errors.mock.calls)).not.toContain('Private');
    const read = async () => (await owner.query(api.marketing.report.getReport, { from: '2026-11-10', to: '2026-11-10', basis: 'cash' })).health;
    expect(await read()).toMatchObject({ checkedAt: NOON, fixes: [{ title: 'Stay STAY', was: 900, now: 1200 }] });
    vi.setSystemTime(NOON + 31 * DAY);
    expect((await read()).fixes).toEqual([]);
    await t.mutation(reports.check, {});
    expect(await all(t, 'reportFixes')).toEqual([]);
  });

  it('finds a stored sale whose record is gone, and an old one in its turn', async () => {
    const { t } = await world();
    const old = NOON - 200 * DAY, moved = { ...at, effectiveAt: old, recordedAt: old };
    const { gone, long } = await t.run(async ctx => {
      const long = await insertRow(ctx, 'bookings', { guestName: 'Guest', status: 'confirmed', currency: 'THB', amountPaid: 900, createdAt: old });
      await insertRow(ctx, 'bookingPayments', { bookingId: long, amount: 900, origin: 'manual', ...moved });
      return { gone: await stay(ctx), long };
    });
    await t.withIdentity({}).run(async ctx => { await ctx.db.delete(gone); await ctx.db.patch(long, { guestName: 'Renamed' }); });
    await night(t);
    await expectStoredRows(t, 'after the night');
    expect((await all(t, 'reportSales')).map(row => row.sale?.label)).toEqual(['Renamed']);
  });

  it('goes on through more old records than one page holds, and remembers where it is', async () => {
    const { t } = await world();
    const old = NOON - 200 * DAY;
    const ids = await t.run(async ctx => {
      const made: Id<'bookings'>[] = [];
      for (let index = 0; index < 60; index++) {
        made.push(await insertRow(ctx, 'bookings', { guestName: 'Guest', status: 'confirmed', currency: 'THB', amountPaid: 900, createdAt: old }));
        await insertRow(ctx, 'bookingPayments', { bookingId: made[index]!, amount: 900, origin: 'manual', ...at, effectiveAt: old, recordedAt: old });
      }
      return made;
    });
    await t.withIdentity({}).run(ctx => ctx.db.patch(ids[59]!, { guestName: 'Last one' }));
    // One page a time: a night that ends early goes on from there the next night.
    const step = { step: 'older' as const, cursor: null, since: NOON, pages: 39 };
    for (let page = 0; page < 3; page++) await t.mutation(reports.check, { next: step });
    expect((await all(t, 'reportState'))[0]!.older).toMatchObject({ table: 'bookings', after: expect.any(Number) as number });
    expect((await all(t, 'reportFixes')).length).toBe(0);
    await t.mutation(reports.check, { next: step });
    expect((await all(t, 'reportFixes')).map(fix => fix.sourceId)).toEqual([ids[59]]);
  });

  it('changes and says nothing when everything is right', async () => {
    const { t } = await world();
    await t.run(async ctx => { await stay(ctx); await bill(ctx); });
    const before = await all(t, 'reportSales');
    await night(t);
    expect(await all(t, 'reportSales')).toEqual(before);
    expect(await all(t, 'reportFixes')).toEqual([]);
    expect((await all(t, 'reportState'))[0]!.checkedAt).toBe(NOON);
  });
});

it('shows which sale was put right only to people who may see whose it is', async () => {
  const t = await reportsOn(convexTest(schema, modules));
  await t.run(async ctx => {
    const bookingId = await stay(ctx as MutationCtx);
    await ctx.db.insert('reportFixes', { report: 'marketing', sourceId: bookingId, was: 1, now: 2, at: NOON });
    await insertRow(ctx as MutationCtx, 'marketingGrants', { email: 'marketer@example.com', tokenIdentifier: 'marketer', role: 'marketer' });
  });
  const marketer = t.withIdentity({ emailVerified: true, email: 'marketer@example.com', tokenIdentifier: 'marketer' });
  const { health } = await marketer.query(api.marketing.report.getReport, { from: '2026-11-10', to: '2026-11-10', basis: 'cash' });
  expect(health.fixes).toEqual([{ was: 1, now: 2, at: NOON }]);
});
