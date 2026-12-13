// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, expect, it } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import schema from '../schema';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { resolveCommerceSettings } from './validators';
import { READ_BUDGET_ERROR } from '../lib/readBudget';
import { GO_LIVE_LIMITS, GO_LIVE_RESERVE } from './private/stockGoLive';

const modules = import.meta.glob('/convex/**/*.ts');
const stock = api.commerce.stock;
const OWNER = 'golive-owner@example.com';
const limits = { ...GO_LIVE_LIMITS };
const reserve = { ...GO_LIVE_RESERVE };
/** Lead grants per branch: ten branches' blocker reads then reach 1,997 of the 2,000 ranges, inside the reserve. */
const LEADS_PER_BRANCH = 196;

afterEach(() => {
  Object.assign(GO_LIVE_LIMITS, limits);
  Object.assign(GO_LIVE_RESERVE, reserve);
});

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
  // Checkout staff read access: it says when, never who.
  expect((await fx.owner.query(stock.access, { branchId: fx.beachId })).stockGoLive).toEqual({ at: result.at });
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

it('returns the first result for the same key even with different arguments', async () => {
  const fx = await fixture();
  const first = await fx.owner.mutation(stock.goLive, await fx.start('golive-args'));
  const changed = await fx.start('golive-args', { products: 'everyone', reason: 'Going live', sellMode: 'off' });
  await expect(fx.owner.mutation(stock.goLive, { ...changed, settingsRevision: 0 })).resolves.toEqual(first);
  expect((await fx.policies()).map(policy => policy?.sellMode)).toEqual(['warn', 'warn']);
  expect(await fx.history()).toHaveLength(1);
});

it('never takes a Checkout rules save with the same key as the go-live write', async () => {
  const fx = await fixture();
  const args = await fx.start('shared-key', { reason: 'Desk rehearsal', products: 'managers' });
  // The owner raised Products in Checkout rules with the key go-live is about to use.
  await fx.owner.mutation(api.commerce.settings.updateRules, {
    expectedRevision: args.settingsRevision, clientKey: 'shared-key', reason: 'Desk rehearsal', switches: { products: 'managers' },
  });
  await expect(fx.owner.mutation(stock.goLive, args)).rejects.toMatchObject({ data: { code: 'STALE_ADJUSTMENT_REVISION' } });
  expect((await fx.settings()).stockGoLive).toBeUndefined();
  expect((await fx.policies()).map(policy => policy?.sellMode)).toEqual([undefined, undefined]);
  expect(await fx.history()).toHaveLength(0);
  // With the current revision the same key goes live once, and only once.
  await fx.owner.mutation(stock.goLive, await fx.start('shared-key'));
  expect((await fx.settings()).stockGoLive).toMatchObject({ key: 'shared-key', products: 'managers' });
  await expect(fx.owner.mutation(stock.goLive, await fx.start('another-key'))).rejects.toMatchObject({ data: { code: 'already_live' } });
  expect(await fx.history()).toHaveLength(1);
});

/** Selling branches the owner leads, added to the fixture's two. */
async function addBranches(fx: Fixture, count: number) {
  return fx.t.run(async ctx => {
    const roles = { requester: false, approver: false, buyer: false, receiver: true, lead: true };
    const ids: Id<'branches'>[] = [];
    for (let index = 0; index < count; index++) {
      const branchId = await seedTestBranch(ctx, `branch-${index}`);
      await ctx.db.insert('stockGrants', { branchId, staffGrantId: fx.ownerGrantId, roles, revision: 1, changedBy: 'seed', changedAt: 1 });
      ids.push(branchId);
    }
    return ids;
  });
}

/** Active items with no opening stock and no purchase cost anywhere: each costs the noCost check one read. */
async function addCostlessItems(fx: Fixture, count: number) {
  await fx.t.run(async ctx => {
    const robe = (await ctx.db.get(fx.robeId))!;
    for (let index = 0; index < count; index++) {
      const sku = `BULK-${index}`;
      await ctx.db.insert('productVariants', {
        productId: robe.productId, label: sku, sku, normalizedSku: sku.toLowerCase(), productName: sku, productStatus: 'active',
        searchText: sku, price: 30000, status: 'active', optionValueIds: [], revision: 0,
      });
    }
  });
  GO_LIVE_LIMITS.variants = count + 10;
}

