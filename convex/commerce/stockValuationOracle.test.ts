// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import schema from '../schema';
import { proportionalValue, valueAt, type OpenAmount, type UnitCost } from '../shared/commerce/stockCost';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { writeStockMovement, type StockMovementInput } from './private/stockLedger';
import { resolveCommerceSettings } from './validators';

/*
 * The cost engine against a re-run. Random histories (receipts with and without a price, sales, customer and supplier
 * returns, counts, transfers, deficits filled past a small per-call cap, one method change) post through the real
 * commands, and costs are entered for listed rows as they go. After every step each branch's value must be what a
 * re-run of the same history gives with every entered cost known from the start.
 *
 * The re-run (`replay`) takes as given only what the engine decides once and keeps: each inbound row's value when it
 * came in (replaced by its entered cost), each deficit's estimate, and the balance rows a method change writes (an
 * estimate is what it came in at; issued units keep their cost). It values every outbound itself by the documented
 * rules: FIFO drains oldest first (a supplier return from its receipt first); moving average issues at the average,
 * rounded half up, all of it on the last unit, and a supplier return at its receipt's own cost, never more than the
 * stock is worth; an inbound fills deficits first at its own cost.
 *
 * Bounds. FIFO is exact, but for one accepted split: an issue while deficits wait for the scheduled fill can take units
 * set aside for them, so the value splits differently between it and the fill, and may round a satang apart per such
 * issue until the branch runs out (`split`).
 *
 * Moving average rounds each take, so the two runs may drift apart by rounding: one satang per rounded step (an issue,
 * return, inbound row that fills deficits and each of its fills, or entered cost; an inbound row that fills none adds
 * its value as it is), where an issue of q of Q units first takes q/Q of the drift before it with it. Supplier returns
 * are capped at the stock's value, and the engine redoes the last return's cap when a cost comes in (its pool), so a
 * single return since the branch last ran out is exact. When a later return replaces that pool, the earlier return's
 * cap stays as the engine had it: from then on the engine's value moves from this run's by what that return took past
 * the stock's value in the engine then, less what it takes past it in this run, shrunk by later issues like the
 * drift. A later stop at zero (a capped return, a pool or an entered cost held at zero) can take back part or all of
 * that difference, never more: so the engine's value lies between this run's and this run's plus the differences,
 * those that put it higher summed apart from those that put it lower (`above`, `below`), give or take the drift. The
 * value is never below zero.
 *
 * Needs a cost must list exactly the estimates that still move the value: an exact re-run (no rounding) with the row
 * one satang a unit dearer moves the branch's value by more than a millionth of a satang, the engine's own line for a
 * share that no longer counts. A cap makes that derivative zero while a larger change still moves the value, so the
 * listing is checked only while nothing since the branch last ran out was capped.
 *
 * At the end the same ledger goes through the backfill, which must value the item from its history (not set it aside)
 * as this re-run does under the method then in force, with no costs entered. The one known exception (#300): when the
 * live run priced a customer return below zero (it takes what is left of its sale's cost, which a deficit fill can
 * lower after an earlier return of that sale took the estimate), the backfill may set the item aside instead.
 *
 * STOCK_ORACLE_SEEDS=200 runs seeds 1–200 for both methods (to hunt), STOCK_ORACLE_ONLY=3,11 just those, and
 * STOCK_ORACLE_STEPS=150 longer histories; the default runs a fixed few at 60 steps, and a few longer ones pinned for
 * what they once found.
 */

vi.mock('../shared/commerce/stockCost', async importOriginal => ({
  ...await importOriginal<typeof import('../shared/commerce/stockCost')>(),
  // A small cap, so receipts leave deficits to the scheduled fill and later movements land in between.
  STOCK_FILLS_PER_CALL: 3,
}));

const modules = import.meta.glob('/convex/**/*.ts');
const sv = api.commerce.stockValuation;
const transfers = api.commerce.stockExpansion;
const OWNER = 'oracle-owner@example.com';
const all = { requester: true, approver: true, buyer: true, receiver: true, lead: true };
type Method = 'fifo' | 'average';
type Branch = Id<'branches'>;
type RowId = Id<'stockValuationLayers'>;

