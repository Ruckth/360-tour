import { addDays } from "convex/shared/dates";

/** The quick choices for the next visit, from today's resort date. */
export const AHEAD = [
  { id: "1w", label: "1 week", days: 7 }, { id: "2w", label: "2 weeks", days: 14 },
  { id: "1m", label: "1 month", months: 1 }, { id: "3m", label: "3 months", months: 3 },
] as const;

export function addMonths(date: string, months: number) {
  const [year, month, day] = date.split("-").map(Number);
  const last = new Date(Date.UTC(year, month - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + months, Math.min(day, last))).toISOString().slice(0, 10);
}

export const aheadDate = (today: string, choice: (typeof AHEAD)[number]) => "days" in choice ? addDays(today, choice.days) : addMonths(today, choice.months);
