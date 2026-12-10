import { calendarIntlLocale } from "convex/shared/dates";
import { RESORT_TIME_ZONE } from "convex/shared/time";

const MAX_FORMATTER_CACHE = 32;
const dateFormatCache = new Map<string, Intl.DateTimeFormat>();
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

function getDateFormatter(
  locale: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  const cached = dateFormatCache.get(key);
  if (cached) return cached;

  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat(locale, options);
  } catch {
    formatter = new Intl.DateTimeFormat("en-GB", options);
  }

  if (dateFormatCache.size >= MAX_FORMATTER_CACHE) {
    dateFormatCache.delete(dateFormatCache.keys().next().value!);
  }
  dateFormatCache.set(key, formatter);
  return formatter;
}

function parseIsoUtcDate(iso: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

export type FormatDateOptions = {
  /**
   * Site or BCP-47 locale (`"en"`, `"th"`, etc.).
   * When omitted, uses `"en-GB"` (`"1 Nov 2026"`) to match admin/marketing copy.
   * When `"th"`, applies the Buddhist calendar (`th-TH-u-ca-buddhist`).
   */
  locale?: string;
  /**
   * - `"short"`: day + short month without year (`"14 Nov"`).
   * - `"medium"` (default): day + short month + year (`"14 Nov 2026"` / `"Nov 14, 2026"`).
   * - `"long"`: short weekday + day + short month + year (`"Sat, Nov 14, 2026"`).
   * - `"monthYear"`: full month + year (`"November 2026"`).
   */
  style?: "short" | "medium" | "long" | "monthYear";
  /** Include short weekday (e.g. `"Sat"`). Overrides style default when set. */
  weekday?: boolean;
  /** Include year. Overrides style default when set. */
  year?: boolean;
  /** Time zone for epoch timestamps. Defaults to `RESORT_TIME_ZONE` (`"Asia/Bangkok"`). Ignored for ISO dates (always UTC). */
  timeZone?: string;
  /** Returned when an ISO date string is invalid or empty. Defaults to returning the input string. */
  fallback?: string;
};

export type FormatDateTimeOptions = {
  /**
   * Site or BCP-47 locale.
   * When omitted, uses 24-hour `"en-GB"` export style (`"3 Nov 2026, 10:12"`).
   */
  locale?: string;
  /** Include year. Defaults to `true`. */
  year?: boolean;
  /** Optional time-zone label (e.g. `"short"` for guest hold deadlines). */
  timeZoneName?: "short";
  /** Time zone for the timestamp. Defaults to `RESORT_TIME_ZONE` (`"Asia/Bangkok"`); `"local"` uses the viewer's own zone. */
  timeZone?: string;
};

export type FormatDateRangeOptions = {
  /** When set, formats using `Intl.DateTimeFormat.formatRange` in the guest's calendar locale. */
  locale?: string;
};

/**
 * Formats either a resort business date (`"YYYY-MM-DD"`, rendered in UTC so browser time zones never
 * shift the day) or an epoch timestamp (`number`, rendered in `Asia/Bangkok` by default).
 */
export function formatDate(value: string | number, options: FormatDateOptions = {}): string {
  const isIso = typeof value === "string";
  const target = isIso ? parseIsoUtcDate(value) : value;
  if (target === null) return options.fallback ?? (value as string);

  const style = options.style ?? "medium";
  const locale = options.locale ? calendarIntlLocale(options.locale) : "en-GB";
  const timeZone = isIso ? "UTC" : (options.timeZone ?? RESORT_TIME_ZONE);

  if (style === "monthYear") {
    return getDateFormatter(locale, { month: "long", year: "numeric", timeZone }).format(target);
  }

  const includeYear = options.year ?? style !== "short";
  const includeWeekday = options.weekday ?? style === "long";

  const formatted = getDateFormatter(locale, {
    day: "numeric",
    month: "short",
    ...(includeYear ? { year: "numeric" } : {}),
    ...(includeWeekday ? { weekday: "short" } : {}),
    timeZone,
  }).format(target);
  return options.locale ? formatted : enGbShortMonths(formatted);
}

/** Newer ICU writes September as "Sept" in en-GB; admin text and ranges use "Sep". */
function enGbShortMonths(text: string) {
  return text.replace(/\bSept\b/, "Sep");
}

/**
 * Formats an epoch timestamp with date and time in the resort time zone (`Asia/Bangkok` by default).
 * Without a locale, emits 24-hour admin/export format (`"3 Nov 2026, 10:12"`).
 */
export function formatDateTime(instant: number, options: FormatDateTimeOptions = {}): string {
  const includeYear = options.year ?? true;
  const timeZone = options.timeZone === "local" ? undefined : (options.timeZone ?? RESORT_TIME_ZONE);

  if (!options.locale) {
    return enGbShortMonths(getDateFormatter("en-GB", {
      day: "numeric",
      month: "short",
      ...(includeYear ? { year: "numeric" } : {}),
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      ...(options.timeZoneName ? { timeZoneName: options.timeZoneName } : {}),
      timeZone,
    })
      .format(instant)
      .replace(/ at /, ", "));
  }

  return getDateFormatter(calendarIntlLocale(options.locale), {
    day: "numeric",
    month: "short",
    ...(includeYear ? { year: "numeric" } : {}),
    hour: "numeric",
    minute: "2-digit",
    ...(options.timeZoneName ? { timeZoneName: options.timeZoneName } : {}),
    timeZone,
  }).format(instant);
}

function isoParts(iso: string) {
  const [year, month, day] = iso.split("-").map(Number);
  return { year, month: SHORT_MONTHS[(month ?? 1) - 1] ?? "", day };
}

function compactIsoDay(iso: string) {
  const { year, month, day } = isoParts(iso);
  return `${day} ${month} ${year}`;
}

/**
 * Formats an inclusive ISO date range (`YYYY-MM-DD`):
 * - Admin/default: `"1–30 Nov 2026"`, `"1 Nov–20 Dec 2026"`, `"20 Dec 2025–5 Jan 2026"`,
 *   `"from 15 Nov 2026"`, `"until 30 Nov 2026"`, or `"Ongoing"` without either end.
 * - Localized (`options.locale`): uses `Intl.DateTimeFormat.formatRange` in UTC.
 */
export function formatDateRange(
  from?: string,
  to?: string,
  options: FormatDateRangeOptions = {},
): string {
  if (options.locale && from && to) {
    const start = parseIsoUtcDate(from);
    const end = parseIsoUtcDate(to);
    if (start && end) {
      const formatter = getDateFormatter(calendarIntlLocale(options.locale), {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      });
      return typeof formatter.formatRange === "function"
        ? formatter.formatRange(start, end)
        : `${formatter.format(start)} – ${formatter.format(end)}`;
    }
  }

  if (from && to) {
    if (from === to) return compactIsoDay(from);
    const a = isoParts(from);
    const b = isoParts(to);
    if (a.year === b.year && a.month === b.month) return `${a.day}–${b.day} ${b.month} ${b.year}`;
    if (a.year === b.year) return `${a.day} ${a.month}–${b.day} ${b.month} ${b.year}`;
    return `${compactIsoDay(from)}–${compactIsoDay(to)}`;
  }
  if (from) return `from ${compactIsoDay(from)}`;
  if (to) return `until ${compactIsoDay(to)}`;
  return "Ongoing";
}
