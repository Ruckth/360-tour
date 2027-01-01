import { monthOf } from '../calendar';
import { DAY_MS, resortTodayIso } from '../time';

/** Pure rules for My pay: how long it stays after someone left, which month it opens on, and the dates a line shows. */

/** Someone archived keeps My pay until their last month is paid, and never longer than this. */
export const LEFT_ACCESS_DAYS = 60;

/** Whether the time My pay stays open after leaving is over. A record archived without a date never had it. */
export const leftTooLong = (archivedAt: number | undefined, now: number) =>
  archivedAt === undefined || now >= archivedAt + LEFT_ACCESS_DAYS * DAY_MS;

type OwnMonth = { month: string; status: 'open' | 'closed' | 'paid' };

/** The month My pay opens on, from the (at most two) months a person may open, oldest first: the earlier one until it is paid. */
export const openingMonth = (months: readonly OwnMonth[]) => (months.find(row => row.status !== 'paid') ?? months[months.length - 1]!).month;

/**
 * What a commission line in `month` says about its dates besides the day it was written:
 * - `from`: the earlier month it corrects, when its bill was paid in one.
 * - `treated` and `counted`: the treatment's day and the day it was paid (or the prepaid session used), when they fall in
 *   different months. The month a line is paid in follows the second.
 */
export function lineDates({ month, paidAt, start }: { month: string; paidAt: number; start?: number }): { from?: string; treated?: string; counted?: string } {
  const counted = resortTodayIso(paidAt);
  const treated = start === undefined ? counted : resortTodayIso(start);
  return {
    ...(monthOf(counted) < month ? { from: monthOf(counted) } : {}),
    ...(monthOf(treated) !== monthOf(counted) ? { treated, counted } : {}),
  };
}
