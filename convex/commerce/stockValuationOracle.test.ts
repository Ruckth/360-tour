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
 * came in (replaced by its entered cost; a customer return's is priced here), each deficit's estimate, a returned
 * sale's cost, and the balance rows a method change writes (an estimate is what it came in at; issued units keep their
 * cost). It values every outbound itself by the documented rules: FIFO drains oldest first (a supplier return from its
 * receipt first); moving average issues at the average, rounded half up, all of it on the last unit, and a supplier
 * return at its receipt's own cost, never more than the stock is worth; an inbound fills deficits first at its own cost.
 *
 * Bounds. FIFO is exact but for rounding where deficits waited for the scheduled fill: an issue then takes only the
 * units not set aside for them, as uncapped, but its share of a row that holds both may round a satang apart, and a
 * deficit filled in other pieces than uncapped leaves an estimate that may (`split`, a satang per such issue or
 * cancelled estimate, until the branch runs out, and per part-filled deficit while it stays open).
 *
 * Moving average rounds each take, so the two runs may drift apart by rounding: one satang per rounded step (an issue,
 * a supplier return, the units a customer return cancels and its rest, an inbound row that fills deficits and each of
 * its fills, or an entered cost; an inbound row that fills none adds its value as it is), where an issue of q of Q units first takes q/Q of the drift before it with it. Supplier returns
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
 * Customer returns are priced here by the rule, not taken from the engine: units still in the sale's deficit cancel it
 * at its estimate (they never left, so they fill nothing), and the rest come back at their share of what is left of
 * the sale's cost after its earlier returns. The sale's cost is the one input taken as the engine keeps it, because an
 * issued unit keeps the cost it left at when a cost is entered later. Wherever this run can say what it should be, it
 * must be this run's own, give or take its rounding: before the first entered cost; and for a sale issued under FIFO
 * always, by a second run that applies each cost when it was entered (`asEntered`: a FIFO row's units still on hand
 * take it, as the engine revalues them, and issued units keep theirs). A moving average's entered cost moves the value
 * by a share and a cap this run doesn't keep, so there it stops at the first one (and a FIFO sale it fills since is
 * unknown). A sale with stock set aside for it when a cost is entered, still waiting for the scheduled fill, is unknown
 * too: that stock takes the cost, where this run filled the sale at once (`repriced`). At the end, after a last fill, every sale,
 * returned or not, is held to the same.
 *
 * At the end the same ledger goes through the backfill, which must value the item and every sale from its history
 * (never set it aside) as this re-run does under the method then in force, with no costs entered. Without a method
 * change, each sale settled before the first entered cost must cost the backfill what it cost live, give or take both
 * runs' rounding and what their estimates differ by (`estimatesApart`); with one, the backfill values the whole history under the new method, so the two can't be compared.
 *
 * STOCK_ORACLE_SEEDS=200 runs seeds 1–200 for both methods (to hunt), STOCK_ORACLE_ONLY=3,11 just those,
 * STOCK_ORACLE_STEPS=150 longer histories, STOCK_ORACLE_FILL_RATE=0.25 runs the scheduled fill after a quarter of the
 * steps (not three in four), so more happens while deficits wait, and STOCK_ORACLE_PACKS=1 prices half the priced
 * receipts by the pack, so a row's value isn't a whole multiple of its units; the default runs a fixed few at 60 steps,
 * and a few longer ones pinned for what they once found.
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
  /**
   * A customer return of `quantity` of sale `saleId`, priced here by the rule: units still in the sale's deficit cancel
   * it at its estimate, the rest come back at their share of what is left of the sale's cost and go in as `rowId`. That
   * cost is the sale's as the engine keeps it (`saleValue`, as the return left it): issued units keep the cost they
   * left at when a cost is entered later, which a re-run with the cost known from the start can't say. Where it can
   * (no cost entered yet), the sale's cost must be this run's own, give or take its rounding (`saleGap`). `waited`
   * (FIFO): the sale's deficit waited for the scheduled fill, so it may have filled in other pieces than uncapped, and
   * what is left of its estimate may round apart (see `split`).
   */
  | { kind: 'return'; branch: Branch; movementId: Id<'stockMovements'>; saleId: Id<'stockMovements'>; quantity: number; rowId?: RowId; waited: boolean; saleValue: number }
  /**
   * A cost entered for `rowId` (a unit cost); `engineCapped` when it didn't move the value linearly (the pool capped it,
   * or held it at zero).
   */
  | { kind: 'enter'; branch: Branch; engineCapped: boolean; rowId: RowId; unitCost: number }
  /** A method change: the branch restarts from the balance rows it wrote and the deficits still open. */
  | { kind: 'restart'; branch: Branch; method: Method; stock: { rowId: RowId; quantity: number; value: number }[]; deficits: Deficit[] };

type Lot = OpenAmount & { rowId: RowId };
/** An open deficit and the issue that made it (none for a seeded one); `pieces` once part of it filled after it waited (FIFO, see `split`). */
type Deficit = OpenAmount & { movementId?: Id<'stockMovements'>; pieces?: true };
/**
 * An issue's cost as this run has it (what left stock, its estimate, then each fill's actual for the estimate it
 * replaced), what customer returns brought back of it, how far the engine's cost for it may be from this one by
 * rounding, and the method it was issued under.
 */
