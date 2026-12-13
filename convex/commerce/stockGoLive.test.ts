// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, expect, it } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import schema from '../schema';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { resolveCommerceSettings } from './validators';
import { GO_LIVE_LIMITS } from './private/stockGoLive';

const modules = import.meta.glob('/convex/**/*.ts');
const stock = api.commerce.stock;
const OWNER = 'golive-owner@example.com';
const limits = { ...GO_LIVE_LIMITS };

afterEach(() => Object.assign(GO_LIVE_LIMITS, limits));

/**
 * A shop that is ready to go live: new payments on one reloaded till, an owner who leads stock at
 * both branches, a hat with opening stock and a cost at both, and a robe nobody stocked (two warnings).
 */
async function fixture() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: OWNER, emailVerified: true, tokenIdentifier: 'golive-owner' });
  const manager = t.withIdentity({ email: 'golive-manager@example.com', emailVerified: true, tokenIdentifier: 'golive-manager' });
  const data = await t.run(async ctx => {
    const resortId = await seedTestBranch(ctx, 'main-resort');
    const beachId = await seedTestBranch(ctx, 'beach-shop');
    const ownerGrant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', OWNER)).unique())!;
    await ctx.db.insert('staffGrants', {
      role: 'manager', branchIds: [resortId, beachId], email: 'golive-manager@example.com', tokenIdentifier: 'golive-manager',
      createdAt: 1, updatedAt: 1, updatedByEmail: OWNER,
    });
    const roles = { requester: false, approver: false, buyer: false, receiver: true, lead: true };
    for (const branchId of [resortId, beachId]) {
      await ctx.db.insert('stockGrants', { branchId, staffGrantId: ownerGrant._id, roles, revision: 1, changedBy: 'seed', changedAt: 1 });
    }
    const categoryId = await ctx.db.insert('productCategories', { name: 'Retail', sort: 0 });
    const productId = await ctx.db.insert('products', { categoryId, name: 'Beach shop', status: 'active', vatProfile: 'standard', options: [], minPrice: 30000, maxPrice: 30000, variantCount: 2, sort: 0, revision: 0 });
    const variant = (label: string, sku: string) => ctx.db.insert('productVariants', {
      productId, label, sku, normalizedSku: sku.toLowerCase(), productName: label, productStatus: 'active',
      searchText: `${label} ${sku}`, price: 30000, status: 'active', optionValueIds: [], revision: 0,
    });
    const hatId = await variant('Straw beach hat', 'HAT-STRAW');
    const robeId = await variant('Spa robe', 'ROBE-1');
    const settings = resolveCommerceSettings(null);
    await ctx.db.insert('commerceSettings', {
      key: 'default', ...settings, paymentsMode: 'attempts', cutover: { pausedAt: 1, activatedAt: 2, actor: 'seed', revision: 0 },
    });
    return { resortId, beachId, hatId, robeId, ownerGrantId: ownerGrant._id };
  });
  const { tillId } = await owner.mutation(api.commerce.paymentCutover.acknowledge, { deviceKey: 'golive-payment-device-01', loadedMode: 'attempts', loadedRevision: 0 });
  for (const branchId of [data.resortId, data.beachId]) {
    await owner.mutation(stock.postOperation, {
      branchId, kind: 'opening', operationKey: `opening-${branchId}`,
      lines: [{ variantId: data.hatId, quantity: 8, expectedRevision: 0, unitCost: 12000 }],
    });
  }
  const checks = () => owner.query(stock.goLiveChecks, {});
  const settings = () => t.run(async ctx => (await ctx.db.query('commerceSettings').withIndex('by_key', q => q.eq('key', 'default')).unique())!);
  const policies = () => t.run(ctx => Promise.all([data.resortId, data.beachId].map(branchId =>
    ctx.db.query('stockBranchPolicies').withIndex('by_branch', q => q.eq('branchId', branchId)).unique())));
  const history = () => t.run(ctx => ctx.db.query('recordChanges')
    .withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'stockGoLive').eq('entityId', 'default')).collect());
  /** goLive args from the current checks, every branch on its default. */
  const start = async (key: string, patch: Partial<{ products: 'managers' | 'everyone'; reason: string; sellMode: 'off' | 'warn' | 'block' }> = {}) => {
    const report = await checks();
    const { sellMode, ...rest } = patch;
    return {
      key, settingsRevision: report.settingsRevision, ...rest,
      startModes: report.branches.map(branch => ({ branchId: branch.branchId, expectedRevision: branch.policyRevision, ...(sellMode ? { sellMode } : {}) })),
    };
  };
  return { t, owner, manager, tillId, ...data, checks, settings, policies, history, start };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const severityOf = (report: Awaited<ReturnType<Fixture['checks']>>, id: string, branchId?: Id<'branches'>) =>
  report.checks.filter(row => row.id === id && (branchId === undefined || row.branchId === branchId)).map(row => row.severity);

