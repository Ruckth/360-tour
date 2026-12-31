// @vitest-environment edge-runtime
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { convexTest } from 'convex-test';
// convex-test counts every get, patch and returned query row the way native Convex does.
import { TransactionMetricsTracker } from 'convex-test/dist/transactionMetrics.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { testTill } from './testing/takePayment.test-support';
import { resortTodayIso } from './shared/time';

/*
 * POS payload and read budget on one realistic till: 40 services, 10 villas, 15 staff, 300 history
 * rows, a 20-row draft and 20 open orders. Each entry records the result's UTF-8 JSON bytes and the
 * documents read (and written, for commands). Ceilings are the observed values + 5%, rounded up:
 * a perf PR lowers its rows here and quotes the before/after summary, shown with
 * `bun run vitest run convex/posPayloadBudget.test.ts --reporter=verbose`.
 * Reads are documents returned (index ranges that return nothing cost 0); `(none)`/`(off)` entries
 * measure only the empty path.
 */
type Cost = { bytes?: number; reads: number; writes?: number };
const CEILINGS: Record<string, Cost> = {
  'getOrder (checkout)': { bytes: 11435, reads: 45 },
  stableCatalog: { bytes: 24339, reads: 70 },
  recentCatalogRanking: { bytes: 388, reads: 3 }, // was 301 reads before the ranking row (#243)
  'forOrder (none)': { bytes: 3, reads: 3 },
  'orderMembership (off)': { bytes: 5, reads: 24 },
  // Each row now carries its first two item names, to tell bills apart (empty here: these drafts have no rows). Was 5012.
  'listOpenOrders (20)': { bytes: 5292, reads: 23 },
  'displays.current': { bytes: 3471, reads: 26 },
  addItem: { reads: 47, writes: 4 },
  updateLine: { reads: 28, writes: 4 },
  startPaymentAttempt: { reads: 47, writes: 3 },
  armPaymentLeg: { reads: 48, writes: 3 },
  recordPaymentLeg: { reads: 5, writes: 2 },
  settlePaymentAttempt: { reads: 54, writes: 29 },
};

const modules = import.meta.glob('./**/*.ts');
const now = Date.parse('2026-11-12T03:00:00Z');
const CLIENT = 'checkout-budget-0001';
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now); });
afterEach(() => { vi.useRealTimers(); });

const observed: Record<string, Cost> = {};
async function measure<T>(label: string, run: () => Promise<T>, payload = true) {
  const reads = vi.spyOn(TransactionMetricsTracker.prototype, 'trackRead');
  const writes = vi.spyOn(TransactionMetricsTracker.prototype, 'trackWrite');
  try {
    const result = await run();
    observed[label] = {
      ...(payload ? { bytes: new TextEncoder().encode(JSON.stringify(result)).length } : {}),
      reads: reads.mock.calls.length,
      ...(payload ? {} : { writes: writes.mock.calls.length }),
    };
    return result;
  } finally { reads.mockRestore(); writes.mockRestore(); }
}

async function seed() {
  const t = convexTest(schema, modules);
  const admin = await asTestOwner(t, { emailVerified: true, email: 'budget@example.com', tokenIdentifier: 'budget' });
  const { serviceIds } = await t.run(async ctx => {
    await seedTestBranch(ctx);
    const staffIds: Id<'staff'>[] = [];
    for (let i = 0; i < 15; i++) {
      staffIds.push(await ctx.db.insert('staff', { name: `Therapist ${i}`, role: 'Therapist', color: '#3b82f6', workingHours: [], breaks: [], status: 'active', createdAt: now, updatedAt: now }));
    }
    const serviceIds: Id<'services'>[] = [];
    for (let i = 0; i < 40; i++) {
      serviceIds.push(await ctx.db.insert('services', {
        slug: `service-${i}`, name: `Signature treatment ${i}`, description: 'A relaxing full-body treatment with warm oil and herbal compress.',
        category: ['Massage', 'Spa', 'Facial', 'Body'][i % 4], durationMin: 60, bufferMin: 15, price: 150000 + i * 1000, currency: 'THB',
        staffIds: staffIds.slice(0, 8), imageUrl: `/services/${i}.jpg`, status: 'active', createdAt: now, updatedAt: now,
      }));
    }
    for (let i = 0; i < 10; i++) {
      await ctx.db.insert('properties', {
        slug: `villa-${i}`, name: `Pool villa ${i}`, tagline: 'Private pool, sea view', description: 'A quiet villa with a private pool.',
        pricePerNight: 900000, currency: 'THB', maxGuests: 4, bedrooms: 2, bathrooms: 2, area: 120, images: [`/villas/${i}.jpg`],
        amenities: ['pool', 'wifi'], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
      });
    }
    // 300 history rows on 30 paid orders, newest last.
    for (let o = 0; o < 30; o++) {
      const orderId = await ctx.db.insert('orders', {
        status: 'paid', orderNumber: 1000 + o, receiptNumber: 1000 + o, currency: 'THB', itemCount: 10, hasItems: true, total: 1500000,
        due: 0, revision: 2, createdBy: 'budget@example.com', createdAt: now - 86400000, updatedAt: now - 86400000 + o, paidAt: now - 86400000 + o,
      });
      for (let l = 0; l < 10; l++) {
        const serviceId = serviceIds[(o * 10 + l) % 40];
        await ctx.db.insert('orderLines', {
          orderId, kind: 'service', serviceId, durationMin: 60, name: 'Signature treatment', detail: '60 min',
          unitPrice: 150000, catalogUnitPrice: 150000, currency: 'THB', qty: 1, staffId: staffIds[l], createdAt: now - 86400000 + o,
        });
      }
    }
    for (let i = 0; i < 20; i++) {
      await ctx.db.insert('orders', {
        status: 'draft', orderNumber: 2000 + i, currency: 'THB', itemCount: 2, hasItems: true, total: 300000,
        due: 300000, revision: 1, createdBy: 'budget@example.com', createdAt: now - 3600000, updatedAt: now - 3600000 + i,
      });
    }
    return { serviceIds };
  });
  const add = (orderId: Id<'orders'> | undefined, i: number) =>
    admin.mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: 'service', serviceId: serviceIds[i], durationMin: 60 } });
  const { orderId } = await add(undefined, 0);
  for (let i = 1; i < 19; i++) await add(orderId, i);
  const pair = await admin.mutation(api.pos.displays.createPairLink, { clientId: CLIENT });
  const claimed = await t.mutation(api.pos.displays.claimLink, { secret: pair.secret });
  if (!claimed.ok) throw new Error('display claim failed');
  return { t, admin, add, orderId, token: claimed.token };
}