type Issued = { quantity: number; value: number; back: { quantity: number; value: number }; drift: number; method: Method; unknown?: true };
type ReplayOptions = {
  /**
   * Costs apply when they were entered, not from the start (`costs` is then empty): a FIFO row's units on hand take the
   * entered cost, as the engine revalues them, and issued units keep theirs. Only FIFO follows it.
   */
  asEntered?: boolean;
  /** FIFO sales whose deficit waited for the scheduled fill: each fill of it may round apart (see `waited` on a return). */
  waited?: Set<Id<'stockMovements'>>;
  /**
   * Sales waiting for the scheduled fill, with stock set aside for them, when a cost was entered: that stock took the
   * cost, and an uncapped run, which filled them at once, never gives it them. `asEntered` can't say their cost.
   */
  repriced?: Set<Id<'stockMovements'>>;
};
type BranchRun = {
  method: Method; lots: Lot[]; free: { quantity: number; value: number }; deficits: Deficit[];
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
   * `asEntered`: a cost was entered under moving average since the last method change. It moves the value by a share
   * and a cap this run doesn't keep, so the cost of what it fills since is unknown.
   */
  entered: boolean;
  /**
   * FIFO: issues while deficits waited for the scheduled fill, and estimates cancelled of a deficit that waited. Each
   * may round a satang apart: the issue's share of a row that also holds units set aside, the estimate left of a
   * deficit filled in other pieces. A part-filled one still open counts on its own (`pieces`), until its last fill.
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

function replay(events: Event[], method: Method, costs: Map<RowId, number>, math = ROUNDED, options: ReplayOptions = {}) {
  const runs = new Map<Branch, BranchRun>();
  const receipts = new Map<RowId, UnitCost>();
  const issued = new Map<Id<'stockMovements'>, Issued>();
  /** What each customer return's rest came in at, as this run priced it. */
  const returned = new Map<RowId, { quantity: number; value: number }>();
  /** How far past its rounding the engine's cost for a returned sale was from this run's own, where it can say. */
  let saleGap = 0;
  let saleChecks = 0;
  /** The largest such difference within the rounding, to report. */
  let saleDiff = 0;
  const run = (branch: Branch) => {
    if (!runs.has(branch)) runs.set(branch, { method, lots: [], free: { quantity: 0, value: 0 }, deficits: [], steps: 0, clip: 0, above: 0, below: 0, kinked: false, split: 0, entered: false });
    return runs.get(branch)!;
  };
  const valued = (rowId: RowId, quantity: number, value: number) => costs.has(rowId) ? costs.get(rowId)! * quantity : value;
  const onHand = (branch: BranchRun) => branch.method === 'fifo' ? branch.lots.reduce((sum, lot) => sum + lot.remainingQty, 0) : branch.free.quantity;
  /** Oldest first: each row gives its share of what it holds. Returns the value taken. */
  const drain = (branch: BranchRun, rows: Lot[], quantity: number) => {
    let left = quantity;
    let taken = 0;
    for (const row of rows) {
      const take = Math.min(left, row.remainingQty);
      if (take <= 0) continue;
      const value = math.share(row.remainingValue, take, row.remainingQty);
      row.remainingQty -= take;
      row.remainingValue -= value;
      taken += value;
      left -= take;
    }
    branch.lots = branch.lots.filter(lot => lot.remainingQty > 0);
    return taken;
  };
  const reset = (branch: BranchRun) => Object.assign(branch, { steps: 0, clip: 0, above: 0, below: 0, kinked: false, split: 0 });
  const ranOut = (branch: BranchRun) => {
    if (onHand(branch) === 0) reset(branch);
  };
  /** An inbound row: deficits first, oldest first, at its own cost (each fill corrects its issue); the rest is stock. */
  const receive = (branch: BranchRun, rowId: RowId, quantity: number, value: number) => {
    const rest = { quantity, value: valued(rowId, quantity, value) };
    receipts.set(rowId, { ...rest });
    // Their estimates leave with them. Each fill rounds, and so does setting stock aside for fills the engine leaves to
    // the scheduled run; a row that fills nothing doesn't.
    let fills = 0;
    for (const row of branch.deficits) {
      const units = Math.min(rest.quantity, -row.remainingQty);
      if (units <= 0) break;
      const actual = math.share(rest.value, units, rest.quantity);
      const estimate = math.share(row.remainingValue, units, -row.remainingQty);
      rest.quantity -= units;
      rest.value -= actual;
      row.remainingValue -= estimate;
      row.remainingQty += units;
      const issue = row.movementId && issued.get(row.movementId);
      // A fill at once is exact under FIFO. From stock set aside, moving average fills at a share of what was set aside
      // whole, and a FIFO deficit that waited may fill in other pieces: its actual and estimate may each round apart.
      const rounds = branch.method === 'average' || Boolean(row.movementId && options.waited?.has(row.movementId));
      if (rounds && branch.method === 'fifo') row.pieces = true;
      if (issue) Object.assign(issue, { value: issue.value + actual + estimate, drift: issue.drift + (rounds ? 2 : 0) }, branch.entered ? { unknown: true } : {});
      fills++;
    }
    branch.deficits = branch.deficits.filter(row => row.remainingQty < 0);
    if (fills > 0) branch.steps += fills + 1;
    if (rest.quantity > 0) {
      if (branch.method === 'fifo') branch.lots.push({ rowId, remainingQty: rest.quantity, remainingValue: rest.value });
      else branch.free = { quantity: branch.free.quantity + rest.quantity, value: branch.free.value + rest.value };
    }
  };
  for (const event of events) {
    const branch = run(event.branch);
    if (event.kind === 'in') receive(branch, event.rowId, event.quantity, event.value);
    else if (event.kind === 'return') {
      // The sale's own deficit first: those units never left, so they cancel it at its estimate and fill nothing.
      const sale = issued.get(event.saleId)!;
      let quantity = event.quantity;
      const deficit = branch.deficits.find(row => row.movementId === event.saleId);
      if (deficit) {
        const units = Math.min(quantity, -deficit.remainingQty);
        const estimate = math.share(deficit.remainingValue, units, -deficit.remainingQty);
        deficit.remainingQty += units;
        deficit.remainingValue -= estimate;
        sale.back = { quantity: sale.back.quantity + units, value: sale.back.value - estimate };
        quantity -= units;
        branch.deficits = branch.deficits.filter(row => row.remainingQty < 0);
        // The estimate left of a deficit that waited may round a satang apart from the one filled at once.
        if (branch.method === 'average') branch.steps++;
        else if (event.waited) branch.split++;
      }
      if (quantity > 0) {
        // The rest: their share of what is left of the sale's cost, the last of them all of it.
        if (options.asEntered ? sale.method === 'fifo' && !sale.unknown && !options.repriced?.has(event.saleId) : costs.size === 0) {
          saleGap = Math.max(saleGap, Math.abs(event.saleValue - sale.value) - sale.drift);
          saleDiff = Math.max(saleDiff, Math.abs(event.saleValue - sale.value));
          saleChecks++;
        }
        const left = { quantity: sale.quantity - sale.back.quantity, value: event.saleValue - sale.back.value };
        const value = quantity >= left.quantity ? left.value : math.share(left.value, quantity, left.quantity);
        sale.back = { quantity: sale.back.quantity + quantity, value: sale.back.value + value };
        // Moving average: the share rounds once more.
        if (branch.method === 'average') branch.steps++;
        returned.set(event.rowId!, { quantity, value });
        receive(branch, event.rowId!, quantity, value);
      }
    } else if (event.kind === 'out' || event.kind === 'back') {
      const held = onHand(branch);
      const covered = Math.min(event.quantity, held);
      let taken = 0;
      let drift = 0;
      if (covered > 0) {
        if (branch.method === 'fifo') {
          branch.steps++;
          if (event.duringFill) branch.split++;
          const first = event.kind === 'back' ? branch.lots.find(lot => lot.rowId === event.rowId) : undefined;
          taken = drain(branch, first ? [first, ...branch.lots.filter(lot => lot !== first)] : branch.lots, covered);
        } else {
          taken = math.share(branch.free.value, covered, held);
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
            drift = branch.steps * (1 - kept) + 1;
            branch.steps = branch.steps * kept + 1;
            branch.clip *= kept;
            branch.above *= kept;
            branch.below *= kept;
          }
          branch.free = { quantity: branch.free.quantity - covered, value: branch.free.value - taken };
        }
      }
      if (event.quantity > covered) branch.deficits.push({ remainingQty: covered - event.quantity, remainingValue: -event.estimate, movementId: event.movementId });
      // FIFO: while deficits waited, the issue's share of a row that also holds units set aside may round apart.
      if (branch.method === 'fifo' && covered > 0 && event.duringFill) drift = 1;
      if (event.kind === 'out') issued.set(event.movementId, { quantity: event.quantity, value: taken + event.estimate, back: { quantity: 0, value: 0 }, drift, method: branch.method });
      if (held > 0) ranOut(branch);
    } else if (event.kind === 'enter') {
      branch.steps++;
      if (event.engineCapped) branch.kinked = true;
      if (options.asEntered && branch.method === 'average') branch.entered = true;
      else if (options.asEntered) {
        // FIFO: the row's units on hand now cost what was entered (a supplier return of it takes that too).
        const lot = branch.lots.find(item => item.rowId === event.rowId);
        if (lot) lot.remainingValue = event.unitCost * lot.remainingQty;
        const receipt = receipts.get(event.rowId);
        if (receipt) receipts.set(event.rowId, { quantity: receipt.quantity, value: event.unitCost * receipt.quantity });
      }
    } else {
      branch.method = event.method;
      const stock = event.stock.map(row => ({ rowId: row.rowId, remainingQty: row.quantity, remainingValue: valued(row.rowId, row.quantity, row.value) }));
      for (const lot of stock) receipts.set(lot.rowId, { quantity: lot.remainingQty, value: lot.remainingValue });
      branch.lots = event.method === 'fifo' ? stock : [];
      branch.free = stock.reduce((sum, lot) => ({ quantity: sum.quantity + lot.remainingQty, value: sum.value + lot.remainingValue }), { quantity: 0, value: 0 });
      branch.deficits = event.deficits.map(row => ({ ...row }));
      branch.entered = false;
      reset(branch);
    }
  }
  const at = (branch: Branch) => {
    const state = run(branch);
    const stock = state.method === 'fifo'
      ? state.lots.reduce((sum, lot) => ({ quantity: sum.quantity + lot.remainingQty, value: sum.value + lot.remainingValue }), { quantity: 0, value: 0 })
      : state.free;
    return {
      quantity: stock.quantity + state.deficits.reduce((sum, row) => sum + row.remainingQty, 0),
      value: stock.value + state.deficits.reduce((sum, row) => sum + row.remainingValue, 0),
      steps: state.steps, above: state.above, below: state.below, kinked: state.kinked, split: state.split + state.deficits.filter(row => row.pieces).length,
    };
  };
  return Object.assign(at, {
    returned, saleGap: () => saleGap, saleChecks: () => saleChecks, saleDiff: () => saleDiff,
    /** An issue as this run has it (see `Issued`). */
    issue: (id: Id<'stockMovements'>) => issued.get(id),
    /** How far the engine's cost for an issue may be from this run's by rounding. */
    drift: (id: Id<'stockMovements'>) => issued.get(id)?.drift ?? 0,
  });
}

