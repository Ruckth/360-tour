import { ConvexError } from "convex/values";
import { DAY_MS, RESORT_OFFSET_MS } from "convex/shared/time";

/** A resort business date (`YYYY-MM-DD`) in the shop language. Formatted in UTC so it never shifts a day. */
export function formatBusinessDate(iso: string, locale: string, opts: { year?: boolean; weekday?: boolean } = {}) {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    ...(opts.year === false ? {} : { year: "numeric" }),
    ...(opts.weekday ? { weekday: "short" } : {}),
    timeZone: "UTC",
  }).format(Date.UTC(y, m - 1, d));
}

/** An instant on the resort clock (Asia/Bangkok), whatever the guest's device zone. */
export function formatResortInstant(at: number, locale: string, opts: { time?: boolean; year?: boolean } = {}) {
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    ...(opts.year === false ? {} : { year: "numeric" }),
    ...(opts.time ? { hour: "2-digit", minute: "2-digit" } : {}),
    timeZone: "Asia/Bangkok",
  }).format(at);
}

export function formatMonthYear(at: number, locale: string) {
  return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "Asia/Bangkok" }).format(at);
}

/** Integer satang in its own currency. Amounts in different currencies are never added together. */
export function formatSatang(satang: number, currency: string, locale: string) {
  const amount = satang / 100;
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      currencyDisplay: currency === "THB" ? "narrowSymbol" : "symbol",
      minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toLocaleString(locale)}`;
  }
}

export const formatPoints = (points: number, locale: string) => points.toLocaleString(locale);

/** Whole days from one resort date to another (negative when `to` is earlier). */
export function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/** The resort date of an instant. */
export const resortDateOf = (at: number) => new Date(at + RESORT_OFFSET_MS).toISOString().slice(0, 10);

/** The ConvexError code a guest-account write refused with, if any. */
export function errorCode(error: unknown): string | undefined {
  if (!(error instanceof ConvexError)) return undefined;
  const data: unknown = error.data;
  if (typeof data === "string") return data;
  if (data && typeof data === "object" && typeof (data as { code?: unknown }).code === "string") return (data as { code: string }).code;
  return undefined;
}