async function expectBlocked(fx: Fixture, id: string, branchId?: Id<'branches'>) {
  const report = await fx.checks();
  expect(severityOf(report, id, branchId)).toEqual(['blocker']);
  await expect(fx.owner.mutation(stock.goLive, await fx.start(`blocked-${id}`))).rejects.toMatchObject({
    data: { code: 'go_live_blocked', blockers: expect.arrayContaining([expect.objectContaining({ id, severity: 'blocker' })]) as unknown },
  });
  // Nothing was saved: no modes, Products still Off, not live, no history.
  expect((await fx.policies()).map(policy => policy?.sellMode)).toEqual([undefined, undefined]);
  expect((await fx.settings())).toMatchObject({ saleSwitches: { products: 'off' } });
  expect((await fx.settings()).stockGoLive).toBeUndefined();
  expect(await fx.history()).toHaveLength(0);
}

it('passes every blocker in a ready shop and lists the warnings, which do not block', async () => {
  const fx = await fixture();
  const report = await fx.checks();
  expect(report.checks.filter(row => row.severity === 'blocker')).toEqual([]);
  expect(report.checks).toEqual(expect.arrayContaining([
    { id: 'newPayments', severity: 'ok', fix: { kind: 'checkoutRules' } },
    { id: 'stockLead', severity: 'ok', branchId: fx.resortId, count: 1, fix: { kind: 'stockRoles' } },
    { id: 'activeProducts', severity: 'ok', count: 2, fix: { kind: 'products' } },
    { id: 'lotsMatch', severity: 'ok', branchId: fx.beachId, count: 0, fix: { kind: 'lots' } },
    { id: 'neverStocked', severity: 'warning', branchId: fx.resortId, count: 1, fix: { kind: 'openingStock' } },
    { id: 'neverStocked', severity: 'warning', branchId: fx.beachId, count: 1, fix: { kind: 'openingStock' } },
    { id: 'noCost', severity: 'warning', count: 1, fix: { kind: 'costs' } },
  ]));
  expect(report).toMatchObject({ products: 'off', live: null });
  expect(report.branches.map(row => [row.name, row.sellMode, row.blockUnlocked, row.policyRevision]))
    .toEqual(expect.arrayContaining([['main-resort', 'warn', false, 0], ['beach-shop', 'warn', false, 0]]));

  await expect(fx.owner.mutation(stock.goLive, await fx.start('golive-1'))).resolves.toMatchObject({ status: 'live', products: 'managers' });
});

it('refuses go-live while new payments are not on every till', async () => {
  const fx = await fixture();
  await fx.t.run(ctx => ctx.db.patch(fx.tillId, { paymentRollout: undefined }));
  await expectBlocked(fx, 'newPayments');
});

it('refuses go-live while a selling branch has no stock lead', async () => {
  const fx = await fixture();
  await fx.t.run(async ctx => {
    const grant = (await ctx.db.query('stockGrants').withIndex('by_branch_staff', q => q.eq('branchId', fx.beachId).eq('staffGrantId', fx.ownerGrantId)).unique())!;
    await ctx.db.patch(grant._id, { roles: { ...grant.roles, lead: false } });
  });
  await expectBlocked(fx, 'stockLead', fx.beachId);
  expect(severityOf(await fx.checks(), 'stockLead', fx.resortId)).toEqual(['ok']);
});