/**
 * How far a row's cost moves a branch's value: the exact re-run with the row one satang a unit dearer, less the exact
 * re-run as it is (its units still in the value, or its share of an average, negative after a return past it).
 */
function costMoves(events: Event[], method: Method, costs: Map<RowId, number>, rowId: RowId, branch: Branch) {
  const input: { quantity: number; value: number }[] = events.flatMap(event => event.kind === 'in' && event.rowId === rowId ? [event]
    : event.kind === 'restart' ? event.stock.filter(row => row.rowId === rowId) : []);
  // A customer return's rest came in at what this run priced it.
  const back = events.some(event => event.kind === 'return' && event.rowId === rowId) && replay(events, method, costs, EXACT).returned.get(rowId);
  if (back) input.push(back);
  if (!input.length) return 0;
  const unit = (costs.get(rowId) ?? input[0].value / input[0].quantity);
  const at = (cost: number) => replay(events, method, new Map([...costs, [rowId, cost]]), EXACT)(branch).value;
  return at(unit + 1) - at(unit);
}

/**
 * How far apart two runs' estimates are for the movements in `events`, summed. An inbound without a price, or an issue
 * past on-hand, is valued at the unit cost of what is on hand: a satang of rounding on the few units left of a row then
 * counts for each unit of it. A priced receipt is the same in both.
 */
function estimatesApart(events: Event[], other: Event[]) {
  const given = (list: Event[]) => {
    const values = new Map<Id<'stockMovements'>, number>();
    for (const event of list) {
      const value = event.kind === 'in' ? event.value : event.kind === 'out' || event.kind === 'back' ? event.estimate : 0;
      if ('movementId' in event) values.set(event.movementId, (values.get(event.movementId) ?? 0) + value);
    }
    return values;
  };
  const others = given(other);
  return [...given(events)].reduce((sum, [id, value]) => sum + Math.abs(value - (others.get(id) ?? 0)), 0);
}

