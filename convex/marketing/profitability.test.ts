// @vitest-environment edge-runtime
import { asTestOwner } from '../testing/staff.test-support';
import { convexTest } from 'convex-test';
import { expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import schema from '../schema';
import { emptyFilters } from '../shared/profitability';
import { resortMidnight } from '../shared/time';
import type { FunctionArgs } from 'convex/server';
import { readServiceFinanceFacts } from './private/serviceFinanceFacts';
import { READ_BUDGET_DOCUMENTS, ReadBudget, readBudget } from '../lib/readBudget';
import { recordAppointmentChange } from '../services/model';
import { expectSameProfit } from '../testing/reportCompare.test-support';
import { reportsOn } from '../testing/reports.test-support';
import { profitLinesOf } from './private/profitFacts';
import { visitRecognizedRevenue } from './private/profitRows';
import { serviceReceiptShares } from '../shared/serviceVat';
import { buildServiceRangeOffer } from '../shared/serviceRange';

const modules = import.meta.glob('/convex/**/*.ts');
const finance = api.marketing.profitability;
const email = 'finance-test@example.com';
const nov = resortMidnight('2026-11-02');
const day = 86_400_000;
const baseScope = {
  from: '2026-11-01',
  to: '2026-11-30',
  overview: emptyFilters,
  additional: emptyFilters,
  search: '',
  category: '',
  descending: true,
};
const base = { ...baseScope, page: 0 };
const month = {
  month: '2026-11',
  overhead: 100_000,
  otherExpenses: 0,
  tax: 0,
  otherIncome: 0,
  expected: null,
  campaignIds: [],
};
type Ids = { staffId: Id<'staff'>; serviceId: Id<'services'>; attendeeId: Id<'customers'> };
async function setup(seed?: (ctx: MutationCtx, ids: Ids) => Promise<void>) {
  const t = convexTest(schema, modules),
    user = await asTestOwner(t, { email, emailVerified: true, tokenIdentifier: 'owner' });
  const ids = await t.run(async (ctx) => {
    const staffId = await ctx.db.insert('staff', {
      name: 'Mali',
      role: 'Therapist',
      color: '#444',
      status: 'active',
      workingHours: [],
      breaks: [],
      createdAt: nov,
      updatedAt: nov,
    });
    const serviceId = await ctx.db.insert('services', {
      slug: 'a',
      name: 'Service A',
      description: '',
      category: 'Spa',
      durationMin: 60,
      bufferMin: 0,
      price: 10_700_000,
      currency: 'THB',
      staffIds: [staffId],
      status: 'active',
      createdAt: nov,
      updatedAt: nov,
    });
    const attendeeId = await ctx.db.insert('customers', {
      name: 'Customer One',
      createdBy: email,
      createdAt: nov,
      updatedAt: nov,
    });
    return { staffId, serviceId, attendeeId };
  });
  await reportsOn(t, seed && ((ctx) => seed(ctx, ids)));
  const query = (overrides: Partial<FunctionArgs<typeof finance.report>> = {}) =>
    user.query(finance.report, { ...base, ...overrides });
  return { t, user, ids, query };
}
type Client = Pick<Awaited<ReturnType<typeof setup>>['user'], 'mutation'>;
async function openView(client: Client, range: { from: string; to: string; refresh: boolean }) {
  const id = await client.mutation(api.marketing.profitViews.openView, range);
  if (!id) throw new Error('The report is not ready');
  return id;
}
async function deliver(
  ctx: MutationCtx,
  ids: { staffId: Id<'staff'>; serviceId: Id<'services'>; attendeeId?: Id<'customers'> },
  at = nov,
  price = 10_700_000,
  extra: Partial<Doc<'appointments'>> = {},
) {
  return ctx.db.insert('appointments', {
    ...ids,
    amountPaid: price,
    amountRefunded: 0,
    serviceNameSnapshot: 'Service A',
    staffNameSnapshot: 'Mali',
    start: at - 3600000,
    end: at,
    blockedUntil: at,
    guestName: 'Guest',
    guestPhone: '',
    guestPhoneDigits: '',
    source: 'admin',
    status: 'completed',
    paymentStatus: 'paid',
    price,
    currency: 'THB',
    paidAt: at,
    confirmationCode: 'SVC-' + at,
    accessToken: 'private',
    createdAt: at,
    ...extra,
  });
}
it('reconciles all five cards to recorded expenses, campaign spend and distinct customer history', async () => {
  const { t, user, ids, query } = await setup();
  const campaignId = await t.run(async (ctx) => {
    await deliver(ctx, ids);
    return ctx.db.insert('marketingCampaigns', {
      name: 'Search',
      source: 'google',
      medium: 'cpc',
      status: 'active',
      createdAt: nov,
      updatedAt: nov,
      updatedByEmail: email,
    });
  });
  const pending = await query();
  expect(pending.summary).toMatchObject({
    revenue: 10_000_000,
    missingCount: 1,
    gross: null,
    net: null,
    cac: null,
  });
  await user.mutation(finance.recordCosts, {
    serviceId: ids.serviceId,
    from: base.from,
    staff: 2_500_000,
    materials: 1_500_000,
    tools: 1_000_000,
    expected: null,
  });
  await user.mutation(api.marketing.report.saveSpend, {
    campaignId,
    from: base.from,
    to: base.to,
    amount: 200_000,
  });
  await user.mutation(finance.recordMonth, { ...month, campaignIds: [campaignId] });
  const { summary } = await query();
  expect(summary).toMatchObject({
    revenue: 10_000_000,
    gross: 5_000_000,
    net: 4_700_000,
    ltv: 10_000_000,
    cac: 200_000,
    newCount: 1,
    customerCount: 1,
  });
  for (const metric of ['revenue', 'gross', 'net', 'ltv', 'cac'] as const) {
    const detail = (await query({ metric })).detail!;
    expect(detail.sum).toBe(summary[metric]);
    expect(detail.people).toBe(metric === 'ltv' || metric === 'cac' ? 1 : 0);
  }
  const narrower = await query({ metric: 'gross', category: 'Materials' });
  expect(narrower.detail).toMatchObject({ count: 1, sum: -1_500_000 });
  expect(narrower.detail?.rows[0].ref).toContain('SVC');
});
it('preserves historical rates, refund timing and the October lifetime cutoff', async () => {
  const { t, user, ids, query } = await setup();
  await t.run(async (ctx) => {
    const visit = await deliver(ctx, ids, nov - 5 * day, 107_000, { amountRefunded: 53_500 });
    await ctx.db.insert('appointmentRefunds', {
      appointmentId: visit,
      amount: 53_500,
      currency: 'THB',
      method: 'cash',
      reason: 'Return',
      effectiveAt: nov,
      recordedAt: nov,
      recordedBy: email,
      idempotencyKey: 'refund',
      netBefore: 107_000,
      netAfter: 53_500,
    });
    await deliver(ctx, ids, nov + day, 214_000);
  });
  const first = await user.mutation(finance.recordCosts, {
    serviceId: ids.serviceId,
    from: '2026-10-01',
    expected: null,
    staff: 5_000,
    materials: 0,
    tools: 0,
  });
  const november = await user.mutation(finance.recordCosts, {
    serviceId: ids.serviceId,
    from: '2026-11-01',
    expected: first,
    reason: 'November costs',
    staff: 20_000,
    materials: 0,
    tools: 0,
  });
  expect(november).not.toBe(first);
  const october = await query({ from: '2026-10-01', to: '2026-10-31' });
  expect(october.summary).toMatchObject({ ltv: 100_000, revenue: 100_000, gross: 95_000, newCount: 1 });
  const later = await query();
  expect(later.summary).toMatchObject({ ltv: 250_000, revenue: 150_000, gross: 130_000, newCount: 0, cac: null });
  await expect(
    user.mutation(finance.recordCosts, {
      serviceId: ids.serviceId,
      from: '2026-11-01',
      expected: first,
      staff: 99,
      materials: 0,
      tools: 0,
    }),
  ).rejects.toThrow('changed');
});
it('applies inherited AND local OR rules and excludes anonymous sales from the ratio denominator', async () => {
  const { t, ids, query } = await setup();
  await t.run(async (ctx) => {
    await deliver(ctx, ids);
    await deliver(ctx, { staffId: ids.staffId, serviceId: ids.serviceId }, nov + day, 10_700, { source: 'web' });
  });
  const scoped = await query({
    metric: 'revenue',
    overview: {
      join: 'or',
      rules: [
        { field: 'source', operator: 'is', value: 'web' },
        { field: 'source', operator: 'is', value: 'line' },
      ],
    },
    additional: { join: 'and', rules: [{ field: 'revenue', operator: 'at most', value: 10_000 }] },
  });
  expect(scoped.summary).toMatchObject({
    count: 1,
    customerCount: 0,
    anonymous: 1,
    revenue: 10_000,
    ltv: null,
    net: null,
  });
  expect(scoped.detail).toMatchObject({ count: 1, sum: 10_000 });
});
it('denies anonymous and viewer writes, and refuses stale monthly edits', async () => {
  const { t, user, query } = await setup();
  await expect(t.query(finance.report, base)).rejects.toThrow();
  const viewerEmail = 'viewer@example.com';
  await t.run((ctx) =>
    ctx.db.insert('marketingGrants', {
      email: viewerEmail,
      tokenIdentifier: 'viewer',
      role: 'viewer',
      createdAt: nov,
      updatedAt: nov,
      updatedByEmail: email,
    }),
  );
  const viewer = t.withIdentity({ email: viewerEmail, emailVerified: true, tokenIdentifier: 'viewer' });
  await expect(viewer.query(finance.report, base)).rejects.toThrow();
  await expect(viewer.query(finance.financeInputs, { month: '2026-11', from: base.from })).rejects.toThrow();
  await expect(viewer.mutation(finance.recordMonth, month)).rejects.toThrow();
  const id = await user.mutation(finance.recordMonth, month);
  expect(await user.mutation(finance.recordMonth, month)).toBe(id);
  await expect(user.mutation(finance.recordMonth, { ...month, tax: 1 })).rejects.toThrow('changed');
  await expect(query({ from: '2026-01-01' })).rejects.toThrow('92');
});
it('keeps a 92-day report with 100 customers and 1000 deliveries within the shared read budget', async () => {
  const { t, user, query } = await setup(async (ctx, ids) => {
    for (let c = 0; c < 100; c++) {
      const attendeeId = await ctx.db.insert('customers', {
        name: 'Test ' + c,
        createdAt: nov,
        createdBy: email,
        updatedAt: nov,
      });
      for (let n = 0; n < 10; n++) await deliver(ctx, { ...ids, attendeeId }, nov + n * day, 10_700);
    }
    // Bills without a fee: the report never reads one.
    for (let i = 0; i < 600; i++)
      await ctx.db.insert('orders', {
        orderNumber: i,
        paidAt: nov,
        status: 'paid',
        hasItems: true,
        due: 0,
        total: 10700,
        itemCount: 1,
        currency: 'THB',
        revision: 1,
        createdBy: email,
        createdAt: nov,
        updatedAt: nov,
      });
  });
  const data = await t.run(async (ctx) => {
    const result = await profitLinesOf(ctx, '2026-10-01', '2026-12-31');
    const { documents, ranges, bytes } = readBudget(ctx);
    return { count: result.lines.length, documents, ranges, bytes };
  });
  // The visits, and one row for each of their customers.
  expect(data).toMatchObject({ count: 1000, documents: 1100 });
  expect(data.ranges).toBeLessThan(110);
  expect(data.bytes).toBeLessThan(600_000);
  const start = performance.now();
  const metrics = await t.run(async (ctx) => {
    const facts = await readServiceFinanceFacts(ctx, '2026-10-01', '2026-12-31', true);
    const { documents, ranges, bytes } = readBudget(ctx);
    return { rows: facts.lines.length, documents, ranges, bytes };
  });
  const openMs = Math.round(performance.now() - start);
  expect(metrics.ranges).toBeLessThan(120);
  expect(metrics.documents).toBeLessThan(1110);
  expect(metrics.bytes).toBeLessThan(600_000);
  const viewId = await openView(user, {
    from: base.from,
    to: base.to,
    refresh: false,
  });
  const times = [];
  for (let page = 0; page < 10; page++) {
    const begin = performance.now();
    await query({ viewId, metric: 'revenue', page });
    times.push(performance.now() - begin);
  }
  const p95 = Math.ceil(times.sort((a, b) => a - b)[9]);
  console.info('Profitability fixture', JSON.stringify({ ...metrics, openMs, warmPageP95Ms: p95 }));
  expect(p95).toBeLessThan(1500);
  const result = await query({ viewId, metric: 'revenue', page: 2 });
  expect(result.detail).toMatchObject({ page: 2, count: 1000, sum: 10_000_000 });
  expect(result.detail?.rows).toHaveLength(25);
  expect(JSON.stringify(result).length).toBeLessThan(25_000);
}, 30_000);
it('holds a refund out of gross profit until its original delivery has finance costs', async () => {
  const { t, user, ids, query } = await setup();
  const id = await t.run((ctx) =>
    deliver(ctx, ids, nov - day * 5, 10700, { amountRefunded: 5350, refundedAt: nov }),
  );
  expect((await query()).summary).toMatchObject({ revenue: -5000, gross: null, net: null, missingCount: 1 });
  await user.mutation(finance.recordVisitCosts, {
    appointmentId: id,
    version: 0,
    staff: 3500,
    materials: 0,
    tools: 0,
    reason: 'Verified payroll',
  });
  expect((await query()).summary).toMatchObject({ revenue: -5000, gross: -5000, missingCount: 0 });
  await expect(
    user.mutation(finance.recordVisitCosts, {
      appointmentId: id,
      version: 0,
      staff: 1,
      materials: 0,
      tools: 0,
      reason: 'Stale change',
    }),
  ).rejects.toThrow('changed');
});
it('freezes the cost version on completion and preserves an open view across finance revisions', async () => {
  const { t, user, ids, query } = await setup();
  const rates = { serviceId: ids.serviceId, from: base.from, staff: 1000, materials: 100, tools: 50 };
  const version = await user.mutation(finance.recordCosts, { ...rates, expected: null });
  const id = await t.run(async (ctx) => {
    const id = await deliver(ctx, ids, nov, 10700, { status: 'booked' });
    const visit = (await ctx.db.get(id))!;
    await recordAppointmentChange(ctx, visit, { status: 'completed' }, { actor: email, kind: 'status' });
    return id;
  });
  expect((await query()).summary.gross).toBe(8850);
  const viewId = await openView(user, {
    from: base.from,
    to: base.to,
    refresh: false,
  });
  await user.mutation(finance.recordCosts, {
    ...rates,
    expected: version,
    staff: 2000,
    reason: 'New estimated rate',
  });
  expect((await query()).summary.gross).toBe(8850);
  await user.mutation(finance.recordVisitCosts, {
    appointmentId: id,
    version: 0,
    staff: 2000,
    materials: 100,
    tools: 50,
    reason: 'Verified payroll',
  });
  const grossScope = { ...baseScope, viewId, metric: 'gross' as const };
  const preparedViewId = await user.mutation(finance.prepareTransactions, grossScope);
  expect((await query({ ...grossScope, preparedViewId, exportRows: true })).detail?.sum).toBe(8850);
  expect((await query({ metric: 'gross' })).detail?.sum).toBe(7850);
  await expect(query({ viewId, to: '2026-11-15' })).rejects.toThrow('expired');
  await t.run((ctx) => ctx.db.patch(viewId, { expiresAt: 0 }));
  await expect(query({ viewId })).rejects.toThrow('expired');
});
it('shows all unclassified spend and requires an explicit service or outside-business classification', async () => {
  const { t, user, ids, query } = await setup();
  const campaign = await t.run(async (ctx) => {
    await deliver(ctx, ids, nov, 10700, { actualCosts: { staff: 100, materials: 0, tools: 0, version: 1 } });
    return ctx.db.insert('marketingCampaigns', {
      name: 'Unmapped search',
      source: 'search',
      medium: 'paid',
      status: 'active',
      createdAt: nov,
      updatedAt: nov,
      updatedByEmail: email,
    });
  });
  await user.mutation(api.marketing.report.saveSpend, {
    campaignId: campaign,
    from: base.from,
    to: base.to,
    amount: 200,
  });
  const revision = await user.mutation(finance.recordMonth, { ...month, overhead: 0 });
  const report = await query({ metric: 'cac' });
  expect(report.summary).toMatchObject({ unmappedSpend: 200, cac: null, net: null });
  expect(report.detail?.rows).toContainEqual(expect.objectContaining({ category: 'Unmapped spend', amount: 200 }));
  await user.mutation(finance.recordMonth, {
    ...month,
    overhead: 0,
    expected: revision,
    excludedCampaignIds: [campaign],
    reason: 'Hotel-only campaign',
  });
  expect((await query()).summary).toMatchObject({ unmappedSpend: 0, cac: 0, net: 9900 });
});
it('protects names, entry, profile changes, exports and snapshots on direct calls', async () => {
  const { t, user, ids } = await setup();
  const id = await t.run((ctx) => deliver(ctx, ids));
  const range = { from: base.from, to: base.to, refresh: false };
  const namedView = await openView(user, range);
  const manager = t.withIdentity({
    email: 'manager@company.test',
    tokenIdentifier: 'manager',
    emailVerified: true,
  });
  await t.run((ctx) =>
    ctx.db.insert('marketingGrants', {
      email: 'manager@company.test',
      role: 'manager',
      tokenIdentifier: 'manager',
      createdAt: nov,
      updatedAt: nov,
      updatedByEmail: email,
    }),
  );
  const privateView = await openView(manager, range);
  const detail = await manager.query(finance.report, { ...base, viewId: privateView, metric: 'ltv' });
  expect(JSON.stringify(detail)).not.toContain('Customer One');
  expect(detail.detail?.rows[0].ref).toBe('Attendee 1');
  const managerRows = await manager.query(finance.report, { ...base, viewId: privateView, metric: 'revenue' });
  expect(managerRows.detail?.rows[0]).toMatchObject({ id: 'record-1', ref: 'Record 1', customer: 'Attendee 1' });
  expect(JSON.stringify(managerRows)).not.toContain(id);
  expect(JSON.stringify(managerRows)).not.toContain('SVC-' + nov);
  const financeRows = await user.query(finance.report, { ...base, viewId: namedView, metric: 'revenue' });
  expect(financeRows.detail?.rows[0]).toMatchObject({ id, ref: 'SVC-' + nov });
  await expect(manager.query(finance.report, { ...base, viewId: namedView })).rejects.toThrow('access');
  await expect(manager.query(finance.report, { ...base, viewId: privateView, exportRows: true })).rejects.toThrow(
    'export',
  );
  await expect(manager.query(finance.financeInputs, { month: month.month, from: base.from })).rejects.toThrow();
  await expect(manager.query(finance.findCustomers, { name: 'Customer' })).rejects.toThrow();
  await expect(manager.mutation(finance.recordMonth, month)).rejects.toThrow();
  await expect(
    manager.mutation(finance.identifyCustomer, { appointmentId: id, expected: null, customerId: ids.attendeeId }),
  ).rejects.toThrow();
  await expect(
    manager.mutation(finance.recordVisitCosts, {
      appointmentId: id,
      version: 0,
      staff: 0,
      materials: 0,
      tools: 0,
      reason: 'test',
    }),
  ).rejects.toThrow();
});
it('supports any-of values within an AND rule group and allocates receipt VAT to the satang', async () => {
  const { t, ids, query } = await setup();
  await t.run(async (ctx) => {
    await deliver(ctx, ids);
    await deliver(ctx, ids, nov + day, 10700, { source: 'line' });
  });
  const report = await query({
    overview: {
      join: 'and',
      rules: [
        { field: 'source', operator: 'is', value: ['admin', 'web'] },
        { field: 'service', operator: 'is', value: [ids.serviceId] },
      ],
    },
  });
  expect(report.summary.count).toBe(1);
  expect(serviceReceiptShares([8, 8, 0])).toEqual([1, 0, 0]);
});
it('preserves ratios before a merge and combines lifetime history after its effective day', async () => {
  const { t, ids, query } = await setup();
  await t.run(async (ctx) => {
    const source = await ctx.db.insert('customers', {
      name: 'Merged attendee',
      createdBy: email,
      createdAt: nov,
      updatedAt: nov,
      mergedInto: ids.attendeeId,
      mergedAt: nov + day * 34,
    });
    await deliver(ctx, ids, nov, 10700);
    await deliver(ctx, { ...ids, attendeeId: source }, nov + day, 21400);
    await deliver(ctx, ids, nov + day * 38, 10700);
  });
  expect((await query()).summary).toMatchObject({ customerCount: 2, ltv: 15000, newCount: 2 });
  expect((await query({ from: '2026-12-01', to: '2026-12-31' })).summary).toMatchObject({
    customerCount: 1,
    ltv: 40000,
    newCount: 0,
  });
});
it('permits November net when a zero-value settlement belongs to an uncosted October delivery', async () => {
  const { t, user, ids, query } = await setup();
  await t.run((ctx) => deliver(ctx, ids, nov - day * 5, 10700, { paidAt: nov }));
  await user.mutation(finance.recordMonth, { ...month, overhead: 0 });
  expect((await query()).summary).toMatchObject({ gross: 0, net: 0, missingCount: 0, newCount: 1 });
});
it('lets a finance grant enter accounts and export without an operations role', async () => {
  const { t, ids } = await setup();
  const email = 'accounts@company.test',
    tokenIdentifier = 'accounts';
  const financeUser = t.withIdentity({ email, emailVerified: true, tokenIdentifier });
  const visit = await t.run(async (ctx) => {
    await ctx.db.insert('marketingGrants', {
      email,
      tokenIdentifier,
      role: 'finance',
      createdAt: nov,
      updatedAt: nov,
      updatedByEmail: email,
    });
    return deliver(ctx, ids, nov, 10700);
  });
  expect((await financeUser.query(api.auth.staffAccess.myAccess, {})).role).toBeNull();
  const inputs = await financeUser.query(finance.financeInputs, { month: month.month, from: base.from });
  expect(inputs.services.map((service) => service.id)).toContain(ids.serviceId);
  await financeUser.mutation(finance.recordCosts, {
    serviceId: ids.serviceId,
    from: base.from,
    staff: 10,
    materials: 0,
    tools: 0,
    expected: null,
  });
  await financeUser.mutation(finance.recordVisitCosts, {
    appointmentId: visit,
    version: 0,
    staff: 20,
    materials: 0,
    tools: 0,
    reason: 'Payroll record',
  });
  await financeUser.mutation(finance.recordMonth, { ...month, overhead: 35 });
  const viewId = await openView(financeUser, {
    from: base.from,
    to: base.to,
    refresh: false,
  });
  const scope = { ...baseScope, viewId, metric: 'net' as const };
  const preparedViewId = await financeUser.mutation(finance.prepareTransactions, scope);
  const result = await financeUser.query(finance.report, {
    ...scope, page: 0, preparedViewId, exportRows: true, includeCustomer: true,
  });
  expect(result.summary.net).toBe(9945);
  expect(result.detail?.sum).toBe(9945);
  expect(result.detail?.rows.some((r) => r.customer === 'Customer One')).toBe(true);
});

it('opens the saved view again, but not after Refresh nor one from before the last fill', async () => {
  const { t, user } = await setup();
  const range = { from: base.from, to: base.to };
  const again = () => openView(user, { ...range, refresh: false });
  const state = (value: Partial<Doc<'reportState'>>) => t.run(async (ctx) => ctx.db.patch((await ctx.db.query('reportState').first())!._id, value));
  const first = await again();
  expect(await again()).toBe(first);
  const refreshed = await openView(user, { ...range, refresh: true });
  expect(refreshed).not.toBe(first);
  expect(await again()).toBe(refreshed);
  await state({ filledAt: Date.now() + 1000 });
  expect(await again()).not.toBe(refreshed);
  // An update that changes the rows, before they are made again: no view at all, not even a saved one.
  await state({ filledAt: 1, profitRules: 0 });
  expect(await user.mutation(api.marketing.profitViews.openView, { ...range, refresh: false })).toBeNull();
});

it('exports matching evidence without identifying customers unless finance opts in', async () => {
  const { t, user, ids, query } = await setup();
  await t.run((ctx) => deliver(ctx, ids));
  const viewId = await openView(user, {
    from: base.from,
    to: base.to,
    refresh: false,
  });
  const args = {
    viewId,
    metric: 'ltv' as const,
    category: 'Lifetime revenue',
    search: 'Customer One',
  };
  const supporting = await query(args);
  const preparedViewId = await user.mutation(finance.prepareTransactions, { ...baseScope, ...args });
  const operational = await query({ ...args, preparedViewId, exportRows: true });
  const identifiable = await query({
    ...args,
    preparedViewId,
    exportRows: true,
    includeCustomer: true,
  });
  expect(operational.asOf).toBe(supporting.asOf);
  expect(operational.detail).toMatchObject({
    count: 1,
    sum: supporting.detail?.sum,
  });
  expect(operational.detail?.rows[0]).toMatchObject({
    ref: '',
    customer: '',
    amount: supporting.detail?.sum,
  });
  expect(identifiable.detail?.rows[0]).toMatchObject({
    ref: 'Customer One',
    customer: 'Customer One',
  });
});

it('locates the schedule before and after the effective date for the selected service', async () => {
  const { user, ids } = await setup();
  const args = { serviceId: ids.serviceId, staff: 100, materials: 0, tools: 0 };
  const first = await user.mutation(finance.recordCosts, {
    ...args,
    from: '2026-11-01',
    expected: null,
  });
  await user.mutation(finance.recordCosts, {
    ...args,
    from: '2026-11-20',
    expected: first,
    reason: 'Upcoming',
  });
  const scope = {
    from: '2026-11-08',
    month: '2026-11',
    serviceId: ids.serviceId,
  };
  expect(await user.query(finance.financeInputs, scope)).toMatchObject({
    schedule: { from: '2026-11-01' },
    nextScheduleFrom: '2026-11-20',
  });
  await user.mutation(finance.recordCosts, {
    ...args,
    from: scope.from,
    expected: first,
    reason: 'Correction',
  });
  expect(await user.query(finance.financeInputs, scope)).toMatchObject({
    schedule: { from: scope.from },
    nextScheduleFrom: '2026-11-20',
  });
});

async function seedMaturePagingReport() {
  const { from, to } = { from: '2026-09-01', to: '2026-12-01' }, periodStart = resortMidnight(from);
  const attendeeCount = 63;
  const lines: { id: Id<'appointments'>; day: string; ref: string; customer: string }[] = [];
  const { t } = await setup(async (ctx, ids) => {
    const person = (name: string, at: number) => ctx.db.insert('customers', { name, createdAt: at, updatedAt: at, createdBy: email });
    const attendees: Id<'customers'>[] = [];
    // Two earlier visits: one of somebody in the period, one of somebody who isn't.
    for (let index = 0; index < attendeeCount; index++) {
      const attendeeId = await person('Named attendee ' + index, nov), earlier = await person('Earlier unrelated attendee ' + index, nov - 170 * day);
      attendees.push(attendeeId);
      for (const [turn, id] of [attendeeId, earlier].entries()) {
        const number = index * 2 + turn;
        await deliver(ctx, { ...ids, attendeeId: id }, periodStart - (number % 120 + 1) * day, 107, {
          confirmationCode: 'OLD-' + number, receiptVatShare: 7, ...(number === 0 && { paidAt: periodStart }),
        });
      }
    }
    for (let index = 0; index < 875; index++) {
      const at = periodStart + (index % 92) * day;
      const legacyReceipt = index % 100 === 0;
      const id = await deliver(ctx, { ...ids, attendeeId: attendees[index % attendees.length] }, at, 107, {
        confirmationCode: 'PERF-' + index,
        paidBy: email,
        receiptVatShare: legacyReceipt ? undefined : 7,
      });
      if (legacyReceipt) {
        const orderId = await ctx.db.insert('orders', {
          status: 'paid', orderNumber: index + 1, currency: 'THB', itemCount: 1, total: 107, due: 0,
          hasItems: true, revision: 0, paidAt: at, createdAt: at, updatedAt: at, createdBy: email,
        });
        await ctx.db.insert('orderLines', {
          orderId, kind: 'service', serviceId: ids.serviceId, appointmentId: id,
          name: 'Service A', unitPrice: 107, catalogUnitPrice: 107, qty: 1, currency: 'THB', createdAt: at,
        });
      }
      lines.push({
        id, day: new Date(at + 7 * 3600_000).toISOString().slice(0, 10),
        ref: 'PERF-' + index, customer: 'Named attendee ' + (index % attendees.length),
      });
    }
  });
  const identity = { email: 'report-paging@example.com', emailVerified: true, tokenIdentifier: 'profit-paging' };
  const financeUser = t.withIdentity(identity);
  const grant = await t.run((ctx) => ctx.db.insert('marketingGrants', {
    email: identity.email, tokenIdentifier: identity.tokenIdentifier, role: 'finance',
    updatedByEmail: email, createdAt: nov, updatedAt: nov,
  }));
  return { t, financeUser, grant, from, to, lines };
}

it('opens a mature report at once, with every customer’s whole history, and pages and exports it', async () => {
  const { t, financeUser, from, to, grant, lines } = await seedMaturePagingReport();
  const readCounts = await t.run(async (ctx) => {
    readBudget(ctx).documents = READ_BUDGET_DOCUMENTS;
    await expect(readServiceFinanceFacts(ctx, from, to, true)).rejects.toThrow('reads too much data');
    const { bytes, documents, ranges } = readBudget(ctx);
    return { bytes, documents, ranges };
  });
  expect(readCounts.ranges).toBeLessThan(80);

  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  try {
    const viewId = await openView(financeUser, { from, to, refresh: true });
    expect(await financeUser.query(api.marketing.profitViews.sourceStatus, { id: viewId })).toBe('ready');

    const scope = { ...baseScope, from, to, viewId, metric: 'revenue' as const };
    const preparedViewId = await financeUser.mutation(finance.prepareTransactions, scope);
    const page = (number: number) => financeUser.query(finance.report, { ...scope, preparedViewId, page: number });
    const durations = [];
    const chronological = [...lines].sort((a, b) => b.day.localeCompare(a.day) || b.id.localeCompare(a.id));
    let maxBytes = 0;
    const sampledPages = 10;
    const documentReads = vi.spyOn(ReadBudget.prototype, 'document');
    try {
      for (let number = 0; number < sampledPages; number++) {
        const start = performance.now();
        const result = await page(number);
        durations.push(performance.now() - start);
        maxBytes = Math.max(maxBytes, new TextEncoder().encode(JSON.stringify(result)).length);
        expect(result.summary).toMatchObject({
          revenue: 87_500, lifetime: 93_800, customerCount: 63, newCount: 1, ltv: 1_489,
        });
        expect(result.detail).toMatchObject({ page: number, count: 876, sum: 87_500 });
        expect(result.detail?.rows.map((row) => row.id))
          .toEqual(chronological.slice(number * 25, (number + 1) * 25).map((row) => row.id));
      }
      // The spy sees every invocation in this worker, so keep all the reads of those that opened this view.
      const reads = documentReads.mock.calls.map(([doc], index) => ({
        budget: documentReads.mock.contexts[index], doc: doc as Doc<'serviceProfitViewChunks'>,
      }));
      const pageBudgets = new Set(reads.filter(({ doc }) => doc.viewId === preparedViewId).map(({ budget }) => budget));
      expect(pageBudgets.size).toBe(sampledPages);
      const payloads = reads.filter(({ budget }) => pageBudgets.has(budget)).map(({ doc }) => doc);
      expect(payloads).toHaveLength(sampledPages * 2);
      const evidenceRowCounts = payloads.filter((part) => part.sequence >= 0)
        .map((part) => (JSON.parse(part.payload) as unknown[]).length);
      expect(evidenceRowCounts).toHaveLength(sampledPages);
      expect(Math.max(...evidenceRowCounts)).toBeLessThanOrEqual(125);
    } finally {
      documentReads.mockRestore();
    }
    const p95 = durations.sort((a, b) => a - b)[sampledPages - 1]!;
    expect(p95).toBeLessThanOrEqual(400);
    expect(maxBytes).toBeLessThanOrEqual(128 * 1024);
    const exportPage = (number: number, includeCustomer?: boolean) =>
      financeUser.query(finance.report, { ...scope, preparedViewId, page: number, exportRows: true, includeCustomer });
    const clamped = await page(500);
    expect(clamped.detail).toMatchObject({ page: 35, count: 876 });
    const last = clamped.detail!.rows[0];
    const operational = await exportPage(35);
    const identifiable = await exportPage(35, true);
    expect(operational.detail?.rows).toEqual([expect.objectContaining({ ref: '', customer: '', id: 'export-876' })]);
    expect(identifiable.detail?.rows).toEqual([expect.objectContaining({
      ref: last.ref, customer: last.customer, id: 'export-876',
    })]);
    await expect(exportPage(36)).rejects.toThrow('Invalid export page.');
    await t.run((ctx) => ctx.db.patch(grant, { role: 'manager' }));
    await expect(financeUser.query(api.marketing.profitViews.sourceStatus, { id: viewId })).resolves.toBe('expired');
    await expect(page(0)).rejects.toThrow('access');
    await expect(exportPage(1)).rejects.toThrow('export');
    await expect(exportPage(1, true)).rejects.toThrow('export');
  } finally {
    vi.useRealTimers();
  }
}, 30_000);

it('exports each matching source row across all pages in both privacy modes', async () => {
  const { t, user, ids, query } = await setup();
  await t.run(async (ctx) => {
    for (let index = 0; index < 81; index++)
      await deliver(ctx, ids, nov + index, 107, { confirmationCode: 'PAY-' + index });
    await deliver(ctx, ids, nov, 107, { confirmationCode: 'Outside search' });
  });
  const viewId = await openView(user, {
    from: base.from, to: base.to, refresh: false,
  });
  const scope = {
    from: base.from, to: base.to, viewId, overview: emptyFilters, additional: emptyFilters,
    metric: 'revenue' as const, search: 'PAY-', category: 'Service', descending: true,
  };
  const preparedViewId = await user.mutation(finance.prepareTransactions, scope);
  for (const includeCustomer of [undefined, true]) {
    const rows = [];
    for (let page = 0; page < 4; page++) {
      const result = await query({ ...scope, preparedViewId, page, exportRows: true, includeCustomer });
      expect(result.detail).toMatchObject({ count: 81, sum: 8100, page });
      rows.push(...result.detail!.rows);
    }
    expect(rows).toHaveLength(81);
    expect(rows.reduce((total, row) => total + (row.amount ?? 0), 0)).toBe(8100);
    expect(new Set(rows.map((row) => row.id)).size).toBe(81);
    expect(new Set(rows.map((row) => row.customer))).toEqual(new Set([includeCustomer ? 'Customer One' : '']));
    expect(rows.filter((row) => Boolean(row.ref))).toHaveLength(includeCustomer ? 81 : 0);
    expect(rows.every((row) => !row.appointmentId && !row.costEntry)).toBe(true);
  }
});

it('keeps partial-month expenses and midnight deliveries inside their Bangkok evidence window', async () => {
  const { t, user, ids, query } = await setup();
  await user.mutation(finance.recordMonth, { ...month, overhead: 30_000 });
  const from = '2026-11-10';
  const to = '2026-11-11';
  const boundary = resortMidnight(from);
  await t.run(async (ctx) => {
    await deliver(ctx, ids, boundary - 1, 10700, { actualCosts: { staff: 0, materials: 0, tools: 0, version: 1 } });
    await deliver(ctx, ids, boundary, 10700, { actualCosts: { staff: 0, materials: 0, tools: 0, version: 1 } });
  });
  const net = await query({ from, to, metric: 'net' });
  expect(net.summary.net).toBe(8000);
  expect(net.detail?.sum).toBe(8000);
  expect(net.detail?.rows.find((row) => row.category === 'Overhead')).toMatchObject({ day: from, amount: -2000 });
  expect(net.detail?.rows.filter((row) => row.category === 'Service')).toMatchObject([{ day: from, amount: 10000 }]);
});

it('keeps at most three prepared scopes per source and expires multi-batch scopes in batches', async () => {
  const { t, user, ids, query } = await setup();
  const expiry = internal.marketing.profitViews.expireView;
  vi.useFakeTimers();
  try {
    await t.run(async (ctx) => {
      for (let i = 0; i < 810; i++) await deliver(ctx, ids, nov, 107, { confirmationCode: 'Scope ' + i });
    });
    const viewId = await openView(user, {
      from: base.from, to: base.to, refresh: false,
    });
    const scope = {
      from: base.from, to: base.to, overview: emptyFilters, additional: emptyFilters, descending: true,
      search: '', category: '', viewId, metric: 'revenue' as const,
    };
    const first = await user.mutation(finance.prepareTransactions, scope);
    await user.mutation(finance.prepareTransactions, { ...scope, category: 'Service' });
    await user.mutation(finance.prepareTransactions, { ...scope, search: 'Scope' });
    const last = await user.mutation(finance.prepareTransactions, { ...scope, descending: false });
    await expect(query({ ...scope, preparedViewId: first })).rejects.toThrow('expired');
    expect((await query({ ...scope, descending: false, preparedViewId: last })).detail?.count).toBe(810);
    const chunks = (id: Id<'serviceProfitViews'>) => t.run(async (ctx) =>
      (await ctx.db.query('serviceProfitViewChunks')
        .withIndex('by_view', (q) => q.eq('viewId', id)).take(100)).length,
    );
    expect(await chunks(first)).toBeGreaterThan(32);
    await t.mutation(expiry, { id: first });
    expect(await chunks(first)).toBeGreaterThan(0);
    await t.mutation(expiry, { id: first });
    expect(await chunks(first)).toBe(0);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await chunks(viewId)).toBe(0);
  } finally {
    vi.useRealTimers();
  }
}, 45_000);

