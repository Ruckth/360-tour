import { tz } from "@date-fns/tz";
import { format } from "date-fns";
import { useEffect, useState } from "react";
import type { DayPickerProps } from "react-day-picker";
import { calendarIntlLocale, isCalendarDate } from "convex/shared/dates";
import { DAY_MS, RESORT_TIME_ZONE, resortMidnight, resortTodayIso } from "convex/shared/time";
import { timeOffInput } from "convex/shared/timeOff";

/*
 * Every date and time the app shows, and the date-picker values behind them. Business dates are
 * resort (Bangkok) days as "YYYY-MM-DD"; pickers hold local Date parts (see dateToIso). Business
 * arithmetic lives in convex/shared/time and convex/shared/dates. Lint keeps Intl.DateTimeFormat
 * and toLocale*String here (architecture/no-date-intl).
 */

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

/**
 * A span of whole calendar months (`YYYY-MM`) in `locale`: "Oct – Dec 2026", or one month as "December 2026" (the Thai
 * calendar in Thai), as the stock reports name their period.
 */
export function formatMonthSpan(from: string, to: string, locale: string): string {
  if (from === to) return formatDate(`${from}-01`, { style: "monthYear", locale });
  const start = parseIsoUtcDate(`${from}-01`);
  const end = parseIsoUtcDate(`${to}-01`);
  if (!start || !end) return `${from} – ${to}`;
  const formatter = getDateFormatter(calendarIntlLocale(locale), { month: "short", year: "numeric", timeZone: "UTC" });
  const text = typeof formatter.formatRange === "function" ? formatter.formatRange(start, end) : `${formatter.format(start)} – ${formatter.format(end)}`;
  return text.replace(/\bSept\b/g, "Sep");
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

// ---------------------------------------------------------------------------------------------
// Staff (admin) dates and times.

/*
 * How the admin shows a moment: "14 Nov, 13:07", "14 Nov" and "13:07", always in resort
 * (Bangkok) time, whatever the device's zone. The year is added only when it isn't the current
 * year in Bangkok: "28 Dec 2025, 09:30". Guest-facing text, the printed receipt and exports keep
 * their own formats; date inputs keep theirs.
 */
const IN_RESORT = { in: /* @__PURE__ */ tz(RESORT_TIME_ZONE) };

/**
 * A date-fns `format` in resort (Bangkok) time, whatever the device's zone, as the order history and
 * payment dates show it: receipts and the Orders list read the same on every till.
 */
export const formatResort = (ms: number, pattern: string) => format(ms, pattern, IN_RESORT);
const sameYear = (ms: number, now: number) => formatResort(ms, "yyyy") === formatResort(now, "yyyy");

type StaffDateOptions = {
  /** "Mon 14 Nov": for schedules, where the day of the week matters. */
  weekday?: boolean;
  /** "Now" for the year rule; tests pass it. */
  now?: number;
};

/** "14 Nov", "Mon 14 Nov", or "14 Nov 2025" outside the current year. */
export function staffDate(ms: number, { weekday = false, now = Date.now() }: StaffDateOptions = {}) {
  const day = `${weekday ? "EEE " : ""}d MMM`;
  return formatResort(ms, sameYear(ms, now) ? day : `${day} yyyy`);
}

/** "13:07", 24-hour. */
export const staffTime = (ms: number) => formatResort(ms, "HH:mm");

/** "14 Nov, 13:07", or "28 Dec 2025, 09:30" outside the current year. */
export function staffDateTime(ms: number, options: StaffDateOptions = {}) {
  return `${staffDate(ms, options)}, ${staffTime(ms)}`;
}

/**
 * The admin calendars' date-fns formats in the same style: a 24-hour clock and day before
 * month ("Saturday 14 November 2026"). Pass as `i18n.formats`.
 */
export const STAFF_CALENDAR_FORMATS = {
  dayTitle: "EEEE d MMMM yyyy",
  agendaDayHeader: "EEEE d MMMM",
  moreDayHeader: "EEEE d MMMM",
  timeGutter: "HH:mm",
  timeGutterMinute: "HH:mm",
  eventTime: "HH:mm",
};

/** Shown under every schedule confirmation. */
export const RESORT_ZONE_LABEL = "All times: Bangkok";

/** "Mon 28 Sep (all day)", "Mon 28 Sep – Wed 30 Sep" or "Mon 28 Sep, 09:00 – 12:00". */
export function formatTimeOff(range: { start: number; end: number }) {
  const input = timeOffInput(range);
  const day = (iso: string) => staffDate(resortMidnight(iso), { weekday: true });
  if (!input.startTime && !input.endTime) {
    return input.from === input.to ? `${day(input.from)} (all day)` : `${day(input.from)} – ${day(input.to)}`;
  }
  const start = `${day(input.from)}, ${staffTime(range.start)}`;
  const end = input.to === input.from ? staffTime(range.end) : `${day(input.to)}, ${staffTime(range.end)}`;
  return `${start} – ${end}`;
}

/** "Mon" for a calendar date, in English, whatever the device's zone. */
export const isoWeekdayShort = (iso: string) =>
  getDateFormatter("en-US", { weekday: "short", timeZone: "UTC" }).format(Date.parse(`${iso}T00:00:00Z`));

/** A sleeping computer stops timers too, so the day is looked at again at least this often. */
const DAY_CHECK_MS = 60_000;
/** Coming back to the page, however that shows: the tab, the window, the page kept by Back, the network. */
const RETURNS = [["visibilitychange", () => document], ["focus", () => window], ["pageshow", () => window], ["online", () => window]] as const;

/** Advances the desk day at Bangkok midnight (or earlier by advanceMs), including on tab resume. */
export function useResortBusinessDate(advanceMs = 0) {
  const [day, setDay] = useState(() => resortTodayIso(Date.now() + advanceMs));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function update() {
      clearTimeout(timer);
      const now = Date.now() + advanceMs;
      const next = resortTodayIso(now);
      setDay(next);
      timer = setTimeout(update, Math.min(resortMidnight(next) + DAY_MS - now, DAY_CHECK_MS));
    }
    update();
    for (const [name, target] of RETURNS) target().addEventListener(name, update);
    return () => {
      clearTimeout(timer);
      for (const [name, target] of RETURNS) target().removeEventListener(name, update);
    };
  }, [advanceMs]);
  return day;
}

