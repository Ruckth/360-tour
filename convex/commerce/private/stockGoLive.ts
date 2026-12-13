import { ConvexError, convexToJson } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { appendRecordHistory } from '../../audit/model';
import { readStockPolicy, type StaffActor } from '../../auth/model';
import { listBranchesForAccess } from '../../branches/model';
import { readBudget, ReadBudgetExceeded } from '../../lib/readBudget';
import { STOCK_MODE_REASON_MAX, type StockSellMode } from '../../shared/commerce/stock';
import { sha256 } from '../../shared/displayTokens';
import type { CommerceSettings } from '../validators';
import { readCommerceSettings, settingsDocument } from './readSettings';
import { assertSaleSwitchRaise, paymentRolloutState, raisesSwitch } from './saleSwitchRaise';
import { editCommerceSettings } from './settings';
import { sellModeOf } from './stockAccess';
import { stockError, stockRead } from './stockLedger';

/**
 * Stock go-live: the checks before product sales start, and the one step that starts them. Every
 * read is bounded; a check whose read reaches its limit reports `unchecked` at its own severity and
 * never passes.
 */
export const GO_LIVE_LIMITS = {
  variants: 1000, levels: 2000, lotBalances: 1000, tracked: 500, grants: 200, openings: 1000,
};

/**
 * The share of the invocation's read budget no check may use: go-live still has to save the start
 * modes, the settings edit (its replay, revision and sale-switch reads) and the history row after them.
 * A check read that would cut into it stops, and the check reports `unchecked`.
 */
export const GO_LIVE_RESERVE = { documents: 500, ranges: 100, bytes: 1024 * 1024 };

export type GoLiveCheckId =
  | 'sellingBranch' | 'newPayments' | 'productSearch' | 'stockLead' | 'activeProducts' | 'lotsMatch' | 'neverStocked' | 'noCost';
export type GoLiveFix = 'branches' | 'checkoutRules' | 'stockRoles' | 'products' | 'lots' | 'openingStock' | 'costs';
export type GoLiveCheck = {
  id: GoLiveCheckId;
  severity: 'blocker' | 'warning' | 'ok';
  branchId?: Id<'branches'>;
  count?: number;
  /** The count is a lower bound: there are more than it says. */
  atLeast?: true;
  /** The read could not finish within its limits: not a pass. */
  unchecked?: true;
  fix: { kind: GoLiveFix };
};
type Outcome = { failed: boolean; count?: number; atLeast?: true };

/** A read that reached its limit, or would cut into the reserve. */
class LimitReached extends Error {}

function once<T>(load: () => Promise<T>) {
  let value: Promise<T> | undefined;
  return () => (value ??= load());
}