vi.setConfig({ testTimeout: 600_000 });
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); });

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: OWNER, emailVerified: true, tokenIdentifier: 'oracle-owner' });
  const ids = await t.run(async ctx => {
    const beach = await seedTestBranch(ctx, 'beach-shop');
    const town = await seedTestBranch(ctx, 'town-shop');
    const ownerGrant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', OWNER)).unique())!;
    const now = Date.now();
    for (const branchId of [beach, town]) {
      await ctx.db.insert('stockGrants', { staffGrantId: ownerGrant._id, branchId, roles: all, revision: 1, changedBy: 'seed', changedAt: now });
      await ctx.db.insert('stockBranchPolicies', { branchId, directOrder: true, directReceipt: true, revision: 1, changedBy: 'seed', changedAt: now });
    }
    const settings = resolveCommerceSettings(null);
    await ctx.db.insert('commerceSettings', { key: 'default', ...settings, paymentsMode: 'attempts', saleSwitches: { ...settings.saleSwitches, products: 'everyone' } });
    const categoryId = await ctx.db.insert('productCategories', { name: 'Spa', sort: 0 });
    const productId = await ctx.db.insert('products', {
      categoryId, name: 'Spa stock', status: 'active', vatProfile: 'standard', options: [], minPrice: 30000, maxPrice: 30000, variantCount: 1, sort: 0, revision: 0,
    });
    const mask = await ctx.db.insert('productVariants', {
      productId, optionValueIds: [], label: 'Face mask', sku: 'MASK-1', normalizedSku: 'mask-1', productName: 'Face mask', productStatus: 'active',
      searchText: 'Face mask MASK-1', price: 30000, status: 'active', revision: 0, stockUnit: 'piece',
    });
    return { beach, town, mask };
  });
  return { t, owner, ...ids };
}
type Fixture = Awaited<ReturnType<typeof setup>>;

// ---- The re-run ----

type Event =
  /** An inbound row of `movementId`: its units and the value it came in at. */
  | { kind: 'in'; branch: Branch; movementId: Id<'stockMovements'>; rowId: RowId; quantity: number; value: number }
  /**
   * An issue; `estimate` is the value its part past on-hand was estimated at; `duringFill` when deficits were waiting
   * for the scheduled fill as it posted.
   */
  | { kind: 'out'; branch: Branch; movementId: Id<'stockMovements'>; quantity: number; estimate: number; duringFill: boolean }
  /**
   * A supplier return of `rowId`'s receipt. `engineCapped` when the engine's own return was capped at the stock's
   * value; `engineClip` how far below zero the engine's pool from the return before stood when this one replaced it.
   */
  | {
    kind: 'back'; branch: Branch; movementId: Id<'stockMovements'>; quantity: number; rowId: RowId; estimate: number; duringFill: boolean;
    engineCapped: boolean; engineClip: number;
  }
  /** An entered cost; `engineCapped` when it didn't move the value linearly (the pool capped it, or held it at zero). */
  | { kind: 'enter'; branch: Branch; engineCapped: boolean }
  /** A method change: the branch restarts from the balance rows it wrote and the deficits still open. */
  | { kind: 'restart'; branch: Branch; method: Method; stock: { rowId: RowId; quantity: number; value: number }[]; deficits: OpenAmount[] };

type Lot = OpenAmount & { rowId: RowId };
type BranchRun = {
  method: Method; lots: Lot[]; free: { quantity: number; value: number }; deficits: OpenAmount[];
  /**
   * Moving average: how far the two runs' rounding can have drifted apart, in satang. Each rounded step adds one; an
   * issue of q of Q shrinks what came before by q/Q (it takes that share of any error with it). Zero when it runs out.
   */
  steps: number;
  /** How far the last supplier return took past the stock's value in this run (0 if it didn't), shrunk like `steps`. */
  clip: number;
  /**
   * What the engine can't redo: when a supplier return replaces the pool of the one before, that earlier return's cap
   * stays as the engine had it, so the engine's value moves from this run's by the engine's clip then less this run's.
   * Each replaced pool adds its difference to `above` (engine higher) or `below` (engine lower, negative); issues
   * shrink both like `steps`. A later stop at zero only takes the engine's value back toward this run's.
   */
  above: number;
  below: number;
  /** A cap (in either run) or an entered cost the value didn't follow linearly, since the branch last ran out. */
  kinked: boolean;
  /**
   * FIFO: issues while deficits waited for the scheduled fill. Such an issue can take units set aside for them: the
   * same units leave, but the value splits differently between it and the fill, so rounding may differ by a satang.
   */
  split: number;
};

/**
 * Rounded: the ledger's half-up rule for a share of a value (all of it for the last unit). Exact: real numbers, to
 * measure how far a row's cost moves the value without rounding in the way.
 */
const ROUNDED = { share: proportionalValue, at: valueAt };
const EXACT = {
  share: (value: number, part: number, whole: number) => part === whole ? value : (value * part) / whole,
  at: (cost: UnitCost, quantity: number) => (cost.value * quantity) / cost.quantity,
};

