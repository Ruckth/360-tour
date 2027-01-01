import { roundRatio } from '../money';
import { localDayRange, type Range } from '../schedule';
import { timeUse } from '../timeUse';
import type { SalarySegment } from './month';

/**
 * Pure rules for the day or hour pay suggested from the roster. Quantities are hundredths of a day or an hour, so half a
 * day and a quarter of an hour are exact; money is integer satang.
 */

/** One rostered day of one person. `known`: the shift is on record for that date, not only today's weekly pattern. */
export type RosterDay = { date: string; working: Range[]; breaks: Range[]; off: Range[]; known: boolean };

export type DayPayUnit = 'day' | 'hour';
/** One rate over the days it was in force: what was rostered, how much of it was time off, and what is left to pay. */
export type DayPayStretch = { from: string; to: string; unit: DayPayUnit; rate: number; rostered: number; off: number; quantity: number };

const UNIT = { daily: 'day', hourly: 'hour' } as const;
const HOUR_MS = 3_600_000;
const hundredths = (ms: number) => Math.round(ms * 100 / HOUR_MS);

/** The stretches of a month paid by the day or by the hour. */
export const ratedSegments = (segments: readonly SalarySegment[]) =>
  segments.flatMap(({ from, to, salary }) => salary.kind === 'daily' || salary.kind === 'hourly' ? [{ from, to, unit: UNIT[salary.kind], rate: salary.amount }] : []);

/**
 * What the roster says each stretch comes to. A day with time off over the whole shift isn't paid; one with time off over
 * part of it counts as a day, and by the hour only for the hours left. Breaks aren't paid by the hour.
 */
export function dayPayStretches(segments: readonly SalarySegment[], days: readonly RosterDay[]): DayPayStretch[] {
  return ratedSegments(segments).map(({ from, to, unit, rate }) => {
    let rostered = 0, off = 0;
    for (const { date, working, breaks, off: away } of days) {
      if (date < from || date > to) continue;
      const day = localDayRange(date);
      const planned = timeUse(day, working, breaks, []).shiftMs;
      if (!planned) continue;
      const left = timeUse(day, working, [...breaks, ...away], []).shiftMs;
      rostered += unit === 'day' ? 100 : planned;
      off += unit === 'day' ? (left ? 0 : 100) : planned - left;
    }
    if (unit === 'hour') [rostered, off] = [hundredths(rostered), hundredths(off)];
    return { from, to, unit, rate, rostered, off, quantity: rostered - off };
  });
}

/** What a quantity at a rate pays, rounded once. */
export const dayPayAmount = ({ rate, quantity }: Pick<DayPayStretch, 'rate' | 'quantity'>) => roundRatio(BigInt(rate) * BigInt(quantity), 100);

/** The most a stretch can hold: every day of it, or every hour of those days. */
export const dayPayLimit = ({ from, to, unit }: Pick<DayPayStretch, 'from' | 'to' | 'unit'>) =>
  ((Date.parse(to) - Date.parse(from)) / 86_400_000 + 1) * (unit === 'day' ? 100 : 2_400);

/** "16", "15.5" or "134.25" from hundredths. */
export const quantityText = (quantity: number) => String(quantity / 100);

/** "16 days", "1 day", "134.5 hours". */
export const quantityWords = (quantity: number, unit: DayPayUnit) => `${quantityText(quantity)} ${unit}${quantity === 100 ? '' : 's'}`;

/** Hundredths from what was typed: "16", "15.5" or "134.25"; null when it isn't a number of days or hours. */
export const parseQuantity = (text: string) => /^\d{1,4}(\.\d{1,2})?$/.test(text.trim()) ? Math.round(Number(text) * 100) : null;