// ---- The history ----

function random(seed: number) {
  let state = seed;
  return (n: number) => (state = (state * 48_271) % 2_147_483_647) % n;
}

/**
 * A scripted step at Beach: a priced receipt (units, unit cost), one pack at its price (units, pack price), a sale, or a
 * customer return of the nth sale (from 0). The scheduled fill runs after each step, unless it `hold`s.
 */
type Step = ({ receive: [number, number] } | { receivePack: [number, number] } | { sell: number } | { return: [number, number] }) & { hold?: true };

async function history(seed: number, method: Method, steps: number, skew: boolean, script?: Step[], rate = fillRate, packs = packPrices) {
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
    listingChecks: 0, maxDiff: 0, maxSlackDiff: 0, maxSlack: 0, maxSteps: 0, switched: false, backfillCompared: 0,
    customerReturns: 0, returnCancelled: 0, returnAfterFill: 0, returnWhileWaiting: 0, returnFilledCovered: 0,
    saleChecks: 0, fifoSaleChecks: 0, backfillSaleChecks: 0, maxSaleDiff: 0, salesAgainstBackfill: 0, maxBackfillSaleDiff: 0, maxEstimatesApart: 0, maxFifoDiff: 0,
    salesChecked: 0, backfillSalesChecked: 0, repriced: 0,
  };
  /** FIFO sales whose deficit waited for the scheduled fill (see `waited` on a return). */
  const waited = new Set<Id<'stockMovements'>>();
  /** Sales with stock set aside for them, waiting for the scheduled fill, when a cost was entered (see `repriced`). */
  const repriced = new Set<Id<'stockMovements'>>();
  const saleCost = (rows: Doc<'stockValuationLayers'>[], id: Id<'stockMovements'>) => -branchRows(rows, id).reduce((sum, row) => sum + row.value, 0);
  /**
   * Live costs of the sales settled (no deficit open) before the first entered cost, to hold against the re-run of the
   * history until then and the backfill's; and how many events that history has.
   */
  let settledSales: Map<Id<'stockMovements'>, number> | undefined;
  let settledAt = 0;
  const settledNow = async () => {
    const rows = await layers();
    return new Map(sales.filter(sale => !branchRows(rows, sale.id).some(row => row.source === 'deficit' && row.open)).map(sale => [sale.id, saleCost(rows, sale.id)]));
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
  /** `packSize`: `unitCost` is then a pack's price, rounded half up over the pack's units. */
  const receiveAt = async (branch: Branch, quantity: number, unitCost?: number, packSize?: number) => {
    const pack = packSize === undefined ? {} : { pack: { label: `Box of ${packSize}`, size: packSize } };
    // The receipt takes only the item's own pack, so each pack receipt sets it first.
    if (pack.pack) await t.run(ctx => ctx.db.patch('productVariants', mask, { purchasePack: pack.pack }));
    const posted = await owner.mutation(api.commerce.purchasing.receiveWithoutOrder, {
      branchId: branch, reason: 'Delivery', operationKey: key('receipt'), lines: [{ variantId: mask, accepted: quantity, ...(unitCost === undefined ? {} : { unitCost }), ...pack }],
    });
    const line = (await t.run(ctx => ctx.db.query('supplierReceiptLines').withIndex('by_receiptId', q => q.eq('receiptId', posted.id as Id<'supplierReceipts'>)).first()))!;
    const [row] = branchRows(await layers(), line.movementId!);
    received.push({ branch, id: line.movementId!, rowId: row._id, left: quantity });
    if (unitCost === undefined) trueCost.set(row._id, price());
    events.push({ kind: 'in', branch, movementId: line.movementId!, rowId: row._id, quantity, value: row.value });
  };

  const sell = async (branch: Branch, quantity: number, duringFill: boolean) => {
    const id = await move(branch, -quantity, 'sale');
    sales.push({ branch, id, left: quantity });
    events.push({ kind: 'out', branch, movementId: id, quantity, estimate: estimateOf(branchRows(await layers(), id)), duringFill });
  };
  const corrections = (rows: Doc<'stockValuationLayers'>[]) => rows.filter(row => row.source === 'correction').length;
  const customerReturn = async (branch: Branch, sale: typeof sales[number], quantity: number) => {
    sale.left -= quantity;
    const before = branchRows(await layers(), sale.id);
    const cancelled = before.some(row => row.source === 'deficit' && row.open);
    const waiting = cancelled && Boolean((await totalsAt(branch))?.pending);
    const id = await move(branch, quantity, 'return', { originalMovementId: sale.id });
    const rows = await layers();
    const back = branchRows(rows, id).filter(row => row.quantity > 0);
    seen.customerReturns++;
    if (cancelled) seen.returnCancelled++;
    // Its sale's deficit waited for the scheduled fill; and the units set aside for it filled it first (`fillCovered`).
    if (waiting) seen.returnWhileWaiting++;
    if (corrections(branchRows(rows, sale.id)) > corrections(before)) seen.returnFilledCovered++;
    // A rest priced after a fill re-costed the sale: what once could come in below zero.
    if ((back.length > 1 || !cancelled) && before.some(row => row.source === 'correction')) seen.returnAfterFill++;
    events.push({ kind: 'return', branch, movementId: id, saleId: sale.id, quantity, rowId: back[back.length - 1]?._id, waited: waited.has(sale.id), saleValue: saleCost(rows, sale.id) });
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
    const expected = replay(against, from, known, ROUNDED, run === 'live' ? { waited } : {});
    // A returned sale's cost, where this run can say it, is its own, give or take its rounding.
    expect(expected.saleGap(), `${label}: a returned sale's cost`).toBeLessThanOrEqual(1e-6);
    if (run === 'backfill') seen.backfillSaleChecks = expected.saleChecks();
    else {
      seen.saleChecks = Math.max(seen.saleChecks, expected.saleChecks());
      // Under FIFO, with each cost applied when it was entered.
      const entered = replay(against, from, new Map(), ROUNDED, { asEntered: true, waited, repriced });
      expect(entered.saleGap(), `${label}: a returned FIFO sale's cost, costs as entered`).toBeLessThanOrEqual(1e-6);
      seen.fifoSaleChecks = Math.max(seen.fifoSaleChecks, entered.saleChecks());
      seen.maxSaleDiff = Math.max(seen.maxSaleDiff, entered.saleDiff());
    }
    seen.maxSaleDiff = Math.max(seen.maxSaleDiff, expected.saleDiff());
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
        if (fifo) seen.maxFifoDiff = Math.max(seen.maxFifoDiff, Math.abs(offset));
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
  for (let step = 0; step < (script?.length ?? steps); step++) {
    const eventsBefore = events.length;
    const scripted = script?.[step];
    const branch = scripted ? fx.beach : branches[pick(2)];
    const action = scripted ? -1 : pick(100);
    const total = await totalsAt(branch);
    const onHand = total?.quantity ?? 0;
    const label = `${scripted ? 'script' : `seed ${seed}`} ${method} step ${step}`;
    const duringFill = Boolean(total?.pending);
    if (scripted) {
      if ('receive' in scripted) await receiveAt(branch, ...scripted.receive);
      else if ('receivePack' in scripted) await receiveAt(branch, scripted.receivePack[0], scripted.receivePack[1], scripted.receivePack[0]);
      else if ('sell' in scripted) await sell(branch, scripted.sell, duringFill);
      else await customerReturn(branch, sales[scripted.return[0]], scripted.return[1]);
    } else if (action < 20) {
      // Up to two packs of 2–6, or loose units. Without packs a history draws as it always did.
      const packSize = packs && pick(2) ? 2 + pick(5) : undefined;
      if (packSize) await receiveAt(branch, packSize * (1 + pick(2)), price(), packSize);
      else await receiveAt(branch, 1 + pick(6), price());
    }
    else if (action < 34) await receiveAt(branch, 1 + pick(6));
    else if (action < 60) {
      // A busy spell now and then: one-unit sales in a row, so deficits pile up past the per-call fill cap.
      for (let sale = 0, count = pick(3) ? 1 : 4 + pick(4); sale < count; sale++) await sell(branch, count > 1 ? 1 : 1 + pick(5), duringFill);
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
      await customerReturn(branch, sale, 1 + pick(sale.left));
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
      if (!costs.size) [settledSales, settledAt] = [await settledNow(), events.length];
      const unitCost = trueCost.get(row._id) ?? price();
      const before = (await totalsAt(row.branchId))!;
      // The stock set aside goes to the waiting deficits oldest first: those past it get none of this cost.
      let aside = (before.pending?.reserved ?? []).reduce((sum, part) => sum + part.quantity, 0);
      const waiting = aside <= 0 ? [] : (await layers()).filter(item => item.scope === 'branch' && item.branchId === row.branchId && item.open && item.remainingQty < 0);
      for (const deficit of waiting.sort((a, b) => a._creationTime - b._creationTime)) {
        if (aside <= 0) break;
        aside += deficit.remainingQty;
        if (deficit.movementId) repriced.add(deficit.movementId);
      }
      const { revaluation } = await owner.mutation(sv.enterCost, { branchId: row.branchId, layerId: row._id, unitCost, per: 'unit', reason: 'Invoice' });
      costs.set(row._id, unitCost);
      // Under average the change is the change per unit × the row's share; less than that, the engine held it back.
      const own = row.costNow && row.costNow.quantity > 0 ? row.costNow : { value: row.value, quantity: row.quantity };
      const share = (row.averageUnits ?? 0) * Math.exp((row.averageAt ?? 0) - (before.averageLog ?? 0));
      const engineCapped = before.method === 'average' && revaluation !== Math.round(((unitCost * own.quantity - own.value) * share) / own.quantity);
      if (engineCapped) seen.engineCapped++;
      events.push({ kind: 'enter', branch: row.branchId, engineCapped, rowId: row._id, unitCost });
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
          deficits: mine.filter(row => row.remainingQty < 0).map(row => ({ remainingQty: row.remainingQty, remainingValue: row.remainingValue, movementId: row.movementId })),
        });
      }
    }

    for (const at of branches) {
      const totals = await totalsAt(at);
      if (!totals?.pending) continue;
      seen.pending++;
      // FIFO: a deficit that waits for the scheduled fill can be filled in other pieces than uncapped (see `split`).
      if (totals.method !== 'fifo') continue;
      for (const row of await layers()) {
        if (row.scope === 'branch' && row.branchId === at && row.source === 'deficit' && row.open && row.movementId) waited.add(row.movementId);
      }
    }
    if (process.env.STOCK_ORACLE_TRACE) {
      const after = await Promise.all(branches.map(async at => {
        const total = await totalsAt(at);
        return `${name(at)} ${total?.method ?? '-'} ${total?.quantity ?? 0}/${total?.value ?? 0}${total?.pending ? ' pending' : ''}`;
      }));
      const added = events.slice(eventsBefore).map(event => JSON.stringify({ ...event, branch: name(event.branch), ...(event.kind === 'restart' ? { stock: event.stock.length } : {}) }));
      trace.push(`step ${step} ${name(branch)} action ${action}: ${added.join(' ')} → ${after.join(', ')}`);
    }
    const settled = scripted ? !scripted.hold : (rate === undefined ? pick(4) !== 0 : pick(100) < rate * 100) || step === steps - 1;
    if (settled) await t.finishAllScheduledFunctions(vi.runAllTimers);
    try {
      await check(label, events, method, costs, settled, 'live');
    } catch (error) {
      if (!process.env.STOCK_ORACLE_TRACE) throw error;
      throw new Error(`${(error as Error).message}\ncosts ${JSON.stringify([...costs])}\n${trace.join('\n')}`);
    }
  }

  // A last step that did nothing skipped its fill: what follows holds the settled history.
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const totals = await totalsAt(fx.beach);
  const ends = { quantity: totals?.quantity ?? 0, value: totals?.value ?? 0 };
  if (!settledSales) [settledSales, settledAt] = [await settledNow(), events.length];
  const liveRows = await layers();
  const liveSales = sales.map(sale => saleCost(liveRows, sale.id));
  // Every sale's cost, returned or not, where this run can say it: issued under FIFO, with each cost applied when it was
  // entered; and every sale settled before the first entered cost, against the history until then.
  const entered = replay(events, method, new Map(), ROUNDED, { asEntered: true, waited, repriced });
  const before = replay(events.slice(0, settledAt), method, new Map(), ROUNDED, { waited });
  const wants = [
    ...sales.map(sale => ({ id: sale.id, cost: saleCost(liveRows, sale.id), want: entered.issue(sale.id), against: 'costs as entered' }))
      .filter(item => item.want?.method === 'fifo' && !item.want.unknown && !repriced.has(item.id)),
    ...[...settledSales].map(([id, cost]) => ({ id, cost, want: before.issue(id), against: 'settled before the first entered cost' })),
  ];
  seen.repriced = repriced.size;
  for (const { id, cost, want, against } of wants) {
    expect(want, `seed ${seed} ${method}: sale ${id} in the re-run`).toBeDefined();
    const diff = Math.abs(cost - want!.value);
    const traced = process.env.STOCK_ORACLE_TRACE ? `\ncosts ${JSON.stringify([...costs])}\n${trace.join('\n')}` : '';
    expect(diff, `seed ${seed} ${method}: sale ${id} cost ${cost}, re-run ${want!.value} (${against})${traced}`).toBeLessThanOrEqual(want!.drift + 1e-6);
    seen.salesChecked++;
    seen.maxSaleDiff = Math.max(seen.maxSaleDiff, diff);
  }
  // The same ledger through the backfill: valuation starts afresh, and each item must be valued from its history (not
  // set aside) as a re-run of it under the method now in force gives, with no costs entered.
  const final = seen.switched ? (method === 'fifo' ? 'average' : 'fifo') : method;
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
  expect(setAside.map(row => row.reason), `seed ${seed} ${method}: the backfill set the item aside`).toEqual([]);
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
    else if (event.kind === 'return') {
      // Once a return has a rest its sale's cost stays put, so the backfill's final rows give it as the return saw it.
      const saleValue = -rowsOf(event.saleId).reduce((sum, row) => sum + row.value, 0);
      const back = rowsOf(event.movementId).filter(item => item.quantity > 0);
      replayed.push({ ...event, rowId: back[back.length - 1]?._id, waited: false, saleValue });
    }
    else if (event.kind === 'back') {
      const [receipt] = rowsOf(receiptMovement.get(event.rowId)!).filter(item => item.quantity > 0);
      replayed.push({ ...event, rowId: receipt._id, estimate: estimateOf(rowsOf(event.movementId)), duringFill: false, engineCapped: false, engineClip: 0 });
    }
  }
  await check(`seed ${seed} backfill under ${final}`, replayed, final, new Map(), true, 'backfill');
  // Every sale costs the backfill what the re-run of its history gives under the method now in force.
  const again = replay(replayed, final, new Map());
  for (const sale of sales) {
    const want = again.issue(sale.id)!;
    const diff = Math.abs(saleCost(backfilled, sale.id) - want.value);
    expect(diff, `seed ${seed} backfill: sale ${sale.id} cost ${saleCost(backfilled, sale.id)}, re-run ${want.value}`).toBeLessThanOrEqual(want.drift + 1e-6);
    seen.backfillSalesChecked++;
  }
  // Each sale settled before the first entered cost costs the backfill what it cost live, give or take both runs'
  // rounding (a method change values the whole history under the new method, so then it may not) and what the two runs'
  // estimates until then differ by.
  if (!seen.switched) {
    const live = replay(events, method, costs, ROUNDED, { waited });
    const apart = estimatesApart(events.slice(0, settledAt), replayed);
    seen.maxEstimatesApart = apart;
    for (const [id, cost] of settledSales) {
      const diff = Math.abs(saleCost(backfilled, id) - cost);
      expect(diff, `seed ${seed} ${method}: sale ${id} cost ${cost} live, ${saleCost(backfilled, id)} in the backfill`).toBeLessThanOrEqual(live.drift(id) + again.drift(id) + apart + 1e-6);
      seen.salesAgainstBackfill++;
      seen.maxBackfillSaleDiff = Math.max(seen.maxBackfillSaleDiff, diff);
    }
  }
  const backfilledAt = await totalsAt(fx.beach);
  return {
    ...seen, ends, backfillEnds: { quantity: backfilledAt?.quantity ?? 0, value: backfilledAt?.value ?? 0 },
    saleCosts: liveSales, backfillSaleCosts: sales.map(sale => saleCost(backfilled, sale.id)),
  };
}