function replay(events: Event[], method: Method, costs: Map<RowId, number>, math = ROUNDED) {
  const runs = new Map<Branch, BranchRun>();
  const receipts = new Map<RowId, UnitCost>();
  const run = (branch: Branch) => {
    if (!runs.has(branch)) runs.set(branch, { method, lots: [], free: { quantity: 0, value: 0 }, deficits: [], steps: 0, clip: 0, above: 0, below: 0, kinked: false, split: 0 });
    return runs.get(branch)!;
  };
  const valued = (rowId: RowId, quantity: number, value: number) => costs.has(rowId) ? costs.get(rowId)! * quantity : value;
  const onHand = (branch: BranchRun) => branch.method === 'fifo' ? branch.lots.reduce((sum, lot) => sum + lot.remainingQty, 0) : branch.free.quantity;
  /** Oldest first: each row gives its share of what it holds. */
  const drain = (branch: BranchRun, rows: Lot[], quantity: number) => {
    let left = quantity;
    for (const row of rows) {
      const take = Math.min(left, row.remainingQty);
      if (take <= 0) continue;
      const value = math.share(row.remainingValue, take, row.remainingQty);
      row.remainingQty -= take;
      row.remainingValue -= value;
      left -= take;
    }
    branch.lots = branch.lots.filter(lot => lot.remainingQty > 0);
  };
  const reset = (branch: BranchRun) => Object.assign(branch, { steps: 0, clip: 0, above: 0, below: 0, kinked: false, split: 0 });
  const ranOut = (branch: BranchRun) => {
    if (onHand(branch) === 0) reset(branch);
  };
  for (const event of events) {
    const branch = run(event.branch);
    if (event.kind === 'in') {
      const rest = { quantity: event.quantity, value: valued(event.rowId, event.quantity, event.value) };
      receipts.set(event.rowId, { ...rest });
      // Deficits first, oldest first, at the inbound's own cost; their estimates leave with them. Each fill rounds, and
      // so does setting stock aside for fills the engine leaves to the scheduled run; a row that fills nothing doesn't.
      let fills = 0;
      for (const row of branch.deficits) {
        const quantity = Math.min(rest.quantity, -row.remainingQty);
        if (quantity <= 0) break;
        const value = math.share(rest.value, quantity, rest.quantity);
        rest.quantity -= quantity;
        rest.value -= value;
        row.remainingValue -= math.share(row.remainingValue, quantity, -row.remainingQty);
        row.remainingQty += quantity;
        fills++;
      }
      branch.deficits = branch.deficits.filter(row => row.remainingQty < 0);
      if (fills > 0) branch.steps += fills + 1;
      if (rest.quantity > 0) {
        if (branch.method === 'fifo') branch.lots.push({ rowId: event.rowId, remainingQty: rest.quantity, remainingValue: rest.value });
        else branch.free = { quantity: branch.free.quantity + rest.quantity, value: branch.free.value + rest.value };
      }
    } else if (event.kind === 'out' || event.kind === 'back') {
      const held = onHand(branch);
      const covered = Math.min(event.quantity, held);
      if (covered > 0) {
        if (branch.method === 'fifo') {
          branch.steps++;
          if (event.duringFill) branch.split++;
          const first = event.kind === 'back' ? branch.lots.find(lot => lot.rowId === event.rowId) : undefined;
          drain(branch, first ? [first, ...branch.lots.filter(lot => lot !== first)] : branch.lots, covered);
        } else {
          let taken = math.share(branch.free.value, covered, held);
          if (event.kind === 'back' && covered < held) {
            // A supplier return leaves at its receipt's own cost, never more than the stock is worth. It replaces the
            // engine's pool of the return before: that return's cap is now fixed as the engine had it.
            const want = math.at(receipts.get(event.rowId)!, covered);
            const difference = event.engineClip - branch.clip;
            if (difference > 0) branch.above += difference;
            else branch.below += difference;
            branch.clip = Math.max(0, want - branch.free.value);
            // At or past the stock's value a dearer cost would take no more: the value no longer follows the cost.
            if (want >= branch.free.value || event.engineCapped) branch.kinked = true;
            taken = Math.min(want, branch.free.value);
            branch.steps++;
          } else {
            // An issue at the average takes its share of every earlier difference, and rounds once more.
            const kept = 1 - covered / held;
            branch.steps = branch.steps * kept + 1;
            branch.clip *= kept;
            branch.above *= kept;
            branch.below *= kept;
          }
          branch.free = { quantity: branch.free.quantity - covered, value: branch.free.value - taken };
        }
      }
      if (event.quantity > covered) branch.deficits.push({ remainingQty: covered - event.quantity, remainingValue: -event.estimate });
      if (held > 0) ranOut(branch);
    } else if (event.kind === 'enter') {
      branch.steps++;
      if (event.engineCapped) branch.kinked = true;
    } else {
      branch.method = event.method;
      const stock = event.stock.map(row => ({ rowId: row.rowId, remainingQty: row.quantity, remainingValue: valued(row.rowId, row.quantity, row.value) }));
      for (const lot of stock) receipts.set(lot.rowId, { quantity: lot.remainingQty, value: lot.remainingValue });
      branch.lots = event.method === 'fifo' ? stock : [];
      branch.free = stock.reduce((sum, lot) => ({ quantity: sum.quantity + lot.remainingQty, value: sum.value + lot.remainingValue }), { quantity: 0, value: 0 });
      branch.deficits = event.deficits.map(row => ({ ...row }));
      reset(branch);
    }
  }
  return (branch: Branch) => {
    const state = run(branch);
    const stock = state.method === 'fifo'
      ? state.lots.reduce((sum, lot) => ({ quantity: sum.quantity + lot.remainingQty, value: sum.value + lot.remainingValue }), { quantity: 0, value: 0 })
      : state.free;
    return {
      quantity: stock.quantity + state.deficits.reduce((sum, row) => sum + row.remainingQty, 0),
      value: stock.value + state.deficits.reduce((sum, row) => sum + row.remainingValue, 0),
      steps: state.steps, above: state.above, below: state.below, kinked: state.kinked, split: state.split,
    };
  };
}