it('reads a day with merged history, period refunds and range boundaries as before', async () => {
  const { t, ids } = await setup();
  const start = nov;
  const end = nov + day;
  await t.run(async (ctx) => {
    const mergedId = await ctx.db.insert('customers', {
      name: 'Merged attendee', mergedInto: ids.attendeeId, mergedAt: start,
      createdBy: email, createdAt: nov, updatedAt: nov,
    });
    for (let index = 0; index < 70; index++) {
      await deliver(ctx, { ...ids, attendeeId: mergedId }, start - day, 107, {
        amountRefunded: index === 0 ? 53 : 0,
        refundedAt: index === 0 ? start : undefined,
      });
    }
    await deliver(ctx, ids, start, 214);
    await deliver(ctx, ids, start, 107, { currency: 'USD' });
    await deliver(ctx, ids, start, 107, { status: 'cancelled' });
    await deliver(ctx, ids, end, 107);
  });
  await expectSameProfit(t, 'one day', [{ from: '2026-11-02', to: '2026-11-02' }]);
  const { lines, customers, excludedCurrency } = await t.run((ctx) => profitLinesOf(ctx, '2026-11-02', '2026-11-02'));
  expect(lines.map((row) => [row.kind, row.customerId]).sort()).toEqual([['Refund', ids.attendeeId], ['Service', ids.attendeeId]]);
  expect(excludedCurrency).toBe(1);
  // 70 visits of ฿1 before VAT the day before, one of them half given back, and one of ฿2.
  expect(customers).toEqual([{ id: ids.attendeeId, name: 'Customer One', lifetime: 7000 - 50 + 200, firstDay: '2026-11-01' }]);
});

