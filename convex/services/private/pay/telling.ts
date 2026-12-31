import type { Id } from '../../../_generated/dataModel';
import type { QueryCtx } from '../../../_generated/server';
import { flags } from '../../../lib/env';
import { monthOf, shiftMonth } from '../../../shared/calendar';
import { resortTodayIso } from '../../../shared/time';
import { closedPeople, computeMonth, payMonthRow } from './months';
import { payProgrammeAt } from './programme';

/** What notifications asks before it tells anyone about pay. Yes, no and which month: never an amount. */

/** Whether staff can open My pay: staff pay is on, and the owner shows it to them. */
export async function myPayOn(ctx: QueryCtx, now: number) {
  return flags.staffPay() && (await payProgrammeAt(ctx, now)).programme.staffView.selfView;
}

/** Whether they are still ticked as paid for the month by the tick made at `paidAt`: taken back or made anew, it is another. */
export async function paidByTick(ctx: QueryCtx, { month, staffId, paidAt }: { month: string; staffId: Id<'staff'>; paidAt: number }) {
  const row = await ctx.db.query('payMonthPeople').withIndex('by_month_and_staffId', q => q.eq('month', month).eq('staffId', staffId)).first();
  return row?.paidAt === paidAt;
}

/** Everybody a closed month still has to pay; nobody while it is open, and none left once it is paid. */
export async function unpaidPeople(ctx: QueryCtx, month: string) {
  if ((await payMonthRow(ctx, month))?.status !== 'closed') return [];
  return (await closedPeople(ctx, month)).filter(person => person.paidAt === undefined).map(person => person.staffId);
}

/** Last month, while it is the owner's to close and holds anybody's pay; else null. */
export async function monthToClose(ctx: QueryCtx, now: number) {
  if (!flags.staffPay()) return null;
  const month = shiftMonth(monthOf(resortTodayIso(now)), -1), row = await payMonthRow(ctx, month);
  if (row && row.status !== 'open') return null;
  return (await computeMonth(ctx, month, now)).people.length ? month : null;
}