it('refuses go-live without an active product', async () => {
  const fx = await fixture();
  await fx.t.run(async ctx => {
    for (const id of [fx.hatId, fx.robeId]) await ctx.db.patch(id, { status: 'archived' });
  });
  await expectBlocked(fx, 'activeProducts');
});

it('refuses go-live while the lots of a lot-tracked item do not add up to its balance', async () => {
  const fx = await fixture();
  // Tracking turned on with 8 on hand and no lots: the lots add up to 0.
  await fx.t.run(ctx => ctx.db.insert('stockTracking', { variantId: fx.hatId, enabledBy: 'seed', enabledAt: 1 }));
  const report = await fx.checks();
  expect(report.checks.find(row => row.id === 'lotsMatch' && row.branchId === fx.resortId)).toMatchObject({ severity: 'blocker', count: 1 });
  await expectBlocked(fx, 'lotsMatch', fx.resortId);
});

it('reports a check that reaches its read limit as unchecked, never as a pass', async () => {
  const fx = await fixture();
  GO_LIVE_LIMITS.grants = 0;
  GO_LIVE_LIMITS.receiptLines = 0;
  GO_LIVE_LIMITS.openings = 0;
  const report = await fx.checks();
  expect(report.checks.filter(row => row.id === 'stockLead')).toEqual([
    expect.objectContaining({ severity: 'blocker', unchecked: true }), expect.objectContaining({ severity: 'blocker', unchecked: true }),
  ]);
  // A warning that can't finish stays a warning: it never passes and never blocks.
  expect(report.checks.find(row => row.id === 'noCost')).toMatchObject({ severity: 'warning', unchecked: true });
  await expect(fx.owner.mutation(stock.goLive, await fx.start('unchecked'))).rejects.toMatchObject({ data: { code: 'go_live_blocked' } });
});

it('sets every branch mode and the Products switch together, with one history row', async () => {
  const fx = await fixture();
  await expect(fx.owner.query(stock.access, { branchId: fx.beachId })).resolves.toMatchObject({ stockGoLive: null });
  const result = await fx.owner.mutation(stock.goLive, await fx.start('golive-together', { sellMode: 'off', reason: ' Going live ' }));
  expect(result).toMatchObject({ status: 'live', by: OWNER, products: 'managers' });
  expect(result.startModes).toEqual(expect.arrayContaining([
    { branchId: fx.resortId, sellMode: 'off' }, { branchId: fx.beachId, sellMode: 'off' },
  ]));
  expect((await fx.policies()).map(policy => [policy?.sellMode, policy?.revision])).toEqual([['off', 1], ['off', 1]]);
  const settings = await fx.settings();
  expect(settings).toMatchObject({ revision: 1, saleSwitches: { products: 'managers' }, stockGoLive: { at: result.at, by: OWNER, key: 'golive-together', products: 'managers' } });
  const history = await fx.history();
  expect(history).toHaveLength(1);
  expect(history[0]).toMatchObject({
    kind: 'stock_go_live', actor: OWNER, reason: 'Going live',
    before: { products: 'off' }, after: { products: 'managers', warnings: expect.arrayContaining([expect.objectContaining({ id: 'noCost', count: 1 })]) as unknown },
  });
  // The Products switch went through the Checkout rules settings edit, so it is in that History too.
  const edits = await fx.t.run(ctx => ctx.db.query('commerceAdjustments').collect());
  expect(edits.filter(row => row.targetType === 'settings')).toEqual([expect.objectContaining({ reasonText: 'Going live', revisionAfter: 1 })]);
  await expect(fx.owner.query(stock.access, { branchId: fx.beachId })).resolves.toMatchObject({ stockGoLive: { at: result.at, by: OWNER } });
  expect((await fx.checks()).live).toMatchObject({ status: 'live', products: 'managers' });
});

