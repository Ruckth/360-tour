import { addDays } from "convex/shared/dates";
import { reportDayCount, type ReportData } from "convex/shared/marketingReport";
import type { BusinessTotals, Roas } from "./report-model";

// Change against the previous period, worked out from two getReport reads (this range and the same
// number of days just before it). Only the headline figures are compared: the second read is as
// expensive as the first, so the chart and the breakdown don't get a comparison.

/** The period of the same length that ends the day before `from`, or null for an invalid range. */
export function previousRange(from: string, to: string): { from: string; to: string } | null {
  const days = reportDayCount(from, to);
  if (days === null) return null;
  return { from: addDays(from, -days), to: addDays(from, -1) };
}

type DayRange = { from: string; to: string };
/** What the change compares: `latest` against `previous`, both whole days and the same length. */
export type ComparisonWindow = { latest: DayRange; previous: DayRange; throughYesterday: boolean };

/**
 * A range that reaches today would set a part day against whole ones, so its change compares both
 * periods through yesterday. Null when there is no whole day to compare (the range is just today).
 */
export function comparisonWindow(from: string, to: string, today: string): ComparisonWindow | null {
  const throughYesterday = to >= today;
  const end = throughYesterday ? addDays(today, -1) : to;
  if (end < from) return null;
  const previous = previousRange(from, end);
  return previous ? { latest: { from, to: end }, previous, throughYesterday } : null;
}

/**
 * The report up to and including `last`, for the change only (the figures on screen keep the whole range).
 * Cash: payments, refunds, sessions and spend are already counted by their day within report.to.
 * Sale dates: each sale's cohort day is its createdDay (the day the chart puts it on).
 */
export function reportThrough(report: ReportData, last: string): ReportData {
  if (last >= report.to) return report;
  return { ...report, to: last, sales: report.basis === "cash" ? report.sales : report.sales.filter((sale) => sale.createdDay <= last) };
}

/**
 * How a figure's change is shown: `relative` money and counts as a percentage, `points` a rate as
 * percentage points, `ratio` ROAS as the difference in ×.
 */
export type ChangeScale = "relative" | "points" | "ratio";
/** Which way is better for the business; `none` for figures that aren't good or bad by themselves. */
export type Better = "up" | "down" | "none";

export type FigureChange = {
  direction: "up" | "down" | "flat";
  /** Short visible text, signed: "+12%", "−0.4 pts", "New", "No change". */
  text: string;
  /** The whole sentence for screen readers. */
  spoken: string;
  tone: "good" | "bad" | "neutral";
};

const pct = (value: number) => {
  const abs = Math.abs(value * 100);
  return abs > 0 && abs < 1 ? "<1%" : `${Math.round(abs).toLocaleString("en-US")}%`;
};

/** The change from `previous` to `current`, or null when either is unavailable. */
export function figureChange(current: number | null, previous: number | null, scale: ChangeScale = "relative", better: Better = "up"): FigureChange | null {
  if (current === null || previous === null || !Number.isFinite(current) || !Number.isFinite(previous)) return null;
  const diff = current - previous;
  const flat: FigureChange = { direction: "flat", text: "No change", spoken: "No change from the previous period", tone: "neutral" };
  let amount: string;
  if (scale === "points") {
    const points = Math.abs(diff * 100);
    if (points < 0.005) return flat;
    amount = `${points.toFixed(2)} pts`;
  } else if (scale === "ratio") {
    if (Math.abs(diff) < 0.005) return flat;
    amount = `${Math.abs(diff).toFixed(2)}×`;
  } else {
    if (diff === 0) return flat;
    // From nothing there is no percentage to show; the direction still follows the difference.
    if (previous === 0) {
      const direction = diff > 0 ? "up" : "down";
      const tone = better === "none" ? "neutral" : direction === better ? "good" : "bad";
      return current > 0
        ? { direction, text: "New", spoken: "New this period: none in the previous period", tone }
        : { direction, text: "Below 0", spoken: "Down below zero from none in the previous period", tone };
    }
    amount = pct(diff / Math.abs(previous));
  }
  const direction = diff > 0 ? "up" : "down";
  const tone = better === "none" ? "neutral" : direction === better ? "good" : "bad";
  return {
    direction,
    text: `${direction === "up" ? "+" : "−"}${amount}`,
    spoken: `${direction === "up" ? "Up" : "Down"} ${amount.replace("pts", "points").replace("<1%", "less than 1%")} from the previous period`,
    tone,
  };
}

const roasValue = (roas: Roas) => (roas.kind === "value" ? roas.value : null);

/** The headline figures' changes, by the tile each one belongs to. */
export type HeadlineChanges = Record<"hero" | "business" | "visits" | "paid" | "rate" | "discounts" | "collected" | "refunds" | "firstPaid" | "roas", FigureChange | null>;

export function headlineChanges(current: BusinessTotals, previous: BusinessTotals, cash: boolean): HeadlineChanges {
  return {
    hero: figureChange(cash ? current.all.net : current.tracked.net, cash ? previous.all.net : previous.tracked.net),
    business: figureChange(current.all.net, previous.all.net),
    visits: figureChange(current.trackedSessions, previous.trackedSessions),
    paid: figureChange(current.tracked.paid, previous.tracked.paid),
    rate: figureChange(current.conv, previous.conv, "points"),
    discounts: cash ? figureChange(current.all.discount, previous.all.discount, "relative", "none") : figureChange(current.tracked.discount, previous.tracked.discount, "relative", "none"),
    collected: figureChange(current.all.collected, previous.all.collected),
    refunds: figureChange(current.all.refunded, previous.all.refunded, "relative", "down"),
    firstPaid: figureChange(current.all.paid, previous.all.paid),
    roas: figureChange(roasValue(current.roas), roasValue(previous.roas), "ratio"),
  };
}