// ---------------------------------------------------------------------------------------------
// Guest pages in the page's own locale.

/**
 * The short month of a calendar date in `locale` ("Dec"), as the account's date chips show it; with
 * `year`, also its year in the guest's calendar ("Dec 2026", Thai "ธ.ค. 2569").
 */
export function isoMonthShort(iso: string, locale: string, { year = false } = {}) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Intl.DateTimeFormat(calendarIntlLocale(locale), { month: "short", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" })
    .format(Date.UTC(y ?? 2000, (m ?? 1) - 1, d ?? 1));
}

/** A month's full name in `locale` (1 = "January"). */
export const monthNameLong = (month: number, locale: string) =>
  new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" }).format(Date.UTC(2000, month - 1, 1));

/** The viewer's own IANA time zone ("Asia/Bangkok"), as the browser reports it. */
export const viewerTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

// ---------------------------------------------------------------------------------------------
// Date pickers.

// Keep repeated calendar renders cheap without retaining every possible locale forever.
const formatterCache = new Map<string, NonNullable<DayPickerProps["formatters"]>>();

function getFormatters(locale: string) {
  const intlLocale = calendarIntlLocale(locale);
  const cached = formatterCache.get(intlLocale);
  if (cached) return cached;
  const month = new Intl.DateTimeFormat(intlLocale, {
    month: "long", year: "numeric",
  });
  const weekday = new Intl.DateTimeFormat(intlLocale, { weekday: "short" });
  const calendar: NonNullable<DayPickerProps["formatters"]> = {
    formatCaption: (value: Date) => month.format(value),
    formatWeekdayName: (value: Date) => weekday.format(value).replace(/\.$/, ""),
  };
  if (formatterCache.size >= 8) {
    formatterCache.delete(formatterCache.keys().next().value!);
  }
  formatterCache.set(intlLocale, calendar);
  return calendar;
}

export function formatPickerDate(
  value: string,
  locale = "en",
  placeholder = "Select date",
) {
  return formatDate(value, { locale, fallback: placeholder });
}

export function getCalendarFormatters(
  locale: string,
): NonNullable<DayPickerProps["formatters"]> {
  return getFormatters(locale);
}

/** Month and year names for a calendar caption that offers them as lists (Buddhist years for Thai). */
export function getCalendarListFormatters(locale: string) {
  const intlLocale = calendarIntlLocale(locale);
  const month = new Intl.DateTimeFormat(intlLocale, { month: "long" });
  const year = new Intl.DateTimeFormat(intlLocale, { year: "numeric" });
  return {
    formatMonthDropdown: (value: Date) => month.format(value),
    formatYearDropdown: (value: Date) => year.format(value),
  };
}

/** Calendar values are local date parts, never UTC timestamps. */
export function dateToIso(date: Date | undefined): string {
  if (!date || !Number.isFinite(date.getTime())) return "";
  return `${String(date.getFullYear()).padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function isoToDate(value: string): Date | undefined {
  if (!isCalendarDate(value)) return undefined;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(0, 0, 0, 0);
  return dateToIso(date) === value ? date : undefined;
}

export function isTimeValue(value: string): boolean {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function parseLocalDateTime(
  value: string,
): { date: string; time: string } | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return undefined;
  const [date, time, extra] = value.split("T");
  return !extra && isoToDate(date) && isTimeValue(time ?? "")
    ? { date, time }
    : undefined;
}

export function dateValueProblem(
  value: string,
  {
    required,
    min,
    max,
  }: { required?: boolean; min?: string; max?: string } = {},
): string {
  if (!value) return required ? "Choose a date." : "";
  if (!isoToDate(value)) return "Choose a valid date.";
  if (min && value < min) return `Choose ${min} or a later date.`;
  if (max && value > max) return `Choose ${max} or an earlier date.`;
  return "";
}

export function timeValueProblem(
  value: string,
  {
    required,
    minuteStep = 1,
    stepBase = "",
  }: { required?: boolean; minuteStep?: number; stepBase?: string } = {},
): string {
  if (!value) return required ? "Choose a time." : "";
  if (!isTimeValue(value)) return "Choose a valid time.";
  const baseMinute = isTimeValue(stepBase) ? Number(stepBase.slice(3)) : 0;
  if ((Number(value.slice(3)) - baseMinute) % minuteStep !== 0)
    return `Choose a time in ${minuteStep}-minute steps.`;
  return "";
}

/** Include an existing off-step minute so opening a picker never rounds saved data. */
export function timeMinuteOptions(
  minuteStep: number,
  value = "",
  stepBase = "",
): string[] {
  if (
    !Number.isInteger(minuteStep) ||
    minuteStep < 1 ||
    minuteStep > 60 ||
    60 % minuteStep !== 0
  ) {
    throw new Error("minuteStep must divide 60.");
  }
  const offset = isTimeValue(stepBase)
    ? Number(stepBase.slice(3)) % minuteStep
    : 0;
  const options = Array.from({ length: 60 / minuteStep }, (_, index) =>
    String(offset + index * minuteStep).padStart(2, "0"),
  );
  if (isTimeValue(value) && !options.includes(value.slice(3)))
    options.push(value.slice(3));
  return options.sort();
}
