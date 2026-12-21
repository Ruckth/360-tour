/**
 * Stock valuation math (B1), in integer satang. Pure: callers pass amounts and get amounts back.
 *
 * Every proportional share rounds half up exactly as `purchaseValue` does (BigInt, so large values stay exact), and
 * a take of everything that is left returns all of it, so a row or total that reaches zero units is worth zero.
 * The FIFO drain and the deficit fill follow Odoo's `_run_fifo` / `_run_fifo_vacuum`; the moving average follows
 * IAS 2 ¶27 ("as each additional shipment is received").
 */

import { v, type Infer } from 'convex/values';
import { addMonths } from '../membership';
import { purchaseValue, type PurchasePack } from './stock';

/** The company's one cost method (TAS 2 ¶25, TFRS for NPAEs 8.9): FIFO or moving weighted average. */
export const stockCostMethod = v.union(v.literal('fifo'), v.literal('average'));
export type CostMethod = Infer<typeof stockCostMethod>;
/** Every cost method, in the order forms list them. */
export const costMethods: readonly CostMethod[] = ['fifo', 'average'];
export const isCostMethod = (value: unknown): value is CostMethod => costMethods.includes(value as CostMethod);

/** A method change's approval reference and reason: longer text is refused. */
export const COST_CHANGE_APPROVAL_REF_MAX = 100;
export const COST_CHANGE_REASON_MAX = 500;
/** How far ahead a method change may start: the 1st of one of the next 12 months. */
export const COST_CHANGE_MONTHS_AHEAD = 12;

/** The days a method change may start on, from today's resort day (YYYY-MM-DD): the 1st of each of the next 12 months. */
export function costChangeStarts(today: string): string[] {
  const thisMonth = `${today.slice(0, 7)}-01`;
  return Array.from({ length: COST_CHANGE_MONTHS_AHEAD }, (_, index) => addMonths(thisMonth, index + 1));
}
export const stockCostQuality = v.union(v.literal('actual'), v.literal('estimated'), v.literal('missing'));
export type CostQuality = Infer<typeof stockCostQuality>;
/** A unit cost kept as a ratio (satang for `quantity` base units), never rounded per unit. */
export type UnitCost = { value: number; quantity: number };

/** Deficit rows one invocation fills (or rows it unlists); the rest go to a scheduled run, so no call writes too much. */
export const STOCK_FILLS_PER_CALL = 500;

const rank: Record<CostQuality, number> = { actual: 0, estimated: 1, missing: 2 };

/** The weaker of two cost qualities: missing, then estimated, then actual. */
export function worstQuality(a: CostQuality, b: CostQuality): CostQuality {
  return rank[a] >= rank[b] ? a : b;
}

type MovementRow = { scope: 'branch' | 'transit'; branchId: string; quantity: number; value: number; cost: CostQuality };

/**
 * What a movement moved, as its log entry shows it: its cost rows at its branch (else, for a transfer shortfall, the
 * rows in transit), every row with its stored quality, corrections and entered costs included. Null when no row values
 * it. Balance rows (seed, merge) belong to no movement and never count.
 */
export function movementValue(rows: readonly MovementRow[], branchId: string) {
  const branchRows = rows.filter(row => row.scope === 'branch' && row.branchId === branchId);
  const counted = branchRows.length ? branchRows : rows.filter(row => row.scope === 'transit');
  if (!counted.length) return null;
  return {
    quantity: counted.reduce((sum, row) => sum + row.quantity, 0),
    value: counted.reduce((sum, row) => sum + row.value, 0),
    cost: counted.reduce<CostQuality>((worst, row) => worstQuality(worst, row.cost), 'actual'),
    inTransit: !branchRows.length,
  };
}

function floorDiv(numerator: bigint, denominator: bigint) {
  const quotient = numerator / denominator;
  return quotient * denominator !== numerator && numerator < 0n ? quotient - 1n : quotient;
}

/** `value × part ÷ whole` rounded half up: the floor of x + ½, the same rounding as `purchaseValue`. */
function scaled(value: number, part: number, whole: number): number {
  if (!Number.isSafeInteger(value) || !Number.isSafeInteger(part) || !Number.isSafeInteger(whole) || whole <= 0 || part < 0) {
    throw new Error('Invalid stock value input'); // invariant-only: callers pass whole units and satang
  }
  const result = Number(floorDiv(2n * BigInt(value) * BigInt(part) + BigInt(whole), 2n * BigInt(whole)));
  if (!Number.isSafeInteger(result)) throw new Error('Stock value out of range'); // invariant-only: bounded by MAX_MONEY inputs
  return result;
}

/**
 * A share of `value` for `part` of `whole` units, rounded half up. `part === whole` returns `value` unchanged:
 * the last take is exact. `value` may be negative (a deficit); `whole` must be positive.
 */
export function proportionalValue(value: number, part: number, whole: number): number {
  if (part > whole) throw new Error('A share cannot exceed the whole'); // invariant-only: callers cap the take
  if (part === whole) return value;
  return part === 0 ? 0 : scaled(value, part, whole);
}

