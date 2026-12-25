// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import { internal } from './_generated/api';
import { createHarness } from './testing/harness';

afterEach(() => vi.unstubAllEnvs());

const LOCAL = 'http://127.0.0.1:3210';

it('adds demo customers with stays, receipts, open bills, credit, tags, a follow-up and a merged duplicate, once', async () => {
  vi.stubEnv('CONVEX_CLOUD_URL', LOCAL);
  const t = createHarness(convexTest);
  await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'demo-resort' });
  const added = await t.mutation(internal.maintenance.demoCustomers.addDemoCustomers, { confirm: 'DEMO-CUSTOMERS' });
  expect(added.customers).toBeGreaterThanOrEqual(24);
  const counts = await t.run(async ctx => ({
    customers: await ctx.db.query('customers').collect(),
    tags: await ctx.db.query('customerTags').collect(),
    links: await ctx.db.query('customerTagLinks').collect(),
    metrics: await ctx.db.query('customerMetrics').collect(),
    orders: (await ctx.db.query('orders').collect()).filter(order => order.customerId),
    followUps: await ctx.db.query('followUps').collect(),
    vouchers: await ctx.db.query('vouchers').collect(),
    linkedStays: (await ctx.db.query('bookings').collect()).filter(booking => booking.customerId),
  }));
  expect(counts.customers.filter(customer => customer.mergedInto)).toHaveLength(1);
  expect(counts.customers.filter(customer => customer.archivedAt && !customer.mergedInto)).toHaveLength(1);
  expect(counts.customers.every(customer => customer.phoneDigits === undefined || customer.phoneLast4 === customer.phoneDigits.slice(-4))).toBe(true);
  // Every tag's count matches its links.
  for (const tag of counts.tags) expect(tag.customers).toBe(counts.links.filter(link => link.tagId === tag._id).length);
  expect(counts.orders.some(order => order.status === 'paid')).toBe(true);
  expect(counts.orders.filter(order => order.status === 'draft').length).toBeGreaterThanOrEqual(2);
  expect(counts.followUps.length).toBeGreaterThanOrEqual(2);
  expect(counts.vouchers.length).toBeGreaterThanOrEqual(2);
  expect(counts.linkedStays.length).toBeGreaterThan(20);
  // Their value and To chase rows are queued for the recompute.
  expect(counts.metrics.length).toBe(added.customers);
  await expect(t.mutation(internal.maintenance.demoCustomers.addDemoCustomers, { confirm: 'DEMO-CUSTOMERS' })).rejects.toThrow('already exist');
});

it('refuses on a deployment that is not local, and without the demo resort', async () => {
  const t = createHarness(convexTest);
  vi.stubEnv('CONVEX_CLOUD_URL', 'https://example-deployment.convex.cloud');
  await expect(t.mutation(internal.maintenance.demoCustomers.addDemoCustomers, { confirm: 'DEMO-CUSTOMERS' })).rejects.toMatchObject({ data: { code: 'local_backend_only' } });
  vi.stubEnv('CONVEX_CLOUD_URL', LOCAL);
  await expect(t.mutation(internal.maintenance.demoCustomers.addDemoCustomers, { confirm: 'DEMO-CUSTOMERS' })).rejects.toThrow('Seed the demo resort first');
  expect(await t.run(ctx => ctx.db.query('customers').first())).toBeNull();
});

it('adds today’s visits and warnings only where the visit page is on', async () => {
  vi.stubEnv('CONVEX_CLOUD_URL', LOCAL);
  for (const on of [false, true]) {
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', on ? 'true' : '');
    const t = createHarness(convexTest);
    await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'demo-resort' });
    const before = await t.run(async ctx => (await ctx.db.query('appointments').collect()).length);
    await t.mutation(internal.maintenance.demoCustomers.addDemoCustomers, { confirm: 'DEMO-CUSTOMERS' });
    const after = await t.run(async ctx => ({
      appointments: (await ctx.db.query('appointments').collect()).length, warnings: (await ctx.db.query('customerWarnings').collect()).length,
    }));
    expect(after).toEqual({ appointments: before + (on ? 3 : 0), warnings: on ? 2 : 0 });
  }
});
