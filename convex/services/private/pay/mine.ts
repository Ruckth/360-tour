import type { UserIdentity } from 'convex/server';
import type { Doc } from '../../../_generated/dataModel';
import type { QueryCtx } from '../../../_generated/server';
import { accessForIdentity } from '../../../auth/model';
import { monthOf, shiftMonth } from '../../../shared/calendar';
import { leftTooLong } from '../../../shared/staffPay/mine';
import { floorForMonth, onPayTeam, paidThrough, salarySegments } from '../../../shared/staffPay/month';
import { resortTodayIso } from '../../../shared/time';
import { monthPayLines, personMonthState } from './months';
import { planRows } from './plans';
import { myPayOn } from './telling';

/**
 * Whose My pay a login opens, and which months of it. The person is always the one linked to the login. Someone archived
 * keeps this one page until their last month is marked paid (`leftTooLong` at the latest), while the login itself still
 * works; every other place that asks for the linked person asks for an active one.
 */

type Staff = Doc<'staff'>;

async function linkedStaff(ctx: QueryCtx, identity: UserIdentity) {
  if (!(await accessForIdentity(ctx, identity)).role) return null;
  const link = await ctx.db.query('serviceStaffIdentities').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).unique();
  return link && ctx.db.get(link.staffId);
}

/** Whether a month holds anything of theirs: a salary or a guaranteed minimum, commission, or a bonus or deduction. */
async function holdsPay(ctx: QueryCtx, staff: Staff, month: string) {
  const { state, row } = await personMonthState(ctx, month, staff._id);
  if (state !== 'open') return !!row && (row.total !== 0 || row.salary.kind !== 'none');
  if (onPayTeam(staff, month)) {
    const rows = await planRows(ctx, staff._id), through = paidThrough(staff);
    if (floorForMonth(rows, month, through) !== null || salarySegments(rows, month, through).some(({ salary }) => salary.kind !== 'none')) return true;
  }
  const entry = await ctx.db.query('commissionEntries').withIndex('by_staffId_and_month_and_saleType', q => q.eq('staffId', staff._id).eq('month', month)).first();
  return !!entry || (await monthPayLines(ctx, staff._id, month)).rows.length > 0;
}

/** The last month someone archived is paid for: the one they left in, or the one before when they left before earning in it. */
async function finalMonth(ctx: QueryCtx, staff: Staff, through: string) {
  for (const month of [monthOf(through), shiftMonth(monthOf(through), -1)]) {
    if (await holdsPay(ctx, staff, month)) return month;
  }
  return null;
}

/** The person whose My pay this login opens now, with the last month of someone who left (`final`); null for anyone else. */
export async function ownPay(ctx: QueryCtx, identity: UserIdentity, now: number): Promise<{ staff: Staff; final?: string } | null> {
  if (!await myPayOn(ctx, now)) return null;
  const staff = await linkedStaff(ctx, identity);
  if (staff?.status === 'active') return { staff };
  const through = staff && paidThrough(staff);
  if (!staff || !through || leftTooLong(staff.archivedAt, now)) return null;
  const final = await finalMonth(ctx, staff, through);
  if (!final || (await personMonthState(ctx, final, staff._id)).state === 'paid') return null;
  return { staff, final };
}

/** The first month with pay of theirs that isn't marked paid yet, this one or the one before; null while My pay is closed to staff. */
export async function unpaidMonth(ctx: QueryCtx, staff: Staff, now: number) {
  if (!await myPayOn(ctx, now)) return null;
  const month = monthOf(resortTodayIso(now));
  for (const one of [shiftMonth(month, -1), month]) {
    if (await holdsPay(ctx, staff, one) && (await personMonthState(ctx, one, staff._id)).state !== 'paid') return one;
  }
  return null;
}

/** The months a person may open, oldest first: this month (or the last one of someone who left) and the one before, when it holds anything. */
export async function ownMonths(ctx: QueryCtx, { staff, final }: { staff: Staff; final?: string }, now: number) {
  const last = final ?? monthOf(resortTodayIso(now));
  const before = shiftMonth(last, -1);
  const months = await holdsPay(ctx, staff, before) ? [before, last] : [last];
  return Promise.all(months.map(async month => ({ month, status: (await personMonthState(ctx, month, staff._id)).state })));
}