it('preserves service revenue when returning a ranged deposit surplus', async () => {
  const { t, ids } = await setup();
  const visitId = await t.run(async ctx => {
    const rangeOffer = buildServiceRangeOffer({
      serviceId: ids.serviceId, serviceSlug: 'a', serviceName: 'Service A',
      durationMin: 60, start: nov - 3600000, currency: 'THB',
      rangedPrice: { minimum: 32100, maximum: 42800, deposit: 32100, conditions: 'Finish determines price.' },
    });
    const appointmentId = await deliver(ctx, ids, nov, 21400, {
      rangeOffer, rangeFinal: { price: 32100, discount: 10700, condition: 'Agreed finish', by: email, at: nov },
      amountPaid: 32100, amountRefunded: 16050,
    });
    for (const [status, amount, offset] of [['recorded', 10700, 1], ['pending', 5350, 2]] as const) {
      await ctx.db.insert('appointmentRefunds', {
        appointmentId, amount, status, currency: 'THB', method: 'stripe', reason: 'Return deposit money',
        effectiveAt: nov + offset * day, recordedAt: nov + offset * day, recordedBy: email,
        idempotencyKey: status, netBefore: status === 'recorded' ? 32100 : 21400,
        netAfter: status === 'recorded' ? 21400 : 16050,
      });
    }
    return appointmentId;
  });
  const recognized = () => t.run(async ctx => visitRecognizedRevenue(ctx, (await ctx.db.get(visitId))!));
  const report = () => t.run(ctx => profitLinesOf(ctx, '2026-11-02', '2026-11-04'));
  expect(await recognized()).toBe(20000);
  expect((await report()).lines).toMatchObject([{ kind: 'Service', revenue: 20000 }]);
  await t.run(async ctx => {
    const pending = await ctx.db.query('appointmentRefunds').withIndex('by_idempotencyKey', q => q.eq('idempotencyKey', 'pending')).unique();
    await ctx.db.patch(pending!._id, { status: 'confirmed' });
  });
  expect(await recognized()).toBe(15000);
  expect((await report()).lines).toMatchObject([{ kind: 'Service', revenue: 20000 }, { kind: 'Refund', revenue: -5000 }]);
});

