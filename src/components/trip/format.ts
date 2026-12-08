import { calendarIntlLocale } from "convex/shared/dates";
import { satangToBaht } from "convex/shared/money";
import { RESORT_TIME_ZONE } from "convex/shared/time";
import { isoToDate } from "@/lib/dates/values";
import { currencyPrefix } from "@/lib/villas";

/** Money in minor units (satang), shown in the stay's own currency. */
export function tripMoney(amount: number, currency: string, locale: string) {
  return `${currencyPrefix(currency)}${satangToBaht(amount).toLocaleString(calendarIntlLocale(locale))}`;
}

/** A stay date (`2027-01-12`) as the guest reads it: "Tue, 12 Jan 2027". */
export function tripDate(iso: string, locale: string) {
  const date = isoToDate(iso);
  return date
    ? new Intl.DateTimeFormat(calendarIntlLocale(locale), { weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(date)
    : iso;
}

/** When money moved, or until when a page stays open, on the resort's calendar. */
export function tripDay(instant: number, locale: string) {
  return new Intl.DateTimeFormat(calendarIntlLocale(locale), { day: "numeric", month: "short", year: "numeric", timeZone: RESORT_TIME_ZONE })
    .format(new Date(instant));
}
