import { v, type Infer } from 'convex/values';
import { shiftMonth } from '../calendar';
import { MAX_MONEY } from '../money';
import { revenueRemaining } from '../serviceVat';
import { resortLocalParts, resortMidnight } from '../time';
import { apportionMoney } from './allocation';
import { incrementalShare } from './returns';
import { proportionalValue, worstQuality, type CostQuality } from './stockCost';

/**
 * Retail margins (B2), pure rules. A retail line's sale, returns and void each land in their own Bangkok month as an
 * entry of units, revenue excluding VAT and cost, all in satang. Revenue follows what the receipt records: the line's
 * frozen paid share less its share of the receipt's VAT (`serviceReceiptShares`, as service profitability splits it),
 * and a return takes back the paid share the return itself computed (`incrementalShare`), with the line's VAT going
 * down in step (`revenueRemaining`). Cost is the stock valuation layers' value, never a guess: a cost that isn't actual
 * is counted, so a margin built on it shows as incomplete.
 */

/** One month of a retail line, or of an item at a branch (the sum of its lines). `estimated` / `missing` count entries. */
export const marginEntry = v.object({
  month: v.string(), units: v.number(), revenue: v.number(), cost: v.number(), estimated: v.number(), missing: v.number(),
});
export type MarginEntry = Infer<typeof marginEntry>;
type Amounts = Omit<MarginEntry, 'month'>;

/** The longest period one margin report covers, in months. */
export const MARGIN_MONTHS_MAX = 12;

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
export const isMonth = (value: string) => MONTH_PATTERN.test(value);

/** The Bangkok calendar month (`YYYY-MM`) an instant falls in. */
export const resortMonth = (instant: number) => resortLocalParts(instant).date.slice(0, 7);

/** `[from, to)`: Bangkok midnight on the month's 1st up to Bangkok midnight on the next month's 1st. */
export function resortMonthWindow(month: string) {
  return { from: resortMidnight(`${month}-01`), to: resortMidnight(`${shiftMonth(month, 1)}-01`) };
}

/** The months from `from` through `to`, oldest first; empty when `to` is before `from`. */
export function monthsThrough(from: string, to: string): string[] {
  const months: string[] = [];
  for (let month = from; month <= to && months.length <= MARGIN_MONTHS_MAX; month = shiftMonth(month, 1)) months.push(month);
  return months;
}

/** A cost read from the layers: its value (positive for what left stock) and the worst quality of its rows. */
export type LayerCost = { value: number; cost: CostQuality };

export type RetailLineFacts = {
  /** When the sale counts (the receipt's payment business date) and its units, frozen paid share and receipt VAT share. */
  sale: { at: number; units: number; paidShare: number; vatShare: number; returnedAmount: number };
  /** The sale movement's cost for this line's units; null when no layer values it (valuation off, or not reached). */
  saleCost: LayerCost | null;
  /**
   * Completed returns of the line, oldest first: units back (sellable or not), how many of them went back on the shelf,
   * and the cost those came back at (null when no layer values them).
   */
  returns: { at: number; units: number; sellable: number; cost: LayerCost | null }[];
  /** A paid receipt voided later: what is left of the line goes back with the receipt, in the void's month. */
  voidedAt?: number;
};

const quality = (cost: LayerCost | null): Pick<Amounts, 'estimated' | 'missing'> => {
  const known = cost?.cost ?? 'missing';
  return { estimated: known === 'estimated' ? 1 : 0, missing: known === 'missing' ? 1 : 0 };
};

function add(entries: Map<string, Amounts>, at: number, amounts: Amounts) {
  const month = resortMonth(at);
  const sum = entries.get(month) ?? { units: 0, revenue: 0, cost: 0, estimated: 0, missing: 0 };
  entries.set(month, {
    units: sum.units + amounts.units, revenue: sum.revenue + amounts.revenue, cost: sum.cost + amounts.cost,
    estimated: sum.estimated + amounts.estimated, missing: sum.missing + amounts.missing,
  });
}

/**
 * A retail line's entries, one per month with activity, oldest first. Returns take back the paid share for their units
 * (the last one closes on what the line records as returned), and their revenue less the VAT that share carried; a
 * void takes back what is left at the sale's own cost. Units that came back damaged lose their revenue but keep their
 * cost: the goods are gone.
 */