/** The value of `quantity` units at a unit cost ratio (any quantity, rounded half up). */
export function valueAt(cost: UnitCost, quantity: number): number {
  return quantity === cost.quantity ? cost.value : scaled(cost.value, quantity, cost.quantity);
}

export type OpenAmount = { remainingQty: number; remainingValue: number };

/** Take `quantity` units out of an open amount: proportional to what it still holds, and all of it on the last take. */
export function takeFrom(open: OpenAmount, quantity: number): number {
  return proportionalValue(open.remainingValue, quantity, open.remainingQty);
}

/**
 * FIFO drain: take `quantity` units from positive open rows in the given (oldest-first) order. Returns each take and
 * the total value taken; it never takes more than the rows hold.
 */
export function drainPlan(rows: OpenAmount[], quantity: number) {
  const takes: { index: number; quantity: number; value: number }[] = [];
  let left = quantity;
  let value = 0;
  for (const [index, row] of rows.entries()) {
    if (left <= 0) break;
    if (row.remainingQty <= 0) continue;
    const take = Math.min(left, row.remainingQty);
    const taken = takeFrom(row, take);
    takes.push({ index, quantity: take, value: taken });
    value += taken;
    left -= take;
  }
  return { takes, quantity: quantity - left, value };
}

/** Moving-average issue: the average of what is on hand, and the whole value when the issue empties it. */
export function averageIssue(total: { quantity: number; value: number }, quantity: number): number {
  return proportionalValue(total.value, quantity, total.quantity);
}

/**
 * Fill deficit rows (remainingQty < 0, oldest first) with an inbound amount. The filled units take the inbound's
 * actual cost; each fill returns the estimate it replaces and the correction (actual − estimate, as an outbound
 * value) to record on the original issue. The inbound left over opens a normal row.
 */
export function fillDeficits(deficits: OpenAmount[], inbound: { quantity: number; value: number }) {
  const rest = { remainingQty: inbound.quantity, remainingValue: inbound.value };
  const fills: { index: number; quantity: number; actual: number; estimate: number; correction: number }[] = [];
  for (const [index, deficit] of deficits.entries()) {
    if (rest.remainingQty <= 0) break;
    if (deficit.remainingQty >= 0) continue;
    const quantity = Math.min(rest.remainingQty, -deficit.remainingQty);
    const actual = takeFrom(rest, quantity);
    rest.remainingQty -= quantity;
    rest.remainingValue -= actual;
    // The deficit's own value is negative: its share for the filled units, exact on the last fill.
    const estimate = proportionalValue(deficit.remainingValue, quantity, -deficit.remainingQty);
    fills.push({ index, quantity, actual, estimate, correction: 0 - actual - estimate });
  }
  return { fills, rest: { quantity: rest.remainingQty, value: rest.remainingValue } };
}

/**
 * A reversal at the original movement's own cost: `quantity` of `original` (its units and the value they carried,
 * both positive), after `prior` units and value already came back. Each reversal takes its share of what is left, so
 * the last takes exactly what is left and a full return nets the original to zero; while the original's value stays
 * put, no share of a value of zero or more goes below zero.
 */
export function originalCostShare(
  original: { quantity: number; value: number }, prior: { quantity: number; value: number }, quantity: number,
): number {
  if (original.quantity <= 0) return 0;
  const left = { quantity: original.quantity - prior.quantity, value: original.value - prior.value };
  if (quantity >= left.quantity) return left.value;
  return proportionalValue(left.value, quantity, left.quantity);
}

/** The company's cost setting as the rules need it: the started method and each approved change. */
export type CostingRules = { method: CostMethod; changes?: { to: CostMethod; effectiveAt: number }[] };

/** The method in effect at `at`: the started method, then each approved change from its effective date. */
export function methodAt(costing: CostingRules, at: number): CostMethod {
  let method = costing.method;
  for (const change of [...costing.changes ?? []].sort((a, b) => a.effectiveAt - b.effectiveAt)) {
    if (change.effectiveAt <= at) method = change.to;
  }
  return method;
}

/** The quality of an average: missing if anything in it lacks a cost, estimated if anything is estimated. */
export function averageQuality(listed: { estimated: number; missing: number }): CostQuality {
  return listed.missing > 0 ? 'missing' : listed.estimated > 0 ? 'estimated' : 'actual';
}

/** A known inbound value the ledger can carry: whole satang, zero or more. */
export function ledgerValue(value: number | undefined): { value: number } | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? { value } : undefined;
}

/** An operation line's entered cost (satang per base unit) for its inbound units. */
export function enteredValue(unitCost: number | undefined, quantity: number) {
  return ledgerValue(unitCost === undefined || quantity <= 0 ? undefined : unitCost * quantity);
}

/** A priced receipt line's value for its accepted units: the same satang purchasing records (pack cost, remainder). */
export function receiptValue(units: number, line: { unitCost?: number; pack?: PurchasePack; valueRemainder?: number }) {
  return ledgerValue(line.unitCost === undefined || units <= 0 ? undefined : purchaseValue(units, line).value);
}

/** The movement input that carries a known value: `{ cost }`, or nothing when the value is unknown. */
export function costInput(cost: { value: number } | undefined): { cost?: { value: number } } {
  return cost ? { cost } : {};
}