const hunt = Number(process.env.STOCK_ORACLE_SEEDS ?? 0);
const only = process.env.STOCK_ORACLE_ONLY?.split(',').map(Number);
const skew = Boolean(process.env.STOCK_ORACLE_SKEW);
const fillRate = process.env.STOCK_ORACLE_FILL_RATE === undefined ? undefined : Number(process.env.STOCK_ORACLE_FILL_RATE);
const packPrices = Boolean(process.env.STOCK_ORACLE_PACKS);
const committed = !hunt && !only && !skew && !packPrices && !process.env.STOCK_ORACLE_STEPS && fillRate === undefined;
const steps = Number(process.env.STOCK_ORACLE_STEPS ?? 60);
// 101, 137, 209 and 283 once took the value below zero (an entered cost past a capped return), before the pool.
const seeds = only ?? (hunt > 0 ? Array.from({ length: hunt }, (_, index) => index + 1) : [3, 11, 29, 47, 101, 137, 209, 283]);
type Run = { seed: number; steps: number; skew: boolean; fillRate?: number; packs?: true };
/**
 * Other histories, pinned for what they find:
 * - average 191 over 150 steps (FIFO after its method change): a customer return took back what was left of its
 *   sale's cost after a deficit fill had lowered it; it came in at −609 before a return cancelled its own sale's
 *   deficit first, and the backfill set the item aside;
 * - average 195 with skewed prices: a later return replaced the engine's pool while the earlier return's cap differed
 *   from this run's, and the value differs by exactly that;
 * - average 236 with skewed prices: such a difference (360) that a later stop at zero took back, so both runs are at
 *   zero;
 * - FIFO 83 and average 141 with the fill only after the last step: customer returns while their sale's deficit waits,
 *   whose units the set-aside stock fills first, out of turn; and 32 under both with pack prices as well, where a
 *   row's value isn't a whole multiple of its units.
 */