it('suggests the visit guest’s profile first: same phone, then email, then name', async () => {
  const { t, user, ids } = await setup();
  const { visit, phoneMatch, emailMatch, nameMatch, similar } = await t.run(async (ctx) => {
    const customer = (name: string, extra: Partial<Doc<'customers'>> = {}) =>
      ctx.db.insert('customers', { name, createdBy: email, createdAt: nov, updatedAt: nov, ...extra });
    const phoneMatch = await customer('Nok Saelim', { phone: '+66 81 234 5678', phoneDigits: '66812345678' });
    const emailMatch = await customer('N. Saelim', { email: 'Nok@Example.com', emailNormalized: 'nok@example.com' });
    const nameMatch = await customer('nok  saelee');
    const similar = await customer('Nok Saelee Wong');
    await customer('Nok Saelee', { archivedAt: nov, phoneDigits: '0812345678' });
    const merged = await customer('Nok Saelee');
    await ctx.db.patch(merged, { mergedInto: phoneMatch });
    const visit = await deliver(ctx, { staffId: ids.staffId, serviceId: ids.serviceId }, nov, 10_700_000, {
      guestName: 'Nok Saelee',
      guestPhone: '081-234-5678',
      guestPhoneDigits: '0812345678',
      guestEmail: 'nok@example.com',
      guestEmailNormalized: 'nok@example.com',
    });
    return { visit, phoneMatch, emailMatch, nameMatch, similar };
  });
  const suggestions = await user.query(finance.suggestCustomers, { appointmentId: visit });
  expect(suggestions.map((s) => [s.id, s.match])).toEqual([
    [phoneMatch, 'phone'],
    [emailMatch, 'email'],
    [nameMatch, 'name'],
    [similar, 'similar'],
  ]);
  expect(suggestions[0]).toMatchObject({ name: 'Nok Saelim', phoneEnding: '5678' });
  // Once a customer is assigned, that profile comes first as the current one, matching or not.
  await user.mutation(finance.identifyCustomer, { appointmentId: visit, expected: null, customerId: similar });
  const edited = await user.query(finance.suggestCustomers, { appointmentId: visit });
  expect(edited.map((s) => [s.id, s.match])).toEqual([
    [similar, 'current'],
    [phoneMatch, 'phone'],
    [emailMatch, 'email'],
    [nameMatch, 'name'],
  ]);
  // A visit with a known attendee needs no suggestion, and staff without finance can't ask.
  const attended = await t.run((ctx) => deliver(ctx, ids, nov + day));
  expect(await user.query(finance.suggestCustomers, { appointmentId: attended })).toEqual([]);
  const manager = t.withIdentity({ email: 'manager@company.test', tokenIdentifier: 'manager', emailVerified: true });
  await t.run((ctx) =>
    ctx.db.insert('marketingGrants', {
      email: 'manager@company.test',
      role: 'manager',
      tokenIdentifier: 'manager',
      createdAt: nov,
      updatedAt: nov,
      updatedByEmail: email,
    }),
  );
  await expect(manager.query(finance.suggestCustomers, { appointmentId: visit })).rejects.toThrow();
});

