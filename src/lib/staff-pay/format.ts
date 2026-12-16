import { formatMoney } from "@/shared/format";

/** A level-up metric's unit: money in satang, percent in basis points, count as an integer. */
export type MetricUnit = "money" | "percent" | "count";

const ROUND = { nearest: Math.round, down: Math.floor, up: Math.ceil } as const;

/**
 * A metric value as staff read it: whole baht ("฿68,400"), a percent to 0.1 ("37%", "37.5%") or a
 * plain count. Round a value shown against a target toward missing it (`down` for at-least goals,
 * `up` for at-most ones), so a goal not yet met never reads as exactly met.
 */
export function metricText(unit: MetricUnit, value: number, round: keyof typeof ROUND = "nearest"): string {
  const to = ROUND[round];
  if (unit === "money") return formatMoney(to(value / 100) * 100);
  if (unit === "percent") return `${to(value / 10) / 10}%`;
  return String(value);
}