/** Everything the checks read: the report, and the policy rows go-live saves without reading them again. */
async function collectGoLive(ctx: QueryCtx, actor: StaffActor, current: CommerceSettings) {
  const budget = readBudget(ctx);
  /**
   * A check read only starts if it leaves the reserve whole, blockers included: a blocker that
   * would cut into it reports unchecked, which blocks, and go-live still has room to answer.
   */
  const room = (documents: number, bytesPerDocument: number, ranges = 1) =>
    budget.documents + documents <= budget.maxDocuments - GO_LIVE_RESERVE.documents &&
    budget.ranges + ranges <= budget.maxRanges - GO_LIVE_RESERVE.ranges &&
    budget.bytes + documents * bytesPerDocument <= budget.maxBytes - GO_LIVE_RESERVE.bytes;
  async function bounded<T>(limit: number, bytesPerDocument: number, read: (take: number) => Promise<T[]>) {
    if (!room(limit + 1, bytesPerDocument)) throw new LimitReached();
    const rows = await stockRead(ctx, () => read(limit + 1));
    if (rows.length > limit) throw new LimitReached();
    return rows;
  }

  const branches = (await listBranchesForAccess(ctx, actor)).filter(branch => branch.state === 'active');
  const policies = new Map<Id<'branches'>, Doc<'stockBranchPolicies'> | null>();
  for (const branch of branches) policies.set(branch._id, await stockRead(ctx, () => readStockPolicy(ctx, branch._id)));

  const variants = once(() => bounded(GO_LIVE_LIMITS.variants, 1024, take => ctx.db.query('productVariants')
    .withIndex('by_active_product', q => q.eq('status', 'active').eq('productStatus', 'active')).take(take)));
  const tracked = once(() => bounded(GO_LIVE_LIMITS.tracked, 512, take => ctx.db.query('stockTracking').take(take)));
  const levels = new Map(branches.map(branch => [branch._id, once(() => bounded(GO_LIVE_LIMITS.levels, 512, take =>
    ctx.db.query('stockLevels').withIndex('by_branchId_and_needsRecount', q => q.eq('branchId', branch._id)).take(take)))]));
  const levelsAt = (branchId: Id<'branches'>) => levels.get(branchId)!();

  const checks: GoLiveCheck[] = [];
  // Sequential on purpose: blockers read first, and the warnings only read what is left above the reserve.
  async function check(id: GoLiveCheckId, severity: 'blocker' | 'warning', fix: GoLiveFix, run: () => Promise<Outcome>, branchId?: Id<'branches'>) {
    const base = { id, fix: { kind: fix }, ...(branchId ? { branchId } : {}) };
    try {
      const { failed, count, atLeast } = await run();
      checks.push({ ...base, severity: failed ? severity : 'ok', ...(count !== undefined ? { count } : {}), ...(atLeast ? { atLeast } : {}) });
    } catch (error) {
      if (!(error instanceof LimitReached || error instanceof ReadBudgetExceeded)) throw error;
      checks.push({ ...base, severity, unchecked: true });
    }
  }

  // Blockers.
  await check('sellingBranch', 'blocker', 'branches', async () => ({ failed: branches.length === 0, count: branches.length }));
  await check('newPayments', 'blocker', 'checkoutRules', async () => {
    // Three till ranges of at most 33 rows each (paymentTillsAtRevision).
    if (!room(3 * 33, 2 * 1024, 3)) throw new LimitReached();
    const rollout = await paymentRolloutState(ctx, current);
    return { failed: !rollout.ready, ...(rollout.pending ? { count: rollout.pending } : {}), ...(rollout.more ? { atLeast: true as const } : {}) };
  });
  if (current.saleSwitches.products !== 'everyone') {
    // Go-live raises Products, which needs the catalog search backfill finished (assertSaleSwitchRaise).
    await check('productSearch', 'blocker', 'products', async () => {
      if (!room(1, 1024)) throw new LimitReached();
      const unindexed = await stockRead(ctx, () => ctx.db.query('productVariants').withIndex('by_active_product', q =>
        q.eq('status', 'active').eq('productStatus', undefined)).first());
      return { failed: unindexed !== null };
    });
  }
  for (const branch of branches) {
    await check('stockLead', 'blocker', 'stockRoles', async () => {
      const grants = await bounded(GO_LIVE_LIMITS.grants, 512, take =>
        ctx.db.query('stockGrants').withIndex('by_branch_staff', q => q.eq('branchId', branch._id)).take(take));
      const staff = [];
      for (const grant of grants.filter(row => row.roles.lead)) {
        if (!room(1, 2 * 1024)) throw new LimitReached();
        staff.push(await stockRead(ctx, () => ctx.db.get(grant.staffGrantId)));
      }
      // As for approvers: only bound staff still assigned to the branch (or owners) look after it.
      const leads = staff.filter(row => row?.tokenIdentifier && (row.role === 'owner' || row.branchIds.includes(branch._id))).length;
      return { failed: leads === 0, count: leads };
    }, branch._id);
  }
  await check('activeProducts', 'blocker', 'products', async () => {
    try {
      const rows = await variants();
      return { failed: rows.length === 0, count: rows.length };
    } catch (error) {
      // More than the limit is still at least one.
      if (error instanceof LimitReached) return { failed: false, count: GO_LIVE_LIMITS.variants, atLeast: true };
      throw error;
    }
  });
  for (const branch of branches) {
    await check('lotsMatch', 'blocker', 'lots', async () => {
      const items = await tracked();
      if (!items.length) return { failed: false, count: 0 };
      const [lots, rows] = await Promise.all([
        bounded(GO_LIVE_LIMITS.lotBalances, 512, take => ctx.db.query('stockLotBalances')
          .withIndex('by_branchId_and_inStock_and_expiresAt', q => q.eq('branchId', branch._id).eq('inStock', true)).take(take)),
        levelsAt(branch._id),
      ]);
      // The same rule checkout applies (stockAvailability): in-stock lots add up to the branch balance.
      const lotSums = new Map<Id<'productVariants'>, number>();
      for (const lot of lots) lotSums.set(lot.variantId, (lotSums.get(lot.variantId) ?? 0) + lot.onHand);
      const onHand = new Map(rows.map(row => [row.variantId, row.onHand]));
      const differ = items.filter(item => (onHand.get(item.variantId) ?? 0) !== (lotSums.get(item.variantId) ?? 0)).length;
      return { failed: differ > 0, count: differ || items.length };
    }, branch._id);
  }

  // Warnings.
  for (const branch of branches) {
    await check('neverStocked', 'warning', 'openingStock', async () => {
      const [items, rows] = await Promise.all([variants(), levelsAt(branch._id)]);
      const stocked = new Set(rows.map(row => row.variantId));
      const never = items.filter(item => !stocked.has(item._id)).length;
      return { failed: never > 0, count: never };
    }, branch._id);
  }
  await check('noCost', 'warning', 'costs', async () => {
    // One shop-wide source for each kind of cost: opening-stock operations at any branch, then purchase receipt lines.
    const missing = new Set((await variants()).map(item => item._id));
    if (missing.size) {
      if (!room(1, 16 * 1024)) throw new LimitReached();
      budget.range();
      let read = 0;
      for await (const operation of ctx.db.query('stockOperations').withIndex('by_kind', q => q.eq('kind', 'opening'))) {
        if (++read > GO_LIVE_LIMITS.openings || !room(1, 16 * 1024)) throw new LimitReached();
        budget.document(operation);
        budget.assert();
        for (const line of operation.lines) if (line.unitCost !== undefined) missing.delete(line.variantId);
        if (!missing.size) break;
      }
    }
    for (const variantId of [...missing]) {
      if (!room(1, 4 * 1024)) throw new LimitReached();
      const costed = await stockRead(ctx, () => ctx.db.query('supplierReceiptLines')
        .withIndex('by_variantId_and_unitCost', q => q.eq('variantId', variantId).gte('unitCost', 0)).first());
      if (costed) missing.delete(variantId);
    }
    return { failed: missing.size > 0, count: missing.size };
  });

  const report = {
    settingsRevision: current.revision,
    products: current.saleSwitches.products,
    live: current.stockGoLive ? goLiveResult(current.stockGoLive) : null,
    branches: branches.map(branch => {
      const policy = policies.get(branch._id) ?? null;
      return {
        branchId: branch._id, name: branch.name, sellMode: sellModeOf(policy),
        blockUnlocked: policy?.blockUnlockedAt !== undefined, policyRevision: policy?.revision ?? 0,
      };
    }),
    checks,
  };
  return { report, policies };
}