it('defaults to Warn, Managers only and Desk rehearsal, and never lowers a higher Products level', async () => {
  const fx = await fixture();
  await fx.t.run(async ctx => {
    const row = (await ctx.db.query('commerceSettings').withIndex('by_key', q => q.eq('key', 'default')).unique())!;
    await ctx.db.patch(row._id, { saleSwitches: { ...row.saleSwitches, products: 'everyone' } });
  });
  const result = await fx.owner.mutation(stock.goLive, await fx.start('golive-defaults'));
  expect(result.products).toBe('everyone');
  expect((await fx.policies()).map(policy => policy?.sellMode)).toEqual(['warn', 'warn']);
  expect((await fx.history())[0]).toMatchObject({ reason: 'Desk rehearsal' });
});

it('saves nothing when a later step fails: a stale settings revision rolls back the branch modes', async () => {
  const fx = await fixture();
  const args = await fx.start('golive-stale');
  await expect(fx.owner.mutation(stock.goLive, { ...args, settingsRevision: args.settingsRevision + 5 }))
    .rejects.toMatchObject({ data: { code: 'STALE_ADJUSTMENT_REVISION' } });
  expect((await fx.policies()).map(policy => policy?.sellMode)).toEqual([undefined, undefined]);
  expect((await fx.settings()).saleSwitches.products).toBe('off');
  expect(await fx.history()).toHaveLength(0);
  // A stale branch policy is refused the same way, with the branch policy copy.
  const [first, ...rest] = args.startModes;
  await expect(fx.owner.mutation(stock.goLive, { ...args, startModes: [{ ...first, expectedRevision: 3 }, ...rest] }))
    .rejects.toMatchObject({ data: { code: 'STALE_STOCK_POLICY', message: 'This branch policy changed. Reload and try again.' } });
  // Every selling branch needs a start mode.
  await expect(fx.owner.mutation(stock.goLive, { ...args, startModes: rest })).rejects.toMatchObject({ data: { code: 'go_live_branches' } });
});

it('returns the first result for a repeat with the same key and refuses a new key once live', async () => {
  const fx = await fixture();
  const args = await fx.start('golive-once');
  const first = await fx.owner.mutation(stock.goLive, args);
  await expect(fx.owner.mutation(stock.goLive, args)).resolves.toEqual(first);
  expect(await fx.history()).toHaveLength(1);
  expect((await fx.settings()).revision).toBe(1);
  await expect(fx.owner.mutation(stock.goLive, { ...args, key: 'golive-again' }))
    .rejects.toMatchObject({ data: { code: 'already_live', message: 'Stock selling is already live.' } });
});

it('is owner only', async () => {
  const fx = await fixture();
  await expect(fx.manager.query(stock.goLiveChecks, {})).rejects.toThrow('Not authorized');
  await expect(fx.manager.mutation(stock.goLive, await fx.start('golive-manager'))).rejects.toThrow('Not authorized');
  await expect(fx.manager.query(stock.access, { branchId: fx.beachId })).resolves.toMatchObject({ canChangeMode: false, stockGoLive: null });
});

it('refuses Block while the branch is locked and allows it once unlocked', async () => {
  const fx = await fixture();
  await expect(fx.owner.mutation(stock.goLive, await fx.start('golive-block', { sellMode: 'block' })))
    .rejects.toMatchObject({ data: { code: 'stock_mode_locked', message: 'Count the whole main-resort before using Block.' } });
  expect(await fx.history()).toHaveLength(0);
  await fx.t.run(async ctx => {
    for (const branchId of [fx.resortId, fx.beachId]) {
      await ctx.db.insert('stockBranchPolicies', { branchId, directOrder: false, directReceipt: false, blockUnlockedAt: 1, revision: 1, changedBy: 'seed', changedAt: 1 });
    }
  });
  const result = await fx.owner.mutation(stock.goLive, await fx.start('golive-block-unlocked', { sellMode: 'block' }));
  expect(result.startModes.map(row => row.sellMode)).toEqual(['block', 'block']);
});
