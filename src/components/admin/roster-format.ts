import { resortMidnight } from "@/lib/staff-bookings";
import { staffDate } from "@/lib/staff-time";

/** "Mon 14 Nov" for a resort date. */
export const fullDay = { format: (iso: string) => staffDate(resortMidnight(iso), { weekday: true }) };

/** "8 – 14 Mar", "29 Mar – 4 Apr 2027", "28 Dec 2026 – 3 Jan 2027": the end date carries the month and year once. */
export function weekRange(start: string, end: string) {
  const to = resortMidnight(end);
  const from = start.slice(0, 7) === end.slice(0, 7) ? String(Number(start.slice(8))) : staffDate(resortMidnight(start), { now: to });
  return `${from} – ${staffDate(to)}`;
}

export const cellKey = (staffId: string, date: string) => `${staffId}|${date}`;
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
