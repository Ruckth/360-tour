import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx } from '../../../_generated/server';
import { appendRecordHistory } from '../../../audit/model';
import { refuse } from '../../../shared/refuse';
import { UNDO_PAID_MS } from '../../../shared/staffPay/month';
import { checkMonth, checkRevision, closedPeople, monthName, payMonthRow } from './months';

/**
 * Marking a closed month paid: one person at a time, or everybody left at once. Each tick is kept on the person's stored
 * row; the month is paid when everybody is. No money moves here, and a tick changes no figure: the month is closed.
 */

type Month = Doc<'payMonths'>;

/** The month row that can take a tick: closed, and not paid yet. */
async function closedMonth(ctx: MutationCtx, month: string) {
  checkMonth(month);
  const row = await payMonthRow(ctx, month);
  if (row?.status === 'paid') refuse('MONTH_PAID', `${monthName(month)} is already marked paid.`);
  if (row?.status !== 'closed') refuse('MONTH_NOT_CLOSED', `Close ${monthName(month)} before marking it paid.`);
  return row;
}

async function setMonthPaid(ctx: MutationCtx, before: Month, paidAt: number, actor: string) {
  const after = { ...before, status: 'paid' as const, paidAt, paidBy: actor, revision: before.revision + 1 };
  await ctx.db.patch(before._id, { status: after.status, paidAt, paidBy: actor, revision: after.revision });
  await appendRecordHistory(ctx, { entityType: 'staffPayMonth', entityId: before.month, actor, kind: 'paid', before, after });
  return after.revision;
}

async function setMonthUnpaid(ctx: MutationCtx, before: Month, actor: string) {
  const after = { ...before, status: 'closed' as const, paidAt: undefined, paidBy: undefined, revision: before.revision + 1 };
  await ctx.db.patch(before._id, { status: after.status, paidAt: undefined, paidBy: undefined, revision: after.revision });
  await appendRecordHistory(ctx, { entityType: 'staffPayMonth', entityId: before.month, actor, kind: 'paid_undone', before, after });
  return after.revision;
}

function checkUndo(paid: { paidAt?: number; paidBy?: string }, actor: string) {
  if (paid.paidBy !== actor || paid.paidAt === undefined || Date.now() - paid.paidAt > UNDO_PAID_MS) {
    refuse('UNDO_EXPIRED', 'Mark paid can be undone only within a minute, by the person who marked it.');
  }
}

/** Records that everybody in a closed month was paid: ticks whoever isn't yet. No money moves. */
export async function markPayMonthPaid(ctx: MutationCtx, args: { month: string; expectedRevision: number; actor: string }) {
  const { month, actor } = args;
  const before = await closedMonth(ctx, month);
  checkRevision(before, args.expectedRevision);
  const paidAt = Date.now(), left = (await closedPeople(ctx, month)).filter(person => person.paidAt === undefined);
  for (const person of left) await ctx.db.patch(person._id, { paidAt, paidBy: actor });
  return { revision: await setMonthPaid(ctx, before, paidAt, actor), paidAt, staffIds: left.map(person => person.staffId) };
}

/**
 * Undoes Mark paid within 60 seconds, by the person who marked it, while the month hasn't changed since. Whoever was
 * ticked on their own before stays ticked.
 */
export async function undoPayMonthPaid(ctx: MutationCtx, args: { month: string; expectedRevision: number; actor: string }) {
  const { month, actor } = args;
  checkMonth(month);
  const before = await payMonthRow(ctx, month);
  if (before?.status !== 'paid' || before.paidAt === undefined) refuse('MONTH_NOT_PAID', `${monthName(month)} isn’t marked paid.`);
  checkRevision(before, args.expectedRevision);
  checkUndo(before, actor);
  for (const person of await closedPeople(ctx, month)) {
    if (person.paidAt === before.paidAt && person.paidBy === actor) await ctx.db.patch(person._id, { paidAt: undefined, paidBy: undefined });
  }
  return { revision: await setMonthUnpaid(ctx, before, actor) };
}

/** Ticks one person in a closed month; `closedAt` is the close the screen shows, so a tick never lands on a month closed anew. */
export async function markPersonPaid(ctx: MutationCtx, args: { month: string; staffId: Id<'staff'>; closedAt: number; actor: string }) {
  const { month, staffId, actor } = args;
  const before = await closedMonth(ctx, month);
  if (before.closedAt !== args.closedAt) refuse('STALE_MONTH', 'This month changed. Review it and try again.');
  const people = await closedPeople(ctx, month);
  const person = people.find(row => row.staffId === staffId);
  if (!person) refuse('NOT_FOUND', `They have no pay in ${monthName(month)}.`);
  if (person.paidAt !== undefined) refuse('PERSON_PAID', `${person.name} is already marked paid.`);
  const paidAt = Date.now();
  await ctx.db.patch(person._id, { paidAt, paidBy: actor });
  await appendRecordHistory(ctx, { entityType: 'staffPayMonth', entityId: month, actor, kind: 'person_paid', after: { staffId, paidAt, total: person.total } });
  const last = people.every(row => row === person || row.paidAt !== undefined);
  if (last) await setMonthPaid(ctx, before, paidAt, actor);
  return { paidAt, monthPaid: last };
}

/**
 * Takes one person's tick back. While somebody else still waits for their pay any owner can, at any time: a tick is one
 * tap, and the wrong name must not stay paid. Once the month is paid the rule above holds, and undoing closes it again.
 */
export async function undoPersonPaid(ctx: MutationCtx, args: { month: string; staffId: Id<'staff'>; paidAt: number; actor: string }) {
  const { month, staffId, actor } = args;
  checkMonth(month);
  const before = await payMonthRow(ctx, month);
  const person = (await closedPeople(ctx, month)).find(row => row.staffId === staffId);
  if (!before || before.status === 'open' || person?.paidAt !== args.paidAt) refuse('PERSON_NOT_PAID', 'This was changed since. Review it and try again.');
  if (before.status === 'paid') checkUndo(person, actor);
  await ctx.db.patch(person._id, { paidAt: undefined, paidBy: undefined });
  await appendRecordHistory(ctx, { entityType: 'staffPayMonth', entityId: month, actor, kind: 'person_paid_undone', before: { staffId, paidAt: args.paidAt } });
  if (before.status === 'paid') await setMonthUnpaid(ctx, before, actor);
  return null;
}