/**
 * How far a row's cost moves a branch's value: the exact re-run with the row one satang a unit dearer, less the exact
 * re-run as it is (its units still in the value, or its share of an average, negative after a return past it).
 */
function costMoves(events: Event[], method: Method, costs: Map<RowId, number>, rowId: RowId, branch: Branch) {
  const input = events.flatMap(event => event.kind === 'in' && event.rowId === rowId ? [event]
    : event.kind === 'restart' ? event.stock.filter(row => row.rowId === rowId) : []);
  if (!input.length) return 0;
  const unit = (costs.get(rowId) ?? input[0].value / input[0].quantity);
  const at = (cost: number) => replay(events, method, new Map([...costs, [rowId, cost]]), EXACT)(branch).value;
  return at(unit + 1) - at(unit);
}

// ---- The history ----

function random(seed: number) {
  let state = seed;
  return (n: number) => (state = (state * 48_271) % 2_147_483_647) % n;
}

async function history(seed: number, method: Method, steps: number, skew: boolean) {
  const fx: Fixture = await setup();
  const { t, owner, mask } = fx;
  const branches = [fx.beach, fx.town];
  const pick = random(seed * 7_919 + (method === 'fifo' ? 1 : 2));
  // A unit price. Skewed prices (STOCK_ORACLE_SKEW=1, to hunt caps) are very cheap or very dear, so returns at an
  // estimate often take more than the stock is worth.
  const price = () => skew ? (pick(2) ? 1 + pick(50) : 1_000 + pick(9_000)) : 100 + pick(900);
  let keys = 0;
  const key = (prefix: string) => `${prefix}-${++keys}`;
  const view = await owner.query(sv.overview, { branchId: fx.beach });
  if (!view.canRead) throw new Error('The owner reads costs');
  await owner.mutation(sv.start, { method, reason: 'Accountant confirmed', settingsRevision: view.settingsRevision, key: 'start' });
  await t.finishAllScheduledFunctions(vi.runAllTimers);

  const events: Event[] = [];
  const costs = new Map<RowId, number>();
  const trueCost = new Map<RowId, number>();
  const sales: { branch: Branch; id: Id<'stockMovements'>; left: number }[] = [];
  const received: { branch: Branch; id: Id<'stockMovements'>; rowId: RowId; left: number }[] = [];
  const seen = {
    pending: 0, engineCapped: 0, kinked: 0, slackCompared: 0, slackTakenBack: 0, splitCompared: 0, poolReplaced: 0, entered: 0, returned: 0, transfers: 0, compared: 0,
    listingChecks: 0, maxDiff: 0, maxSlackDiff: 0, maxSlack: 0, maxSteps: 0, switched: false, backfillCompared: 0, setAsideForReturn: 0, setAsideReturnGone: 0,
  };

  const layers = () => t.run(ctx => ctx.db.query('stockValuationLayers').collect());
  const totalsAt = (branch: Branch) => t.run(ctx => ctx.db.query('stockValues')
    .withIndex('by_branchId_and_variantId', q => q.eq('branchId', branch).eq('variantId', mask)).unique());
  const branchRows = (rows: Doc<'stockValuationLayers'>[], id: Id<'stockMovements'>) =>
    rows.filter(row => row.movementId === id && row.scope === 'branch').sort((a, b) => a._creationTime - b._creationTime);
  const move = async (branch: Branch, delta: number, kind: StockMovementInput['kind'], extra: Partial<StockMovementInput> = {}) =>
    (await t.run(ctx => writeStockMovement(ctx, {
      branchId: branch, variantId: mask, delta, kind, actor: 'test', sourceKey: key(kind), allowNegative: delta < 0, ...extra,
    }))).movementId;
  /** The inbound rows a movement wrote, as the re-run's input. */
  const inbound = async (branch: Branch, id: Id<'stockMovements'>) => {
    for (const row of branchRows(await layers(), id).filter(item => item.quantity > 0)) {
      events.push({ kind: 'in', branch, movementId: id, rowId: row._id, quantity: row.quantity, value: row.value });
    }
  };
  const estimateOf = (rows: Doc<'stockValuationLayers'>[]) => -(rows.find(row => row.source === 'deficit')?.value ?? 0);
  const receiveAt = async (branch: Branch, quantity: number, unitCost?: number) => {
    const posted = await owner.mutation(api.commerce.purchasing.receiveWithoutOrder, {
      branchId: branch, reason: 'Delivery', operationKey: key('receipt'), lines: [{ variantId: mask, accepted: quantity, ...(unitCost === undefined ? {} : { unitCost }) }],
    });
    const line = (await t.run(ctx => ctx.db.query('supplierReceiptLines').withIndex('by_receiptId', q => q.eq('receiptId', posted.id as Id<'supplierReceipts'>)).first()))!;
    const [row] = branchRows(await layers(), line.movementId!);
    received.push({ branch, id: line.movementId!, rowId: row._id, left: quantity });
    if (unitCost === undefined) trueCost.set(row._id, price());
    events.push({ kind: 'in', branch, movementId: line.movementId!, rowId: row._id, quantity, value: row.value });
  };

  const trace: string[] = [];
  const name = (at: Branch) => at === fx.beach ? 'beach' : 'town';

  /**
   * Each branch against the re-run of `against`: its units exactly; its value never below zero, and within the bound
   * (FIFO exact; moving average the rounding drift, around a range from the re-run's value under live valuation: what
   * an earlier return's cap may leave, toward its side only);
   * and, when settled and nothing since the branch last ran out was capped, Needs a cost lists exactly the estimates
   * whose cost still moves the value.
   */
  async function check(label: string, against: Event[], from: Method, known: Map<RowId, number>, settled: boolean, run: 'live' | 'backfill') {
    const expected = replay(against, from, known);
    const rows = await layers();
    for (const at of branches) {
      const engine = await totalsAt(at);
      if (engine?.pending) continue;
      const want = expected(at);
      const where = `${label} at ${name(at)}`;
      const got = { quantity: engine?.quantity ?? 0, value: engine?.value ?? 0 };
      expect(got.quantity, where).toBe(want.quantity);
      if (got.quantity >= 0) expect(got.value, `${where}: value below zero`).toBeGreaterThanOrEqual(0);
      if (got.quantity === 0) expect(got.value, where).toBe(0);
      // No cost is entered in the backfill's run, so no cap there depends on one: rounding is all that may differ.
      const fifo = (engine?.method ?? from) === 'fifo';
      const slack = run === 'live' && !fifo ? { above: want.above, below: want.below } : { above: 0, below: 0 };
      const bound = fifo ? want.split : want.steps;
      // How far the engine sits outside the range the slack allows (it may sit anywhere between its two sides).
      const offset = got.value - want.value;
      const diff = Math.max(0, offset - slack.above, slack.below - offset);
      expect(diff, `${where}: engine ${got.value}, re-run ${want.value}, slack ${slack.below.toFixed(2)} to ${slack.above.toFixed(2)}, bound ${bound}`).toBeLessThanOrEqual(bound);
      if (run === 'backfill') seen.backfillCompared++;
      else {
        seen.compared++;
        if (want.kinked) seen.kinked++;
        if (want.split > 0) seen.splitCompared++;
        // The two clips shrink by different arithmetic (an exponent, a product), so equal clips leave float noise.
        if (slack.above - slack.below > 1e-6) {
          seen.slackCompared++;
          seen.maxSlackDiff = Math.max(seen.maxSlackDiff, diff);
          seen.maxSlack = Math.max(seen.maxSlack, slack.above, -slack.below);
          // A later stop at zero took part of the difference back: the differences' full sum misses by more than the drift.
          if (Math.abs(offset - slack.above - slack.below) > bound) seen.slackTakenBack++;
        } else seen.maxDiff = Math.max(seen.maxDiff, diff);
        if (from === 'average') seen.maxSteps = Math.max(seen.maxSteps, want.steps);
      }
      if (!settled || want.kinked) continue;
      // Needs a cost lists exactly the estimates whose cost still moves the value.
      if (run === 'live') seen.listingChecks++;
      for (const row of rows.filter(item => item.scope === 'branch' && item.branchId === at && item.cost !== 'actual' && item.remainingQty >= 0)) {
        // The engine's line: a row moving the value by a millionth of a unit's worth or less is off the list.
        const moves = Math.abs(costMoves(against, from, known, row._id, at)) > 1e-6;
        expect(row.listed, `${where}: row ${row._id} (${row.source}, ${row.remainingQty} left, share ${row.averageUnits}) moves the value: ${moves}`).toBe(moves);
      }
      expect(engine?.needsCost ?? false, where).toBe(rows.some(row => row.branchId === at && row.listed));
    }
  }
  for (let step = 0; step < steps; step++) {
    const eventsBefore = events.length;
    const branch = branches[pick(2)];
    const action = pick(100);
    const total = await totalsAt(branch);
    const onHand = total?.quantity ?? 0;
    const label = `seed ${seed} ${method} step ${step}`;
    const duringFill = Boolean(total?.pending);
    if (action < 20) await receiveAt(branch, 1 + pick(6), price());
    else if (action < 34) await receiveAt(branch, 1 + pick(6));
    else if (action < 60) {
      // A busy spell now and then: one-unit sales in a row, so deficits pile up past the per-call fill cap.
      for (let sale = 0, count = pick(3) ? 1 : 4 + pick(4); sale < count; sale++) {
        const quantity = count > 1 ? 1 : 1 + pick(5);
        const id = await move(branch, -quantity, 'sale');
        sales.push({ branch, id, left: quantity });
        events.push({ kind: 'out', branch, movementId: id, quantity, estimate: estimateOf(branchRows(await layers(), id)), duringFill });
      }
    } else if (action < 68) {
      const candidates = received.filter(item => item.branch === branch && item.left > 0);
      if (!candidates.length) continue;
      const receipt = candidates[pick(candidates.length)];
      const quantity = 1 + pick(receipt.left);
      receipt.left -= quantity;
      const before = await t.run(ctx => ctx.db.get('stockValuationLayers', receipt.rowId));
      const free = Math.max(0, total?.quantity ?? 0);
      // The engine's pool from the return before, which this one replaces: how far below zero it stands now.
      const pool = total?.averagePool;
      const engineClip = pool ? Math.max(0, -pool.lin * Math.exp(pool.at - (total.averageLog ?? 0))) : 0;
      if (pool) seen.poolReplaced++;
      const id = await move(branch, -quantity, 'supplier_return', { originalMovementId: receipt.id });
      const rows = branchRows(await layers(), id);
      const covered = Math.min(quantity, free);
      const taken = -(rows.find(row => row.source !== 'deficit')?.value ?? 0);
      const rate = before!.costNow && before!.costNow.quantity > 0 ? before!.costNow : { value: before!.value, quantity: before!.quantity };
      const engineCapped = (total?.method ?? method) === 'average' && covered > 0 && covered < free && taken < valueAt(rate, covered);
      if (engineCapped) seen.engineCapped++;
      seen.returned++;
      events.push({ kind: 'back', branch, movementId: id, quantity, rowId: receipt.rowId, estimate: estimateOf(rows), duringFill, engineCapped, engineClip });
    } else if (action < 72) {
      const candidates = sales.filter(item => item.branch === branch && item.left > 0);
      if (!candidates.length) continue;
      const sale = candidates[pick(candidates.length)];
      const quantity = 1 + pick(sale.left);
      sale.left -= quantity;
      await inbound(branch, await move(branch, quantity, 'return', { originalMovementId: sale.id }));
    } else if (action < 78) {
      const delta = pick(2) ? 1 + pick(4) : -(1 + pick(4));
      const id = await move(branch, delta, 'count');
      if (delta > 0) await inbound(branch, id);
      else events.push({ kind: 'out', branch, movementId: id, quantity: -delta, estimate: estimateOf(branchRows(await layers(), id)), duringFill });
    } else if (action < 83) {
      if (onHand <= 0 || total?.pending) continue;
      const to = branch === fx.beach ? fx.town : fx.beach;
      const quantity = 1 + pick(onHand);
      const transferId = await owner.mutation(transfers.createTransfer, { originId: branch, destinationId: to, requestId: key('transfer'), lines: [{ variantId: mask, quantity }] });
      await owner.mutation(transfers.sendTransfer, { transferId, revision: 0 });
      const line = (await t.run(ctx => ctx.db.query('stockTransferLines').withIndex('by_transferId', q => q.eq('transferId', transferId)).first()))!;
      const legs = () => t.run(ctx => ctx.db.query('stockMovements').collect());
      const outLeg = (await legs()).find(row => row.kind === 'transfer_out' && row.sourceKey.endsWith(line._id))!;
      events.push({ kind: 'out', branch, movementId: outLeg._id, quantity, estimate: 0, duringFill });
      await owner.mutation(transfers.receiveTransfer, { transferId, requestId: key('receive'), lines: [{ lineId: line._id, quantity }] });
      const inLeg = (await legs()).find(row => row.kind === 'transfer_in' && row.sourceKey.endsWith(line._id))!;
      await inbound(to, inLeg._id);
      seen.transfers++;
    } else if (action < 97) {
      const listed = (await layers()).filter(row => row.listed);
      if (!listed.length) continue;
      const row = listed[pick(listed.length)];
      const unitCost = trueCost.get(row._id) ?? price();
      const before = (await totalsAt(row.branchId))!;
      const { revaluation } = await owner.mutation(sv.enterCost, { branchId: row.branchId, layerId: row._id, unitCost, per: 'unit', reason: 'Invoice' });
      costs.set(row._id, unitCost);
      // Under average the change is the change per unit × the row's share; less than that, the engine held it back.
      const own = row.costNow && row.costNow.quantity > 0 ? row.costNow : { value: row.value, quantity: row.quantity };
      const share = (row.averageUnits ?? 0) * Math.exp((row.averageAt ?? 0) - (before.averageLog ?? 0));
      const engineCapped = before.method === 'average' && revaluation !== Math.round(((unitCost * own.quantity - own.value) * share) / own.quantity);
      if (engineCapped) seen.engineCapped++;
      events.push({ kind: 'enter', branch: row.branchId, engineCapped });
      seen.entered++;
    } else {
      if (seen.switched || step < steps / 3) continue;
      seen.switched = true;
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      const to: Method = method === 'fifo' ? 'average' : 'fifo';
      await t.run(async ctx => {
        const settings = (await ctx.db.query('commerceSettings').first())!;
        const costing = settings.stockCosting!;
        const now = Date.now();
        await ctx.db.patch(settings._id, { stockCosting: { ...costing, changes: [{ from: method, to, effectiveAt: now - 1, approvalRef: 'RD-1', reason: 'Approved', by: OWNER, at: now }] } });
      });
      await t.mutation(internal.commerce.stockValuation.mergeMethod, { cursor: null });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      const rows = (await layers()).sort((a, b) => a._creationTime - b._creationTime);
      for (const at of branches) {
        const mine = rows.filter(row => row.scope === 'branch' && row.branchId === at && row.open);
        events.push({
          kind: 'restart', branch: at, method: to,
          stock: mine.filter(row => row.remainingQty > 0).map(row => ({ rowId: row._id, quantity: row.remainingQty, value: row.remainingValue })),
          deficits: mine.filter(row => row.remainingQty < 0).map(row => ({ remainingQty: row.remainingQty, remainingValue: row.remainingValue })),
        });
      }
    }

    for (const at of branches) if ((await totalsAt(at))?.pending) seen.pending++;
    if (process.env.STOCK_ORACLE_TRACE) {
      const after = await Promise.all(branches.map(async at => {
        const total = await totalsAt(at);
        return `${name(at)} ${total?.method ?? '-'} ${total?.quantity ?? 0}/${total?.value ?? 0}${total?.pending ? ' pending' : ''}`;
      }));
      const added = events.slice(eventsBefore).map(event => JSON.stringify({ ...event, branch: name(event.branch), ...(event.kind === 'restart' ? { stock: event.stock.length } : {}) }));
      trace.push(`step ${step} ${name(branch)} action ${action}: ${added.join(' ')} → ${after.join(', ')}`);
    }
    const settled = pick(4) !== 0 || step === steps - 1;
    if (settled) await t.finishAllScheduledFunctions(vi.runAllTimers);
    try {
      await check(label, events, method, costs, settled, 'live');
    } catch (error) {
      if (!process.env.STOCK_ORACLE_TRACE) throw error;
      throw new Error(`${(error as Error).message}\ncosts ${JSON.stringify([...costs])}\n${trace.join('\n')}`);
    }
  }

  // The same ledger through the backfill: valuation starts afresh, and each item must be valued from its history (not
  // set aside) as a re-run of it under the method now in force gives, with no costs entered. The known exception
  // (#300): a customer return the live run priced below zero, which the backfill refuses to carry.
  const final = seen.switched ? (method === 'fifo' ? 'average' : 'fifo') : method;
  const live = await layers();
  const returnBelowZero = live.some(row => row.scope === 'branch' && row.source === 'original' && row.quantity > 0 && row.value < 0);
  const returnLeftBelowZero = live.some(row => row.scope === 'branch' && row.source === 'original' && row.open && row.remainingValue < 0);
  const receiptMovement = new Map(events.flatMap(event => event.kind === 'in' ? [[event.rowId, event.movementId] as const] : []));
  await t.run(async ctx => {
    for (const table of ['stockValuationLayers', 'stockValues', 'stockValuationBackfill', 'stockValuationOversized'] as const) {
      for (const row of await ctx.db.query(table).collect()) await ctx.db.delete(table, row._id);
    }
    await ctx.db.insert('stockValuationBackfill', { state: 'running', throughCreationTime: 0, variantsDone: 0, oversizedCount: 0, startedAt: Date.now() });
  });
  await t.mutation(internal.commerce.stockValuation.backfill, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.run(async ctx => (await ctx.db.query('stockValuationBackfill').first())?.state)).toBe('done');
  const setAside = await t.run(ctx => ctx.db.query('stockValuationOversized').collect());
  if (setAside.length) {
    expect(returnBelowZero && setAside.every(row => row.reason === 'mismatch'), `seed ${seed} ${method}: backfill set the item aside (${setAside.map(row => row.reason)})`).toBe(true);
    seen.setAsideForReturn++;
    if (!returnLeftBelowZero) seen.setAsideReturnGone++;
    return seen;
  }
  const backfilled = await layers();
  const rowsOf = (id: Id<'stockMovements'>) => branchRows(backfilled, id);
  const replayed: Event[] = [];
  const inbounds = new Set<Id<'stockMovements'>>();
  for (const event of events) {
    if (event.kind === 'in') {
      if (inbounds.has(event.movementId)) continue;
      inbounds.add(event.movementId);
      for (const row of rowsOf(event.movementId).filter(item => item.quantity > 0)) {
        replayed.push({ ...event, rowId: row._id, quantity: row.quantity, value: row.value });
      }
    } else if (event.kind === 'out') replayed.push({ ...event, estimate: estimateOf(rowsOf(event.movementId)), duringFill: false });
    else if (event.kind === 'back') {
      const [receipt] = rowsOf(receiptMovement.get(event.rowId)!).filter(item => item.quantity > 0);
      replayed.push({ ...event, rowId: receipt._id, estimate: estimateOf(rowsOf(event.movementId)), duringFill: false, engineCapped: false, engineClip: 0 });
    }
  }
  await check(`seed ${seed} backfill under ${final}`, replayed, final, new Map(), true, 'backfill');
  return seen;
}

