import { resortMidnight } from "convex/shared/time";
import { staffDate } from "@/shared/format/dates";

/** "Mon 14 Nov" for a resort date. */
export const fullDay = { format: (iso: string) => staffDate(resortMidnight(iso), { weekday: true }) };

/** "8 – 14 Mar 2027", "29 Mar – 4 Apr 2027", "27 Dec 2027 – 2 Jan 2028": the start drops what it shares with the end. */
export function weekRange(start: string, end: string) {
  const from = staffDate(resortMidnight(start)).split(" ");
  const to = staffDate(resortMidnight(end));
  const parts = to.split(" ");
  if (from.length === parts.length) while (from.length > 1 && from.at(-1) === parts[from.length - 1]) from.pop();
  return `${from.join(" ")} – ${to}`;
}

export const cellKey = (staffId: string, date: string) => `${staffId}|${date}`;
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