const pinned: Record<Method, Run[]> = {
  fifo: [{ seed: 83, steps: 60, skew: false, fillRate: 0 }, { seed: 32, steps: 60, skew: false, fillRate: 0, packs: true }],
  average: [
    { seed: 191, steps: 150, skew: false }, { seed: 195, steps: 60, skew: true }, { seed: 236, steps: 60, skew: true },
    { seed: 141, steps: 60, skew: false, fillRate: 0 }, { seed: 32, steps: 60, skew: false, fillRate: 0, packs: true },
  ],
};

/** What a committed history is there for, so a change to the histories can't lose it quietly. */
type Reach = 'engineCapped' | 'poolReplaced' | 'slackCompared' | 'slackTakenBack' | 'returnCancelled' | 'returnAfterFill' | 'returnWhileWaiting' | 'returnFilledCovered';
const reaches: Record<string, Reach[]> = {
  'fifo 83 over 60 steps, fill only at the end': ['returnWhileWaiting', 'returnFilledCovered'],
  'fifo 32 over 60 steps, pack prices, fill only at the end': ['returnWhileWaiting', 'returnFilledCovered'],
  'average 101 over 60 steps': ['engineCapped'],
  'average 137 over 60 steps': ['engineCapped', 'poolReplaced'],
  'average 191 over 150 steps': ['returnCancelled', 'returnAfterFill'],
  'average 195 over 60 steps, skewed prices': ['poolReplaced', 'slackCompared'],
  'average 236 over 60 steps, skewed prices': ['slackTakenBack'],
  'average 141 over 60 steps, fill only at the end': ['returnWhileWaiting', 'returnFilledCovered'],
  'average 32 over 60 steps, pack prices, fill only at the end': ['returnWhileWaiting', 'returnFilledCovered'],
};
const named = (run: Run) => ({
  ...run, name: `${run.seed} over ${run.steps} steps${run.skew ? ', skewed prices' : ''}${run.packs ? ', pack prices' : ''}${run.fillRate === 0 ? ', fill only at the end' : ''}`,
});