export async function readGoLiveChecks(ctx: QueryCtx, actor: StaffActor) {
  return (await collectGoLive(ctx, actor, await readCommerceSettings(ctx))).report;
}

function goLiveResult({ at, by, products, startModes }: NonNullable<CommerceSettings['stockGoLive']>) {
  return { status: 'live' as const, at, by, products, startModes };
}

const DEFAULT_REASON = 'Desk rehearsal';
/** Go-live's own settings-edit keys: no Checkout rules save can share one, or stand in for its write. */
const goLiveClientKey = (key: string) => `stock-go-live:${key}`;

/**
 * Starts stock selling, once, in one transaction: re-runs the checks and refuses while anything
 * blocks, saves each selling branch's start mode, raises the Products sale switch through the same
 * settings edit and checks as Settings › Checkout rules, records `stockGoLive` and one history row.
 * The same key returns the first result; any other key after go-live is refused.
 */
export async function startStockSelling(ctx: MutationCtx, actor: StaffActor, args: {
  key: string; settingsRevision: number; products?: 'managers' | 'everyone'; reason?: string;
  startModes: { branchId: Id<'branches'>; expectedRevision: number; sellMode?: StockSellMode }[];
}) {
  if (!/^[A-Za-z0-9:_-]{1,100}$/.test(args.key)) stockError('INVALID_STOCK_KEY', 'Use a valid operation key.');
  const settings = await readCommerceSettings(ctx);
  if (settings.stockGoLive) {
    if (settings.stockGoLive.key === args.key) return goLiveResult(settings.stockGoLive);
    stockError('already_live', 'Stock selling is already live.');
  }
  const reason = args.reason === undefined ? DEFAULT_REASON : args.reason.trim();
  if (!reason) stockError('reason_required', 'Choose a reason first.');
  if (reason.length > STOCK_MODE_REASON_MAX) stockError('reason_too_long', `Keep the reason within ${STOCK_MODE_REASON_MAX} characters.`);

  const { report, policies } = await collectGoLive(ctx, actor, settings);
  const blockers = report.checks.filter(row => row.severity === 'blocker');
  if (blockers.length) throw new ConvexError({ code: 'go_live_blocked', message: 'Fix what blocks stock selling first.', blockers });

  const chosen = new Map(args.startModes.map(row => [row.branchId, row]));
  if (chosen.size !== args.startModes.length || chosen.size !== report.branches.length || report.branches.some(row => !chosen.has(row.branchId))) {
    stockError('go_live_branches', 'The branches changed. Reload the checks and try again.');
  }
  const at = Date.now();
  const startModes: { branchId: Id<'branches'>; sellMode: StockSellMode }[] = [];
  for (const branch of report.branches) {
    const { expectedRevision, sellMode = 'warn' } = chosen.get(branch.branchId)!;
    // Read by the checks in this transaction.
    const policy = policies.get(branch.branchId) ?? null;
    if ((policy?.revision ?? 0) !== expectedRevision) stockError('STALE_STOCK_POLICY', 'This branch policy changed. Reload and try again.');
    if (sellMode === 'block' && policy?.blockUnlockedAt === undefined) {
      stockError('stock_mode_locked', `Count the whole ${branch.name} before using Block.`, { branchName: branch.name });
    }
    const values = { sellMode, revision: expectedRevision + 1, changedBy: actor.tokenIdentifier, changedAt: at };
    if (policy) await ctx.db.patch(policy._id, values);
    else await ctx.db.insert('stockBranchPolicies', { ...values, branchId: branch.branchId, directOrder: false, directReceipt: false });
    startModes.push({ branchId: branch.branchId, sellMode });
  }

  // Go-live raises Products; it never lowers a level the owner already set higher.
  const requested = args.products ?? 'managers';
  const products = raisesSwitch(settings.saleSwitches.products, requested) ? requested : settings.saleSwitches.products;
  const stockGoLive = { at, by: actor.email, key: args.key, products, startModes };
  // The settings audit keeps the go-live metadata and a fingerprint of the start modes, which the
  // go-live record and the history row keep in full: a shop with many branches stays within its size.
  const startModesSha256 = await sha256(JSON.stringify(convexToJson(startModes)));
  await editCommerceSettings(ctx, actor, {
    kind: 'updateSettings', expectedRevision: args.settingsRevision, clientKey: goLiveClientKey(args.key), reason,
    input: { operation: 'stockGoLive', switches: { products: requested }, startModesSha256 },
  }, async current => {
    const saleSwitches = { ...current.saleSwitches, products };
    await assertSaleSwitchRaise(ctx, current, saleSwitches);
    return { saleSwitches, stockGoLive };
  }, undefined, {
    stockGoLive: live => ({ at: live.at, by: live.by, key: live.key, products: live.products, branches: live.startModes.length, startModesSha256 }),
  });
  // The settings edit returns an earlier receipt for a key it has seen; go-live succeeds only once its own record is saved.
  if ((await settingsDocument(ctx))?.stockGoLive?.key !== args.key) throw new Error('The stock go-live record was not saved'); // invariant-only: the settings edit must write it

  const warnings = report.checks.filter(row => row.severity === 'warning')
    .map(({ id, branchId, count, unchecked }) => ({ id, ...(branchId ? { branchId } : {}), ...(count !== undefined ? { count } : {}), ...(unchecked ? { unchecked } : {}) }));
  await appendRecordHistory(ctx, {
    entityType: 'stockGoLive', entityId: 'default', actor: actor.email, kind: 'stock_go_live', reason,
    before: { products: settings.saleSwitches.products, startModes: report.branches.map(({ branchId, sellMode }) => ({ branchId, sellMode })) },
    after: { products, startModes, warnings },
  });
  return goLiveResult(stockGoLive);
}