const hunt = Number(process.env.STOCK_ORACLE_SEEDS ?? 0);
const only = process.env.STOCK_ORACLE_ONLY?.split(',').map(Number);
const skew = Boolean(process.env.STOCK_ORACLE_SKEW);
const committed = !hunt && !only && !skew && !process.env.STOCK_ORACLE_STEPS;
const steps = Number(process.env.STOCK_ORACLE_STEPS ?? 60);
// 101, 137, 209 and 283 once took the value below zero (an entered cost past a capped return), before the pool.
const seeds = only ?? (hunt > 0 ? Array.from({ length: hunt }, (_, index) => index + 1) : [3, 11, 29, 47, 101, 137, 209, 283]);
type Run = { seed: number; steps: number; skew: boolean };
/**
 * Other histories, pinned for what they find:
 * - average 191 over 150 steps (FIFO after its method change): a customer return took back what was left of its
 *   sale's cost after a deficit fill had lowered it, so its row came in at −609, and the backfill sets the item aside
 *   (the known gap of #300; a fix in the engine turns this into an item valued from its history);
 * - average 195 with skewed prices: a later return replaced the engine's pool while the earlier return's cap differed
 *   from this run's, and the value differs by exactly that;
 * - average 236 with skewed prices: such a difference (360) that a later stop at zero took back, so both runs are at
 *   zero.
 */
