import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { appendRecordHistory } from '../../../audit/model';
import { monthOf } from '../../../shared/calendar';
import { refuse } from '../../../shared/refuse';
import { adjustmentProblem, reasonProblem } from '../../../shared/staffPay/month';
import { resortTodayIso } from '../../../shared/time';
import { checkMonth, monthName, monthPayLines, payMonthRow } from './months';

/** Bonuses and deductions added by hand to an open month: for one person, or the same one for several people at once. */

/** Manual bonuses and deductions one person may have in one month. */
export const ADJUSTMENTS_PER_PERSON = 50;
/** People one press can add a bonus or deduction to. */
const PEOPLE_AT_ONCE = 100;

type Added = { amount: number; label: string; reason: string } & Pick<Doc<'payLines'>, 'origin' | 'requestKey'>;

/** Refuses unless `month` is this month or an earlier one that is still open. */
export async function requireOpenMonth(ctx: QueryCtx, month: string) {
  checkMonth(month);
  if (month > monthOf(resortTodayIso())) refuse('INVALID_MONTH', 'Choose this month or an earlier one.');
  const row = await payMonthRow(ctx, month);
  if (row && row.status !== 'open') refuse('MONTH_CLOSED', `${monthName(month)} is ${row.status}. Reopen it to change it.`);
}

/** Writes one person's line in a month known to be open, with its own history. */
export async function insertAdjustment(ctx: MutationCtx, { staffId, month, actor, ...added }: Added & { staffId: Id<'staff'>; month: string; actor: string }) {
  const problem = adjustmentProblem(added);
  if (problem) refuse('INVALID_ADJUSTMENT', problem);
  const staff = await ctx.db.get(staffId);
  if (!staff) refuse('NOT_FOUND', 'Staff member not found.');
  const { rows } = await monthPayLines(ctx, staffId, month);
  if (rows.filter(row => row.kind === 'adjustment').length >= ADJUSTMENTS_PER_PERSON) {
    refuse('TOO_MANY_ADJUSTMENTS', `One person can have at most ${ADJUSTMENTS_PER_PERSON} bonuses or deductions a month.`, { name: staff.name });
  }
  const line = {
    staffId, month, kind: 'adjustment' as const, amount: added.amount, label: added.label.trim(), reason: added.reason.trim(),
    fromClose: false, status: 'active' as const, actor, createdAt: Date.now(),
    ...(added.origin ? { origin: added.origin } : {}), ...(added.requestKey ? { requestKey: added.requestKey } : {}),
  };
  const lineId = await ctx.db.insert('payLines', line);
  await appendRecordHistory(ctx, { entityType: 'staffPayMonth', entityId: month, actor, kind: 'adjustment_added', reason: line.reason, after: { lineId, ...line } });
  return lineId;
}

/** A manual bonus (positive) or deduction (negative) for one person in an open month. */
export async function addPayAdjustment(ctx: MutationCtx, args: {
  staffId: Id<'staff'>; month: string; amount: number; label: string; reason: string; actor: string;
}) {
  await requireOpenMonth(ctx, args.month);
  return insertAdjustment(ctx, args);
}

/**
 * The same bonus or deduction for several people, all of them or none, each with a line and a history of their own.
 * `requestKey` belongs to one press: sent again, it finds their lines and adds nothing.
 */
export async function addPayAdjustments(ctx: MutationCtx, args: {
  staffIds: Id<'staff'>[]; month: string; amount: number; label: string; reason: string; requestKey: string; actor: string;
}) {
  const { staffIds, month, amount, label, reason, requestKey, actor } = args;
  if (!staffIds.length || staffIds.length > PEOPLE_AT_ONCE || new Set(staffIds).size !== staffIds.length) refuse('INVALID_PEOPLE', `Choose 1–${PEOPLE_AT_ONCE} people, each once.`);
  if (!requestKey || requestKey.length > 100) refuse('INVALID_KEY', 'Reload the page and try again.');
  checkMonth(month);
  // Whoever of them has this press's line already: everybody when it is sent again, never only some.
  const before = [];
  for (const staffId of staffIds) before.push(...(await monthPayLines(ctx, staffId, month)).rows.filter(line => line.requestKey === requestKey));
  if (before.length) {
    if (before.length !== staffIds.length || before.some(line => line.amount !== amount || line.label !== label.trim())) refuse('INVALID_KEY', 'Some of them already have this one. Check their lines, then start again.');
    return { added: 0 };
  }
  await requireOpenMonth(ctx, month);
  for (const staffId of staffIds) await insertAdjustment(ctx, { staffId, month, amount, label, reason, requestKey, actor });
  return { added: staffIds.length };
}

/** Removes a manual bonus or deduction from an open month. */
export async function removePayAdjustment(ctx: MutationCtx, args: { lineId: Id<'payLines'>; reason: string; actor: string }) {
  const problem = reasonProblem(args.reason);
  if (problem) refuse('INVALID_REASON', problem);
  const line = await ctx.db.get(args.lineId);
  if (!line || line.status !== 'active') refuse('NOT_FOUND', 'That bonus or deduction is already gone.');
  if (line.kind !== 'adjustment') refuse('NOT_ADJUSTMENT', 'Only a bonus or deduction added by hand can be removed. Reopen the month to redo its top-ups and challenge bonuses.');
  await requireOpenMonth(ctx, line.month);
  await ctx.db.patch(line._id, { status: 'removed' });
  await appendRecordHistory(ctx, { entityType: 'staffPayMonth', entityId: line.month, actor: args.actor, kind: 'adjustment_removed',
    reason: args.reason.trim(), before: line, after: { ...line, status: 'removed' } });
  return null;
}