describe.each(['fifo', 'average'] as const)('%s against a re-run with the entered costs known from the start', method => {
  const runs = [...seeds.map((seed): Run => ({ seed, steps, skew })), ...(committed ? pinned[method] : [])].map(named);
  it.each(runs)('seed $name', async run => {
    const rate = run.fillRate ?? fillRate;
    const seen = await history(run.seed, method, run.steps, run.skew, undefined, rate, run.packs);
    // The history reaches the cases it is for (a branch isn't compared while it waits for the fill, so with the fill
    // run less often, far fewer steps are).
    expect(seen.compared).toBeGreaterThan(rate === undefined ? 30 : 0);
    expect(seen.entered + seen.returned).toBeGreaterThan(0);
    if (committed) for (const key of reaches[`${method} ${run.name}`] ?? []) expect(seen[key], key).toBeGreaterThan(0);
    coverage.push({ method, seed: run.seed, ...seen });
  });
});

/**
 * Histories pinned for what they once found, under both methods (`returns`: customer returns, and those whose sale's
 * deficit was open). A and B once left one unit worth less than zero. A: B's return of 2 took B's estimate and filled
 * A's deficit, a receipt at 100 then filled B's own, and B's last unit came back at 300 − 1,590. B: a return of 4 of 5
 * filled its own sale's deficit at the sale's blended cost, and its last unit came back at 1,431 − 1,908. Each return
 * now cancels its own sale's deficit first and takes a share of what is left.
 *
 * C (fill cap 3): 4 at 10 fill 3 deficits and set 1 aside; S (3 units) and X (2) sell while that fill waits, between
 * receipts of 2 at 70 and 3 at 500. FIFO's X once took the oldest units, set aside ones included (10 + 70), and the
 * fill gave S what was left (1,070), so S's return of 2 came in at 713 where settling after each step, and the
 * backfill, gave X the 2 units at 500 not set aside and S 140 + 500. Live, settled and backfilled now all agree.
 *
 * D (fill cap 3): D1 (3 units), D2 (4) and D3 (3) wait behind 3 one-unit deficits; 8 at 100 fill those 3 and set 5
 * aside, 5 at 500 set 5 aside, and all of D2 comes back. Its 4 units are the 2 at 100 past D1's 3 and 2 at 500, filled
 * out of turn; FIFO once drained them all from the oldest row (400), leaving D1 the 500s (1,100).
 *
 * E (fill cap 3): Sa to Sd wait behind 3 one-unit deficits; 4 at 10 fill those 3 and set 1 aside for Sa, a pack of 3 at
 * 500 sets 1 aside for each of the others, and Sd comes back. In turn they cost 167, 167 and 166. Sd's unit, filled out
 * of turn, once took a share of what the two ahead left as one (500 − 333 = 167), and left 167 in stock (#311).
 */