/** More stock-lead grants at each branch, all the owner's: each costs the stockLead check one read. */
async function addLeads(fx: Fixture, branchIds: Id<'branches'>[], perBranch: number) {
  await fx.t.run(async ctx => {
    const roles = { requester: false, approver: false, buyer: false, receiver: false, lead: true };
    for (const branchId of branchIds) {
      for (let index = 0; index < perBranch; index++) {
        await ctx.db.insert('stockGrants', { branchId, staffGrantId: fx.ownerGrantId, roles, revision: 1, changedBy: 'seed', changedAt: 1 });
      }
    }
  });
}

it('goes live when a warning reaches the read budget: the reserve keeps room for the write', async () => {
  const fx = await fixture();
  // 2,500 costless items: the noCost check alone would read past the invocation's 2,000 ranges.
  await addCostlessItems(fx, 2500);
  const report = await fx.checks();
  expect(report.checks.filter(row => row.severity === 'blocker')).toEqual([]);
  expect(report.checks.find(row => row.id === 'noCost')).toMatchObject({ severity: 'warning', unchecked: true });
  await expect(fx.owner.mutation(stock.goLive, await fx.start('golive-busy'))).resolves.toMatchObject({ status: 'live' });
  expect((await fx.settings()).stockGoLive).toMatchObject({ key: 'golive-busy' });
});

it('needs the reserve: without one, the same warning leaves the write no reads', async () => {
  const fx = await fixture();
  await addCostlessItems(fx, 2500);
  Object.assign(GO_LIVE_RESERVE, { documents: 0, ranges: 0, bytes: 0 });
  await expect(fx.owner.mutation(stock.goLive, await fx.start('golive-no-reserve'))).rejects.toThrow(READ_BUDGET_ERROR);
  expect((await fx.settings()).stockGoLive).toBeUndefined();
});

it('reports a stock lead check that would cut into the reserve as unchecked, and refuses go-live without running out', async () => {
  const fx = await fixture();
  const branchIds = [fx.resortId, fx.beachId, ...await addBranches(fx, 8)];
  await addLeads(fx, branchIds, LEADS_PER_BRANCH);
  const report = await fx.checks();
  expect(report.checks.filter(row => row.id === 'stockLead' && row.unchecked)).not.toEqual([]);
  await expect(fx.owner.mutation(stock.goLive, await fx.start('golive-leads'))).rejects.toMatchObject({ data: { code: 'go_live_blocked' } });
  expect((await fx.settings()).stockGoLive).toBeUndefined();
});

it('needs the reserve for blockers too: without one, the passing lead checks leave the write no reads', async () => {
  const fx = await fixture();
  await addLeads(fx, [fx.resortId, fx.beachId, ...await addBranches(fx, 8)], LEADS_PER_BRANCH);
  Object.assign(GO_LIVE_RESERVE, { documents: 0, ranges: 0, bytes: 0 });
  await expect(fx.owner.mutation(stock.goLive, await fx.start('golive-leads-no-reserve'))).rejects.toThrow(READ_BUDGET_ERROR);
});

it('goes live with 130 selling branches, keeping the start modes out of the settings audit', async () => {
  const fx = await fixture();
  await addBranches(fx, 128);
  const result = await fx.owner.mutation(stock.goLive, await fx.start('golive-wide'));
  expect(result.startModes).toHaveLength(130);
  expect((await fx.settings()).stockGoLive?.startModes).toHaveLength(130);
  const history = await fx.history();
  expect((history[0].after as { startModes: unknown[] }).startModes).toHaveLength(130);
  const [edit] = (await fx.t.run(ctx => ctx.db.query('commerceAdjustments').collect())).filter(row => row.targetType === 'settings');
  expect(edit.after).toMatchObject({ saleSwitches: { products: 'managers' }, stockGoLive: { key: 'golive-wide', branches: 130 } });
  expect(JSON.stringify(edit.after)).not.toContain('"startModes"');
  expect((edit.after as { stockGoLive: { startModesSha256: string } }).stockGoLive.startModesSha256).toMatch(/^[0-9a-f]{64}$/);
});