it('keeps POS query payloads and command reads/writes within budget', async () => {
  const { t, admin, add, orderId, token } = await seed();
  await measure('addItem', () => add(orderId, 19), false);
  const view = await admin.query(api.pos.orders.getOrder, { orderId, view: 'checkout' });
  if (!view) throw new Error('order missing');
  expect(view.lines).toHaveLength(20);
  await measure('updateLine', () => admin.mutation(api.pos.commands.updateLine.updateLine, { lineId: view.lines[0]._id, discount: { type: 'amount', value: 1000 } }), false);
  await admin.mutation(api.pos.displays.takeDisplay, { clientId: CLIENT, orderId });

  const order = await measure('getOrder (checkout)', () => admin.query(api.pos.orders.getOrder, { orderId, view: 'checkout' }));
  await measure('stableCatalog', () => admin.query(api.pos.catalog.stableCatalog, {}));
  await t.mutation(internal.pos.catalog.refreshRanking, {}); // steady state: the cron keeps one ranking row
  await measure('recentCatalogRanking', () => admin.query(api.pos.catalog.recentCatalogRanking, {}));
  await measure('forOrder (none)', () => admin.query(api.pos.staffApprovals.forOrder, { orderId }));
  await measure('orderMembership (off)', () => admin.query(api.pos.memberships.orderMembership, { orderId }));
  const open = await measure('listOpenOrders (20)', () => admin.query(api.pos.orders.listOpenOrders, { paginationOpts: { numItems: 20, cursor: null } }));
  expect(open.page).toHaveLength(20);
  const shown = await measure('displays.current', () => t.query(api.pos.displays.current, { token }));
  expect(shown.state).toBe('order');

  if (!order) throw new Error('order missing');
  const { at, load } = await testTill(admin), { commands } = api.pos, legKey = 'cash-1', amount = order.totals.due;
  const started = await measure('startPaymentAttempt', () => admin.mutation(commands.startPaymentAttempt.startPaymentAttempt, {
    ...at, load, orderId, clientKey: 'budget-settle-0001', expectedRevision: order.order.revision, expectedDue: amount,
    businessDate: resortTodayIso(), customers: [], vouchers: [], legs: [{ key: legKey, method: 'cash', amount }],
  }), false);
  if (started.status !== 'ready') throw new Error(JSON.stringify(started));
  const attempt = { ...at, attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision };
  expect(await measure('armPaymentLeg', () => admin.mutation(commands.armPaymentLeg.armPaymentLeg, { ...attempt, load, legKey, tendered: amount }), false)).toMatchObject({ status: 'instruct' });
  await measure('recordPaymentLeg', () => admin.mutation(commands.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey, outcome: 'taken', received: amount }), false);
  expect(await measure('settlePaymentAttempt', () => admin.mutation(commands.settleOrder.settlePaymentAttempt, attempt), false)).toMatchObject({ status: 'settled' });

  const rows = Object.entries(CEILINGS).map(([label, ceiling]) => {
    const seen = observed[label];
    const cells = (['bytes', 'reads', 'writes'] as const).filter(key => ceiling[key] !== undefined)
      .map(key => `${key} ${seen?.[key] ?? '?'} / ${ceiling[key]}`);
    // reads 0 means the meter stopped counting (convex-test internals changed), not a free query.
    const over = !seen || seen.reads === 0 || (['bytes', 'reads', 'writes'] as const).some(key => ceiling[key] !== undefined && (seen[key] ?? Infinity) > ceiling[key]!);
    return `${over ? 'OVER' : 'ok  '} ${label.padEnd(22)} ${cells.join(' · ')}`;
  });
  const summary = `POS budget (observed / ceiling)\n${rows.join('\n')}`;
  console.info(summary);
  expect(rows.filter(row => row.startsWith('OVER')), summary).toEqual([]);
  expect(Object.keys(observed).filter(label => !CEILINGS[label]), 'measured without a ceiling').toEqual([]);
}, 30_000);