const repro = (hold: boolean): Step[] => [
  { receive: [1, 795] }, { sell: 1 }, { sell: 1 }, { sell: 1 }, { sell: 1 }, { sell: 1 },
  ...([{ receive: [4, 10] }, { sell: 3 }, { receive: [2, 70] }, { receive: [3, 500] }, { sell: 2 }] as Step[]).map(step => hold ? { ...step, hold: true as const } : step),
  { return: [5, 2] },
];
const outOfTurn = (hold: boolean): Step[] => [
  { receive: [1, 795] }, { sell: 1 }, { sell: 1 }, { sell: 1 }, { sell: 1 }, { sell: 3 }, { sell: 4 }, { sell: 3 },
  ...([{ receive: [8, 100] }, { receive: [5, 500] }] as Step[]).map(step => hold ? { ...step, hold: true as const } : step),
  { return: [5, 4] },
];
const packShares = (hold: boolean): Step[] => [
  { receive: [1, 795] }, ...Array.from({ length: 8 }, (): Step => ({ sell: 1 })),
  ...([{ receive: [4, 10] }, { receivePack: [3, 500] }] as Step[]).map(step => hold ? { ...step, hold: true as const } : step),
  { return: [7, 1] },
];
/** `returns`: customer returns, those whose sale's deficit was open, and those filled out of turn first. */
const scripts: {
  name: string; steps: Step[]; ends: { quantity: number; value: number }; returns: [number, number, number]; compared: number; sales?: Record<number, number>;
}[] = [
  {
    name: 'A: a return of a sale whose deficit a later receipt fills',
    steps: [{ receive: [1, 795] }, { sell: 1 }, { sell: 3 }, { sell: 3 }, { return: [2, 2] }, { receive: [4, 100] }, { return: [2, 1] }],
    ends: { quantity: 1, value: 100 }, returns: [2, 1, 0], compared: 14,
  },
  {
    name: 'B: returns of one sale, partly from stock at no cost and partly into a deficit',
    steps: [{ receive: [1, 795] }, { sell: 1 }, { receive: [2, 0] }, { sell: 5 }, { return: [1, 4] }, { sell: 1 }, { return: [1, 1] }],
    ends: { quantity: 1, value: 0 }, returns: [2, 1, 0], compared: 14,
  },
  // While the fill waits Beach isn't compared: Town is, every step.
  { name: 'C: sales while a fill waits, then a return', steps: repro(true), ends: { quantity: 2, value: 427 }, returns: [1, 1, 1], compared: 19, sales: { 5: 640, 6: 1_000 } },
  { name: 'C settled after each step', steps: repro(false), ends: { quantity: 2, value: 427 }, returns: [1, 0, 0], compared: 24, sales: { 5: 640, 6: 1_000 } },
  {
    name: 'D: a return filled out of turn from two set-aside receipts', steps: outOfTurn(true), ends: { quantity: 4, value: 1_200 }, returns: [1, 1, 1], compared: 20,
    sales: { 4: 300, 5: 1_200, 6: 1_500 },
  },
  { name: 'D settled after each step', steps: outOfTurn(false), ends: { quantity: 4, value: 1_200 }, returns: [1, 0, 0], compared: 22, sales: { 4: 300, 5: 1_200, 6: 1_500 } },
  {
    name: 'E: a return filled out of turn from a pack its price doesn\'t divide', steps: packShares(true), ends: { quantity: 1, value: 166 }, returns: [1, 1, 1], compared: 22,
    sales: { 4: 10, 5: 167, 6: 167, 7: 166 },
  },
  { name: 'E settled after each step', steps: packShares(false), ends: { quantity: 1, value: 166 }, returns: [1, 0, 0], compared: 24, sales: { 4: 10, 5: 167, 6: 167, 7: 166 } },
];

describe.each(['fifo', 'average'] as const)('%s: pinned histories against the re-run', method => {
  it.each(scripts)('$name', async script => {
    const seen = await history(0, method, script.steps.length, false, script.steps);
    expect(seen.compared).toBe(script.compared);
    expect([seen.customerReturns, seen.returnCancelled, seen.returnFilledCovered]).toEqual(script.returns);
    expect([seen.ends, seen.backfillEnds]).toEqual([script.ends, script.ends]);
    for (const [index, cost] of Object.entries(script.sales ?? {})) {
      expect([seen.saleCosts[Number(index)], seen.backfillSaleCosts[Number(index)]], `sale ${index}`).toEqual([cost, cost]);
    }
  });
});

// STOCK_ORACLE_LOG=1 reports what the histories reached (console output doesn't leave the edge runtime).
const coverage: Record<string, unknown>[] = [];
afterAll(() => {
  if (!process.env.STOCK_ORACLE_LOG) return;
  const sumOf = (key: string) => coverage.reduce((sum, row) => sum + Number(row[key] ?? 0), 0);
  const summary = [
    'pending', 'engineCapped', 'kinked', 'poolReplaced', 'slackCompared', 'slackTakenBack', 'splitCompared', 'entered', 'returned', 'transfers', 'compared', 'listingChecks',
    'backfillCompared', 'customerReturns', 'returnCancelled', 'returnAfterFill', 'returnWhileWaiting', 'returnFilledCovered', 'saleChecks',
    'fifoSaleChecks', 'backfillSaleChecks', 'salesChecked', 'backfillSalesChecked', 'salesAgainstBackfill', 'repriced',
  ].map(key => `${key} ${sumOf(key)}`);
  const maxOf = (key: string) => Math.max(...coverage.map(row => Number(row[key])));
  const switched = coverage.filter(row => row.switched).length;
  const runs = process.env.STOCK_ORACLE_LOG === 'runs'
    ? `\n${coverage.map(row => `${row.method} ${row.seed}: capped ${row.engineCapped}, pools replaced ${row.poolReplaced}, with slack ${row.slackCompared} (at most ${Number(row.maxSlack).toFixed(2)}, outside ${Number(row.maxSlackDiff).toFixed(2)}, taken back ${row.slackTakenBack}), customer returns ${row.customerReturns} (cancelled ${row.returnCancelled}, after a fill ${row.returnAfterFill}, while waiting ${row.returnWhileWaiting}, filled first ${row.returnFilledCovered})`).join('\n')}` : '';
  throw new Error(`STOCK_ORACLE_LOG runs ${coverage.length}: ${summary.join(', ')}, switched ${switched}, max diff ${maxOf('maxDiff')} (with slack ${maxOf('maxSlackDiff').toFixed(2)} outside its range, max slack ${maxOf('maxSlack').toFixed(2)}), max rounding bound ${maxOf('maxSteps').toFixed(2)}, max FIFO diff ${maxOf('maxFifoDiff')}, max sale cost diff ${maxOf('maxSaleDiff').toFixed(2)} (against the backfill ${maxOf('maxBackfillSaleDiff').toFixed(2)}, estimates apart ${maxOf('maxEstimatesApart').toFixed(2)})${runs}`);
});