export function retailLineEntries(facts: RetailLineFacts): MarginEntry[] {
  const { sale, saleCost } = facts;
  const entries = new Map<string, Amounts>();
  const revenueAt = (returned: number) => revenueRemaining(sale.paidShare - returned, sale.paidShare, sale.vatShare);
  const saleValue = saleCost?.value ?? 0;
  add(entries, sale.at, { units: sale.units, revenue: revenueAt(0), cost: saleValue, ...quality(saleCost) });
  let units = 0;
  let returned = 0;
  let costBack = 0;
  facts.returns.forEach((item, index) => {
    const through = Math.min(sale.units, units + item.units);
    // The last return closes on the amount the receipt records, whatever rule priced it.
    const last = index === facts.returns.length - 1;
    const amount = last ? sale.returnedAmount : incrementalShare(sale.paidShare, { unitsSold: sale.units, unitsBefore: 0, unitsThrough: through }).total;
    const back = item.cost?.value ?? 0;
    // Units back on the shelf bring their cost back; with no layer to say what, that cost is missing.
    add(entries, item.at, {
      units: units - through, revenue: revenueAt(amount) - revenueAt(returned), cost: -back,
      ...(item.sellable > 0 ? quality(item.cost) : { estimated: 0, missing: 0 }),
    });
    units = through;
    returned = amount;
    costBack += back;
  });
  if (facts.voidedAt !== undefined) {
    add(entries, facts.voidedAt, { units: units - sale.units, revenue: -revenueAt(returned), cost: costBack - saleValue, ...quality(saleCost) });
  }
  // A month that nets to nothing (sold and returned within it) keeps no entry, unless a cost in it isn't known: goods
  // returned damaged are gone at a cost nobody knows, so the month must still show as incomplete.
  return [...entries].sort(([a], [b]) => a.localeCompare(b)).map(([month, amounts]) => ({ month, ...amounts }))
    .filter(entry => entry.units || entry.revenue || entry.cost || entry.estimated || entry.missing);
}

/**
 * A movement's cost split over the rows that took its units (`units`, in order), by units with the largest remainder
 * (`apportionMoney`), so the parts add up to what the ledger says the movement moved. Units the movement moved beyond
 * these keep their own share. Past the largest amount apportionMoney takes, each part is rounded on its own.
 */
export function splitCost(cost: LayerCost | null, units: readonly number[], whole: number): (LayerCost | null)[] {
  if (!cost) return units.map(() => null);
  const taken = units.reduce((sum, part) => sum + part, 0);
  const weights = [...units, Math.max(0, whole - taken)];
  const total = weights.reduce((sum, part) => sum + part, 0);
  const amount = Math.abs(cost.value);
  const shares = total <= 0 ? weights.map(() => 0)
    : amount <= MAX_MONEY ? apportionMoney(amount, weights)
    : weights.map(part => proportionalValue(amount, part, total));
  const sign = cost.value < 0 ? -1 : 1;
  // `0 +` keeps a zero positive (−1 × 0 is −0).
  return units.map((_, index) => ({ value: 0 + sign * (shares[index] ?? 0), cost: cost.cost }));
}

type MovementRow = { _id: string; value: number; cost: CostQuality; source: string; linkedLayerId?: string };

/**
 * The cost a sale or return moved at, for margins: `sign` × Σ value of its rows (−1 makes what left stock positive)
 * and the worst quality, corrections included; null when no row values it. Revaluations stay out: entering a cost
 * later re-prices the stock still on hand and doesn't change what a past sale cost. A row that was revalued moved at
 * its estimate (or at no cost, when its value was 0), whatever quality it shows now. Losses read the log's own value
 * instead (`movementValue`), revaluations included.
 */
export function movedCost(rows: readonly MovementRow[], sign: 1 | -1): LayerCost | null {
  const revalued = new Set(rows.flatMap(row => row.source === 'revaluation' && row.linkedLayerId ? [row.linkedLayerId] : []));
  const moved = rows.filter(row => row.source !== 'revaluation');
  if (!moved.length) return null;
  return {
    // `0 +` keeps a zero positive (−1 × 0 is −0).
    value: 0 + sign * moved.reduce((sum, row) => sum + row.value, 0),
    cost: moved.reduce<CostQuality>((worst, row) =>
      worstQuality(worst, revalued.has(row._id) ? (row.value === 0 ? 'missing' : 'estimated') : row.cost), 'actual'),
  };
}

/** Per month, what `after` adds to `before` (both one line's entries): the change to apply to the monthly totals. */
export function entryChanges(before: readonly MarginEntry[], after: readonly MarginEntry[]): MarginEntry[] {
  const changes = new Map<string, Amounts>();
  const apply = (entry: MarginEntry, sign: 1 | -1) => {
    const sum = changes.get(entry.month) ?? { units: 0, revenue: 0, cost: 0, estimated: 0, missing: 0 };
    changes.set(entry.month, {
      units: sum.units + sign * entry.units, revenue: sum.revenue + sign * entry.revenue, cost: sum.cost + sign * entry.cost,
      estimated: sum.estimated + sign * entry.estimated, missing: sum.missing + sign * entry.missing,
    });
  };
  for (const entry of before) apply(entry, -1);
  for (const entry of after) apply(entry, 1);
  return [...changes].map(([month, amounts]) => ({ month, ...amounts }))
    .filter(entry => entry.units || entry.revenue || entry.cost || entry.estimated || entry.missing);
}

/** Margin in satang and as a share of revenue in basis points (null when there is no revenue to divide by). */
export function marginOf(revenue: number, cost: number) {
  const margin = revenue - cost;
  return { margin, marginBp: revenue > 0 ? Math.round((margin * 10_000) / revenue) : null };
}
