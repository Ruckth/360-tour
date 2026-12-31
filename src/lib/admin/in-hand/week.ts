import { addDaysIso } from "convex/shared/dates";
import { DAY_MS, resortMidnight } from "convex/shared/time";

/*
 * The spa week: seven days from today, therapists down the side. Everything in it is a share of the hours that are
 * shown, so a short row on a phone and a tall one on a computer draw the same.
 */

type Span = { start: number; end: number };
/** The hours a day of the week shows, in minutes from midnight. */
export type Hours = { from: number; to: number };

/** The first of the seven days `day` is in, counted from today, so what is ahead comes first. */
export function weekFrom(day: string, today: string): string {
  const ahead = Math.round((resortMidnight(day) - resortMidnight(today)) / DAY_MS);
  return addDaysIso(today, Math.floor(ahead / 7) * 7);
}
export const weekDays = (from: string) => Array.from({ length: 7 }, (_, i) => addDaysIso(from, i));

const HOUR = 60, OPEN: Hours = { from: 9 * HOUR, to: 20 * HOUR };
/** Whole hours around everything in these days: working time, and work outside it. */
export function hoursOf(dates: readonly string[], spans: readonly Span[]): Hours {
  let from = Infinity, to = -Infinity;
  for (const date of dates) {
    const midnight = resortMidnight(date);
    for (const { start, end } of spans) if (start < midnight + DAY_MS && end > midnight) {
      from = Math.min(from, Math.max(0, (start - midnight) / 60_000));
      to = Math.max(to, Math.min(DAY_MS, end - midnight) / 60_000);
    }
  }
  return from < to ? { from: Math.floor(from / HOUR) * HOUR, to: Math.ceil(to / HOUR) * HOUR } : OPEN;
}

/** Where a span sits in its day, in percent of the hours shown; null when none of it shows. */
export function shareOf({ start, end }: Span, date: string, { from, to }: Hours): { top: string; height: string } | null {
  const midnight = resortMidnight(date), share = (time: number) => Math.min(100, Math.max(0, (((time - midnight) / 60_000 - from) / (to - from)) * 100));
  const [top, bottom] = [share(start), share(end)];
  return bottom > top ? { top: `${top}%`, height: `${bottom - top}%` } : null;
}

/** The time under a press, on the minute: `share` is how far down the hours it was. */
export const timeAt = (share: number, date: string, { from, to }: Hours) => resortMidnight(date) + (from + Math.min(1, Math.max(0, share)) * (to - from)) * 60_000;

/** The parts of the hours shown in which this person doesn't work. */
export function offHours(shifts: readonly Span[], date: string, { from, to }: Hours): Span[] {
  const midnight = resortMidnight(date), end = midnight + to * 60_000, gaps: Span[] = [];
  let cursor = midnight + from * 60_000;
  for (const shift of [...shifts].sort((a, b) => a.start - b.start)) {
    if (shift.end <= cursor || shift.start >= end) continue;
    if (shift.start > cursor) gaps.push({ start: cursor, end: shift.start });
    cursor = Math.max(cursor, shift.end);
  }
  if (cursor < end) gaps.push({ start: cursor, end });
  return gaps;
}

/** So many therapists fit side by side on a phone; with more it shows five and a button for the others. */
export const SIDE_BY_SIDE = 6, AT_A_TIME = 5;

/**
 * The therapists a phone shows. `page` counts on for ever and starts again after the last. `held` are always among
 * them: right after a place was chosen nobody has to look for it.
 */
export function fiveOf<Id extends string>(ids: readonly Id[], page: number, held: readonly string[] = []): Id[] {
  if (ids.length <= SIDE_BY_SIDE) return [...ids];
  const pages = Math.ceil(ids.length / AT_A_TIME), first = Math.min((page % pages) * AT_A_TIME, ids.length - AT_A_TIME), shown = ids.slice(first, first + AT_A_TIME);
  for (const id of held) {
    if (shown.includes(id as Id) || !ids.includes(id as Id)) continue;
    const spare = shown.findLastIndex((one) => !held.includes(one));
    if (spare >= 0) shown[spare] = id as Id;
  }
  return ids.filter((id) => shown.includes(id));
}
/** The page this therapist is on. */
export const pageOf = (ids: readonly string[], id: string | undefined) => Math.max(0, Math.floor(ids.indexOf(id ?? "") / AT_A_TIME));
