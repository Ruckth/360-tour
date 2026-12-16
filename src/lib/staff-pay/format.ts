import { formatMoney } from "@/shared/format";

/** A level-up metric's unit: money in satang, percent in basis points, count as an integer. */
export type MetricUnit = "money" | "percent" | "count";

/** A metric value as staff read it: whole baht ("฿68,400"), a percent ("37%", "37.5%") or a plain count. */
export function metricText(unit: MetricUnit, value: number): string {
  if (unit === "money") return formatMoney(Math.round(value / 100) * 100);
  if (unit === "percent") return `${Math.round(value / 10) / 10}%`;
  return String(value);
}