const pinned: Record<Method, Run[]> = {
  fifo: [],
  average: [{ seed: 191, steps: 150, skew: false }, { seed: 195, steps: 60, skew: true }, { seed: 236, steps: 60, skew: true }],
};

/** What a committed history is there for, so a change to the histories can't lose it quietly. */
const reaches: Record<string, ('engineCapped' | 'poolReplaced' | 'slackCompared' | 'slackTakenBack' | 'setAsideForReturn')[]> = {
  'average 101 over 60 steps': ['engineCapped'],
  'average 137 over 60 steps': ['engineCapped', 'poolReplaced'],
  'average 191 over 150 steps': ['setAsideForReturn'],
  'average 195 over 60 steps, skewed prices': ['poolReplaced', 'slackCompared'],
  'average 236 over 60 steps, skewed prices': ['slackTakenBack'],
};
const named = (run: Run) => ({ ...run, name: `${run.seed} over ${run.steps} steps${run.skew ? ', skewed prices' : ''}` });

describe.each(['fifo', 'average'] as const)('%s against a re-run with the entered costs known from the start', method => {
  const runs = [...seeds.map(seed => ({ seed, steps, skew })), ...(committed ? pinned[method] : [])].map(named);
  it.each(runs)('seed $name', async run => {
    const seen = await history(run.seed, method, run.steps, run.skew);
    // The history reaches the cases it is for.
    expect(seen.compared).toBeGreaterThan(30);
    expect(seen.entered + seen.returned).toBeGreaterThan(0);
    if (committed) for (const key of reaches[`${method} ${run.name}`] ?? []) expect(seen[key], key).toBeGreaterThan(0);
    coverage.push({ method, seed: run.seed, ...seen });
  });
});

