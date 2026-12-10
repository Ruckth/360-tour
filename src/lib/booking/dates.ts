import { dateToIso, formatPickerDate } from "@/shared/format/dates";
export { dateToIso, isoToDate } from "@/shared/format/dates";

export { nightsBetweenIso, addDaysIso, rangeIntersectsDates } from 'convex/shared/dates';

export function isDateInIsoList(date: Date, dates: Set<string>): boolean {
  return dates.has(dateToIso(date));
}

export function formatDisplayDate(iso: string): string {
  return formatPickerDate(iso);
}
