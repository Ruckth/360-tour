import { isCalendarDate } from "convex/shared/dates";

export type SoldSearch = { date?: string; amount?: number; name?: string };

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** A typed day: "2026-12-23", "23/12", "23/12/2026", "23 Dec" or "Dec 23". Without a year, the latest such day. */
function typedDay(text: string, today: string): string | null {
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
  if (iso) return isCalendarDate(iso) ? iso : null;
  const slashed = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/.exec(text);
  const named = /^(\d{1,2})\s+([a-z]{3,9})\.?(?:\s+(\d{4}))?$/i.exec(text) ?? /^([a-z]{3,9})\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?$/i.exec(text);
  let day: number, month: number, year: number | undefined;
  if (slashed) [day, month, year] = [Number(slashed[1]), Number(slashed[2]), slashed[3] ? Number(slashed[3]) : undefined];
  else if (named) {
    const dayFirst = /^\d/.test(named[1]);
    [day, month, year] = [Number(named[dayFirst ? 1 : 2]), MONTHS.indexOf(named[dayFirst ? 2 : 1].slice(0, 3).toLowerCase()) + 1, named[3] ? Number(named[3]) : undefined];
  } else return null;
  // A Buddhist year, as Thai receipts print it.
  if (year !== undefined && year > 2400) year -= 543;
  const on = (inYear: number) => `${inYear}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const thisYear = Number(today.slice(0, 4));
  const date = on(year ?? (on(thisYear) > today ? thisYear - 1 : thisYear));
  return isCalendarDate(date) ? date : null;
}

/** What the one box holds: a day, an exact price ("1,200" or "450.50"), else part of a name. */
export function soldSearch(text: string, today: string): SoldSearch {
  const typed = text.trim();
  const date = typedDay(typed, today);
  if (date) return { date };
  const amount = typed.replace(/^฿\s*/, "").replaceAll(",", "");
  if (/^\d{1,7}(\.\d{1,2})?$/.test(amount)) return { amount: Math.round(Number(amount) * 100) };
  return typed.length >= 2 ? { name: typed } : {};
}