// STOCK_ORACLE_LOG=1 reports what the histories reached (console output doesn't leave the edge runtime).
const coverage: Record<string, unknown>[] = [];
afterAll(() => {
  if (!process.env.STOCK_ORACLE_LOG) return;
  const sumOf = (key: string) => coverage.reduce((sum, row) => sum + Number(row[key] ?? 0), 0);
  const summary = [
    'pending', 'engineCapped', 'kinked', 'poolReplaced', 'slackCompared', 'slackTakenBack', 'splitCompared', 'entered', 'returned', 'transfers', 'compared', 'listingChecks',
    'backfillCompared', 'setAsideForReturn', 'setAsideReturnGone',
  ].map(key => `${key} ${sumOf(key)}`);
  const maxOf = (key: string) => Math.max(...coverage.map(row => Number(row[key])));
  const switched = coverage.filter(row => row.switched).length;
  const runs = process.env.STOCK_ORACLE_LOG === 'runs'
    ? `\n${coverage.map(row => `${row.method} ${row.seed}: capped ${row.engineCapped}, pools replaced ${row.poolReplaced}, with slack ${row.slackCompared} (at most ${Number(row.maxSlack).toFixed(2)}, outside ${Number(row.maxSlackDiff).toFixed(2)}, taken back ${row.slackTakenBack})${row.setAsideForReturn ? ', set aside for a return below zero' : ''}`).join('\n')}` : '';
  throw new Error(`STOCK_ORACLE_LOG runs ${coverage.length}: ${summary.join(', ')}, switched ${switched}, max diff ${maxOf('maxDiff')} (with slack ${maxOf('maxSlackDiff').toFixed(2)} outside its range, max slack ${maxOf('maxSlack').toFixed(2)}), max rounding bound ${maxOf('maxSteps').toFixed(2)}${runs}`);
});
