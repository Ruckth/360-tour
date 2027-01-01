import { dateToIso, formatPickerDate } from "@/shared/format/dates";
import { nightsBetweenIso } from 'convex/shared/dates';
export { dateToIso, isoToDate } from "@/shared/format/dates";

export { nightsBetweenIso, addDaysIso, rangeIntersectsDates } from 'convex/shared/dates';

/** Whether the stay rules alone close a day in the stay calendar: the guests' picker and the owner's preview of it. */
export function isStayDayClosedByRules(iso: string, { choosing, checkIn, minNights, maxCheckIn }: {
  choosing: "checkIn" | "checkOut";
  checkIn: string;
  minNights: number;
  maxCheckIn?: string;
}): boolean {
  // A departure may be beyond the last allowed arrival date.
  if (choosing === "checkOut" && checkIn && iso > checkIn) return nightsBetweenIso(checkIn, iso) < minNights;
  return Boolean(maxCheckIn && iso > maxCheckIn);
}

export function isDateInIsoList(date: Date, dates: Set<string>): boolean {
  return dates.has(dateToIso(date));
}

export function formatDisplayDate(iso: string): string {
  return formatPickerDate(iso);
}
