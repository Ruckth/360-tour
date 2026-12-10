import type { DayPickerProps } from "react-day-picker";
import { calendarIntlLocale } from "convex/shared/dates";
import { formatDate } from "@/shared/format";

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