it('blocks go-live while the Products search backfill is unfinished', async () => {
  const fx = await fixture();
  await fx.t.run(ctx => ctx.db.patch(fx.robeId, { productStatus: undefined }));
  await expectBlocked(fx, 'productSearch');
});

it('blocks go-live without an active selling branch, keeping the one go-live unused', async () => {
  const fx = await fixture();
  await fx.t.run(async ctx => {
    for (const id of [fx.resortId, fx.beachId]) await ctx.db.patch(id, { state: 'suspended' });
  });
  const report = await fx.checks();
  expect(report.branches).toEqual([]);
  expect(report.checks.find(row => row.id === 'sellingBranch')).toMatchObject({ severity: 'blocker', count: 0 });
  await expect(fx.owner.mutation(stock.goLive, { key: 'golive-empty', settingsRevision: 0, startModes: [] }))
    .rejects.toMatchObject({ data: { code: 'go_live_blocked' } });
  expect((await fx.settings()).stockGoLive).toBeUndefined();
});

it('says when there are more tills waiting than it counts', async () => {
  const fx = await fixture();
  await fx.t.run(async ctx => {
    for (let index = 0; index < 33; index++) await ctx.db.insert('tills', { key: 'payment' });
  });
  expect((await fx.checks()).checks.find(row => row.id === 'newPayments')).toMatchObject({ severity: 'blocker', count: 32, atLeast: true });
});

it('takes costs from opening stock at any branch and from purchase receipt lines', async () => {
  const fx = await fixture();
  const noCost = async () => (await fx.checks()).checks.find(row => row.id === 'noCost');
  // The robe's only cost is from opening stock at a branch that is now suspended.
  const suspendedId = await fx.t.run(async ctx => {
    const branchId = await seedTestBranch(ctx, 'old-kiosk');
    await ctx.db.patch(branchId, { state: 'suspended' });
    const movementId = await ctx.db.insert('stockMovements', {
      branchId, variantId: fx.robeId, delta: 2, before: 0, after: 2, kind: 'opening', sourceKey: 'kiosk-opening', actor: 'seed', createdAt: 1,
    });
    await ctx.db.insert('stockOperations', {
      branchId, kind: 'opening', actor: 'seed', actorLabel: 'seed', createdAt: 1,
      lines: [{ variantId: fx.robeId, quantity: 2, before: 0, after: 2, delta: 2, revision: 0, needsRecount: false, movementId, unitCost: 9000 }],
    });
    return branchId;
  });
  expect(await noCost()).toMatchObject({ severity: 'ok', count: 0 });

  // Without it, a purchase receipt line with a cost counts too; one without a cost doesn't.
  await fx.t.run(async ctx => {
    for (const row of await ctx.db.query('stockOperations').collect()) if (row.branchId === suspendedId) await ctx.db.delete(row._id);
  });
  expect(await noCost()).toMatchObject({ severity: 'warning', count: 1 });
  const line = await fx.t.run(async ctx => {
    const receiptId = await ctx.db.insert('supplierReceipts', {
      branchId: fx.beachId, reference: 'R-1', kind: 'direct', lineCount: 2, acceptedUnits: 2, rejectedUnits: 0, heldUnits: 0,
      hasExceptions: false, actorKey: 'seed', actorLabel: 'seed', createdAt: 1, revision: 0,
    });
    const line = { receiptId, branchId: fx.beachId, variantId: fx.robeId, item: { productName: 'Spa robe', variantLabel: 'Spa robe' }, accepted: 1, rejected: 0, corrected: 0, returned: 0 };
    await ctx.db.insert('supplierReceiptLines', line);
    return line;
  });
  expect(await noCost()).toMatchObject({ severity: 'warning', count: 1 });
  await fx.t.run(ctx => ctx.db.insert('supplierReceiptLines', { ...line, unitCost: 0 }));
  expect(await noCost()).toMatchObject({ severity: 'ok', count: 0 });
});