it('offers the last confirmed month to copy and lists the months with unclassified spend', async () => {
  const { t, user, ids, query } = await setup();
  const [kept, outside, added] = await t.run(async (ctx) => {
    await deliver(ctx, ids);
    const campaign = (name: string) =>
      ctx.db.insert('marketingCampaigns', { name, source: 'google', medium: 'cpc', status: 'active', createdAt: nov, updatedAt: nov, updatedByEmail: email });
    return Promise.all([campaign('Search'), campaign('Hotel only'), campaign('New in November')]);
  });
  expect((await user.query(finance.financeInputs, { month: '2026-11', from: base.from })).previousStatement).toBeNull();
  const september = { ...month, month: '2026-09', overhead: 50_000, campaignIds: [kept], excludedCampaignIds: [outside] };
  await user.mutation(finance.recordMonth, september);
  const october = await user.mutation(finance.recordMonth, { ...september, month: '2026-10', overhead: 80_000, tax: 1_000 });
  await user.mutation(finance.recordMonth, { ...september, month: '2026-10', overhead: 90_000, tax: 1_000, expected: october, reason: 'Late invoice' });
  const inputs = await user.query(finance.financeInputs, { month: '2026-11', from: base.from });
  expect(inputs.statement).toBeNull();
  // The latest revision of the latest month before November.
  expect(inputs.previousStatement).toMatchObject({ month: '2026-10', overhead: 90_000, tax: 1_000, campaignIds: [kept], excludedCampaignIds: [outside] });
  expect((await user.query(finance.financeInputs, { month: '2026-10', from: '2026-10-01' })).previousStatement).toMatchObject({ month: '2026-09' });

  for (const campaignId of [kept, added]) await user.mutation(api.marketing.report.saveSpend, { campaignId, from: '2026-10-20', to: '2026-11-10', amount: 22_000 });
  const report = await query({ from: '2026-10-01', to: '2026-11-30' });
  // October classified both of its campaigns' spend except the one added later; November has no accounts yet.
  expect(report.unmappedMonths).toEqual(['2026-10', '2026-11']);
  expect(report.missingMonths).toEqual(['2026-11']);
  await user.mutation(finance.recordMonth, { ...month, campaignIds: [kept, added] });
  expect((await query({ from: '2026-11-01', to: '2026-11-30' })).unmappedMonths).toEqual([]);
});
it('copies one service’s costs to the chosen ones, all of them or none', async () => {
  const { t, user, ids } = await setup();
  const [second, third] = await t.run(async (ctx) => {
    const fields = Object.fromEntries(Object.entries((await ctx.db.get(ids.serviceId))!).filter(([key]) => !key.startsWith('_'))) as Omit<Doc<'services'>, '_id' | '_creationTime'>;
    return [
      await ctx.db.insert('services', { ...fields, slug: 'second', name: 'Second' }),
      await ctx.db.insert('services', { ...fields, slug: 'third', name: 'Third' }),
    ];
  });
  const from = '2026-11-01';
  const source = await user.mutation(finance.recordCosts, { serviceId: ids.serviceId, from, expected: null, staff: 100, materials: 20, tools: 3 });
  const own = await user.mutation(finance.recordCosts, { serviceId: second, from, expected: null, staff: 1, materials: 1, tools: 1 });
  const offered = await user.query(finance.costsToCopyOver, { from });
  expect(offered.map(({ name, schedule }) => [name, schedule?.staff ?? null])).toEqual([['Service A', 100], ['Second', 1], ['Third', null]]);
  const rows = () => t.run((ctx) => ctx.db.query('serviceCostSchedules').collect());
  const copy = (targets: { serviceId: Id<'services'>; expected: Id<'serviceCostSchedules'> | null }[], reason = 'Copied from Service A') =>
    user.mutation(finance.copyCosts, { sourceId: ids.serviceId, from, expected: source, reason, targets: targets.map((target) => ({ ...target, expectedNextFrom: null })) });
  // Second changed after it was looked at, so Third gets nothing either.
  await expect(copy([{ serviceId: third, expected: null }, { serviceId: second, expected: null }]))
    .rejects.toThrow('Second: The cost schedule changed. Review the current values and save again. Nothing was copied.');
  await expect(copy([{ serviceId: third, expected: null }, { serviceId: second, expected: own }], ' ')).rejects.toThrow('Second: Enter a short reason');
  await expect(copy([{ serviceId: ids.serviceId, expected: source }])).rejects.toThrow('each other service once');
  expect(await rows()).toHaveLength(2);
  await expect(copy([{ serviceId: third, expected: null }, { serviceId: second, expected: own }])).resolves.toEqual({ copied: 2 });
  for (const serviceId of [second, third]) {
    expect((await user.query(finance.financeInputs, { month: '2026-11', from, serviceId })).schedule)
      .toMatchObject({ staff: 100, materials: 20, tools: 3, from, actor: email, reason: 'Copied from Service A' });
  }
  // Sent again after a lost answer: nothing more is written.
  await expect(copy([{ serviceId: third, expected: null }, { serviceId: second, expected: own }])).resolves.toEqual({ copied: 0 });
  expect(await rows()).toHaveLength(4);
  await user.mutation(finance.recordCosts, { serviceId: ids.serviceId, from, expected: source, reason: 'Recount', staff: 200, materials: 20, tools: 3 });
  await expect(copy([{ serviceId: third, expected: null }])).rejects.toThrow('The costs you are copying changed');
});
