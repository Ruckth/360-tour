import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { appendRecordHistory } from '../../../audit/model';
import { findStaffGrantByEmail } from '../../../auth/model';
import { monthBounds, monthOf, shiftMonth } from '../../../shared/calendar';
import { refuse } from '../../../shared/refuse';
import { METRICS_FINAL_DAY, monthWindow, onTeam } from '../../../shared/staffPay/metrics';
import {
  adjustmentProblem, challengeAwards, closable, isMonthKey, personTotal, reasonProblem, salaryForMonth, salarySegments, topUp,
} from '../../../shared/staffPay/month';
import { SALE_TYPES, type SaleType } from '../../../shared/staffPay/programme';
import { fullMonthName } from '../../../shared/staffPay/rules';
import { resortTodayIso } from '../../../shared/time';
import { monthCommission } from './ledger';
import { challengesForMonth } from './levels';
import { readCapped } from './metrics';
import { planAt, planRows } from './plans';
import { payProgrammeAt } from './programme';

/**
 * Pay months (Pay › Month): the month report, closing (top-ups and challenge bonuses), reopening, marking paid, and
 * manual bonuses or deductions. An open month is computed live from the ledger, plans and lines; a closed or paid
 * month reads only entries and lines placed in it, which no longer change (the ledger posts later changes to the
 * current month), with its stored totals for the summary.
 */

/** The report lists at most this many people; more sets `partial`, and a partial month can't be closed. */
export const MONTH_PEOPLE_LIMIT = 200;
/** Archived staff read when looking for people who left during the month. */
const ARCHIVED_SCAN = 500;
/** Lines read for one month, and for one person's month. */
const MONTH_LINE_SCAN = 2000;
const PERSON_LINE_SCAN = 200;
/** Manual bonuses and deductions one person may have in one month. */
export const ADJUSTMENTS_PER_PERSON = 50;
/** Mark paid can be undone this long, by the person who marked it. */
export const UNDO_PAID_MS = 60_000;

type PayLine = Doc<'payLines'>;
export type LineTotals = { bonus: number; topUp: number; adjustments: number };
type PendingBonus = { challengeId: string; label: string; amount: number };

function lineTotals(rows: readonly PayLine[]): LineTotals {
  const totals = { bonus: 0, topUp: 0, adjustments: 0 };
  for (const row of rows) {
    if (row.status !== 'active') continue;
    if (row.kind === 'bonus') totals.bonus += row.amount;
    else if (row.kind === 'top_up') totals.topUp += row.amount;
    else totals.adjustments += row.amount;
  }
  return totals;
}

/**
 * One person's active pay lines for a month (bonuses, top-ups, adjustments), oldest first, with their totals.
 * `partial`: the person-month had more lines than one read takes.
 */
export async function monthPayLines(ctx: QueryCtx, staffId: Id<'staff'>, month: string) {
  const { rows, cut } = await readCapped(ctx, ctx.db.query('payLines')
    .withIndex('by_staffId_and_month', q => q.eq('staffId', staffId).eq('month', month)), PERSON_LINE_SCAN);
  const active = rows.filter(row => row.status === 'active');
  return { rows: active, lineTotals: lineTotals(active), partial: cut };
}

export function payMonthRow(ctx: QueryCtx, month: string) {
  return ctx.db.query('payMonths').withIndex('by_month', q => q.eq('month', month)).unique();
}

function checkMonth(month: string) {
  if (!isMonthKey(month)) refuse('INVALID_MONTH', 'Choose a month.');
}

const emptyCommission = (): Record<SaleType, number> => ({ service: 0, product: 0, package: 0, session: 0, stayAddon: 0 });

async function actorName(ctx: QueryCtx, email: string | undefined) {
  if (!email) return undefined;
  return (await findStaffGrantByEmail(ctx, email))?.displayName || email;
}

/** People on the team in `month`, and whether that list is complete. */
async function teamInMonth(ctx: QueryCtx, month: string) {
  const active = await readCapped(ctx, ctx.db.query('staff').withIndex('by_status', q => q.eq('status', 'active')), MONTH_PEOPLE_LIMIT);
  const archived = await readCapped(ctx, ctx.db.query('staff').withIndex('by_status', q => q.eq('status', 'archived')), ARCHIVED_SCAN);
  return {
    people: [...active.rows, ...archived.rows].filter(person => onTeam(person, month)),
    partial: active.cut || archived.cut,
  };
}

/**
 * Challenge bonuses that closing `month` would write, per person, from the month's final metric snapshots.
 * `final`: every snapshot the month's challenges need is final (from the 3rd of the next month).
 */
async function pendingBonuses(ctx: QueryCtx, month: string, staffById: (id: Id<'staff'>) => Promise<Doc<'staff'> | null>) {
  const awards = new Map<Id<'staff'>, PendingBonus[]>();
  const challenges = await challengesForMonth(ctx, month);
  let final = true;
  let partial = false;
  for (const item of challenges) {
    final &&= item.final;
    partial ||= item.partial;
    const people = [];
    for (const person of item.people) {
      const staff = await staffById(person.staffId);
      people.push({ staffId: person.staffId, value: person.value, onTeam: !!staff && onTeam(staff, month) });
    }
    for (const staffId of challengeAwards(item.challenge, people)) {
      const list = awards.get(staffId) ?? [];
      list.push({ challengeId: item.challenge.id, label: item.challenge.title, amount: item.challenge.amount });
      awards.set(staffId, list);
    }
  }
  return { awards, final, partial, count: challenges.length };
}

/**
 * Everything Pay › Month shows for one month, and what closing it writes. People: those on the team that month with
 * a pay plan, plus anyone with commission, pay lines or a challenge bonus in it. An open past month also carries
 * `pending`: the top-ups and challenge bonuses closing would write (already counted in `bonus` and `topUp`).
 */
export async function computeMonth(ctx: QueryCtx, month: string, now = Date.now()) {
  checkMonth(month);
  const today = resortTodayIso(now);
  const currentMonth = monthOf(today);
  if (month > currentMonth) refuse('INVALID_MONTH', 'Choose this month or an earlier one.');
  const row = await payMonthRow(ctx, month);
  const state = row?.status ?? 'open';
  const { endDate } = monthBounds(month);
  const asOf = month === currentMonth ? today : endDate;
  const { programme } = await payProgrammeAt(ctx, month === currentMonth ? now : monthWindow(month).to - 1);

  const commission = await monthCommission(ctx, month);
  const lines = await readCapped(ctx, ctx.db.query('payLines').withIndex('by_month_and_staffId', q => q.eq('month', month)), MONTH_LINE_SCAN);
  const team = await teamInMonth(ctx, month);
  let partial = commission.partial || lines.cut || team.partial;

  const staffDocs = new Map<Id<'staff'>, Doc<'staff'> | null>(team.people.map(person => [person._id, person]));
  const staffById = async (id: Id<'staff'>) => {
    if (!staffDocs.has(id)) staffDocs.set(id, await ctx.db.get(id));
    return staffDocs.get(id) ?? null;
  };

  const projecting = state === 'open' && month < currentMonth;
  const bonuses = projecting ? await pendingBonuses(ctx, month, staffById) : null;
  if (bonuses?.partial) partial = true;

  const byType = new Map<Id<'staff'>, Record<SaleType, number>>();
  for (const total of commission.totals) {
    const types = byType.get(total.staffId) ?? emptyCommission();
    types[total.saleType] += total.amount;
    byType.set(total.staffId, types);
  }
  const linesByStaff = new Map<Id<'staff'>, PayLine[]>();
  for (const line of lines.rows) {
    if (line.status !== 'active') continue;
    linesByStaff.set(line.staffId, [...linesByStaff.get(line.staffId) ?? [], line]);
  }

  const candidates = new Set<Id<'staff'>>([
    ...team.people.map(person => person._id), ...byType.keys(), ...linesByStaff.keys(), ...bonuses?.awards.keys() ?? [],
  ]);
  const people = [];
  for (const staffId of candidates) {
    const staff = await staffById(staffId);
    if (!staff) continue;
    const rows = await planRows(ctx, staffId);
    const working = onTeam(staff, month);
    const planned = working && rows.some(r => r.status === 'active' && r.effectiveFrom <= endDate);
    const types = byType.get(staffId);
    const own = linesByStaff.get(staffId) ?? [];
    const awarded = bonuses?.awards.get(staffId) ?? [];
    if (!planned && !types && !own.length && !awarded.length) continue;

    const plan = planAt(rows, asOf, programme);
    const salary = working ? salaryForMonth(salarySegments(rows, month), month) : { kind: 'none' as const, amount: 0, monthFigure: 0 };
    const floor = working ? plan.floor : null;
    const commissionByType = types ?? emptyCommission();
    const commissionTotal = SALE_TYPES.reduce((sum, type) => sum + commissionByType[type], 0);
    const saved = lineTotals(own);
    const pendingTopUp = projecting && working ? topUp(floor, salary.monthFigure ?? 0, commissionTotal) : 0;
    const bonus = saved.bonus + awarded.reduce((sum, award) => sum + award.amount, 0);
    const topUpTotal = saved.topUp + pendingTopUp;
    const reached = (salary.monthFigure ?? 0) + commissionTotal;
    const level = programme.levels.find(l => l.id === plan.levelId);
    people.push({
      staffId, name: staff.name, avatarUrl: staff.avatarUrl ?? null, color: staff.color, onTeam: working,
      level: level ? { id: level.id, name: level.name, metal: level.metal } : null,
      groupId: plan.groupId, groupName: programme.groups.find(g => g.id === plan.groupId)?.name ?? 'No commission',
      salary, floor, commission: commissionByType, commissionTotal,
      bonus, topUp: topUpTotal, adjustments: saved.adjustments,
      total: personTotal({ monthFigure: salary.monthFigure, commission: commissionTotal, bonus, topUp: topUpTotal, adjustments: saved.adjustments }),
      underFloor: state === 'open' && floor !== null && reached < floor ? { now: reached, floor } : null,
      pending: { topUp: pendingTopUp, bonuses: awarded },
      lines: own.map(line => ({
        lineId: line._id, kind: line.kind, amount: line.amount, label: line.label, fromClose: line.fromClose,
        createdAt: line.createdAt, actor: line.actor, ...(line.reason !== undefined ? { reason: line.reason } : {}),
      })),
    });
  }
  people.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  if (people.length > MONTH_PEOPLE_LIMIT) partial = true;
  return {
    month, today, currentMonth, state, row, partial, people: people.slice(0, MONTH_PEOPLE_LIMIT),
    challenges: bonuses ? { count: bonuses.count, final: bonuses.final } : null,
  };
}

type MonthData = Awaited<ReturnType<typeof computeMonth>>;

function sumTotals(people: MonthData['people']) {
  const totals = { commission: 0, salaries: 0, bonuses: 0, topUps: 0, adjustments: 0 };
  for (const person of people) {
    totals.commission += person.commissionTotal;
    totals.salaries += person.salary.monthFigure ?? 0;
    totals.bonuses += person.bonus;
    totals.topUps += person.topUp;
    totals.adjustments += person.adjustments;
  }
  return totals;
}

/** The Pay › Month report. A closed or paid month's summary comes from the totals stored when it closed. */
export async function monthReport(ctx: QueryCtx, month: string) {
  const data = await computeMonth(ctx, month);
  const { row, state } = data;
  const sums = state !== 'open' && row?.totals ? row.totals : sumTotals(data.people);
  return {
    enabled: true as const,
    month, today: data.today, currentMonth: data.currentMonth,
    closable: state === 'open' && closable(month, data.today),
    status: {
      state, revision: row?.revision ?? 0,
      ...(row?.closedAt !== undefined ? { closedAt: row.closedAt, closedBy: await actorName(ctx, row.closedBy) } : {}),
      ...(row?.paidAt !== undefined ? { paidAt: row.paidAt, paidBy: await actorName(ctx, row.paidBy) } : {}),
    },
    totals: {
      commission: sums.commission, salaries: sums.salaries, bonusesTopUps: sums.bonuses + sums.topUps, adjustments: sums.adjustments,
      total: sums.commission + sums.salaries + sums.bonuses + sums.topUps + sums.adjustments,
      onSalary: data.people.filter(p => (p.salary.monthFigure ?? 0) > 0).length,
      rated: data.people.filter(p => p.salary.monthFigure === null).length,
    },
    /** Set for an open past month: `final` once every challenge's metrics are final (from the 3rd). */
    challenges: data.challenges,
    people: data.people.map(({ pending, ...person }) => ({ ...person, pendingTopUp: pending.topUp, pendingBonuses: pending.bonuses })),
    partial: data.partial,
  };
}

const CSV_HEADER = [
  'Name', 'Level', 'Group', 'Salary type', 'Salary rate (THB)', 'Month salary (THB)',
  'Services (THB)', 'Products (THB)', 'Packages (THB)', 'Sessions (THB)', 'Stay add-ons (THB)', 'Commission total (THB)',
  'Bonus (THB)', 'Top-up (THB)', 'Adjustments (THB)', 'Total (THB)', 'Month status',
];
const SALARY_TYPE = { monthly: 'Monthly', daily: 'Daily', hourly: 'Hourly', none: 'None' } as const;
const STATE_TEXT = { open: 'Open', closed: 'Closed', paid: 'Paid' } as const;
/** Satang as baht: a number with at most two decimals, so a spreadsheet can add it up. */
const baht = (satang: number) => satang / 100;

/** The payroll CSV: a header and one row per person. Daily and hourly salaries show the rate with no month salary. */
export async function monthExport(ctx: QueryCtx, month: string) {
  const data = await computeMonth(ctx, month);
  const status = STATE_TEXT[data.state];
  const rows = data.people.map(person => [
    person.name, person.level?.name ?? '', person.groupName, SALARY_TYPE[person.salary.kind],
    person.salary.kind === 'none' ? '' : baht(person.salary.amount),
    person.salary.monthFigure === null ? '' : baht(person.salary.monthFigure),
    ...SALE_TYPES.map(type => baht(person.commission[type])), baht(person.commissionTotal),
    baht(person.bonus), baht(person.topUp), baht(person.adjustments), baht(person.total), status,
  ]);
  return { enabled: true as const, month, header: CSV_HEADER, rows, partial: data.partial };
}

const monthName = (month: string) => `${fullMonthName(month)} ${month.slice(0, 4)}`;

/**
 * Closes a past month: writes each person's top-up (P17) and challenge bonuses as lines, stores the totals and locks
 * it. Refused for the current month, a partial report, or challenges whose metrics aren't final yet.
 */
export async function closePayMonth(ctx: MutationCtx, args: { month: string; expectedRevision: number; actor: string }) {
  const { month, expectedRevision, actor } = args;
  checkMonth(month);
  const now = Date.now();
  if (!closable(month, resortTodayIso(now))) refuse('MONTH_NOT_CLOSABLE', 'Only a month that has ended can be closed.');
  const before = await payMonthRow(ctx, month);
  if (before && before.status !== 'open') refuse('MONTH_CLOSED', `${monthName(month)} is already ${before.status}.`);
  if ((before?.revision ?? 0) !== expectedRevision) refuse('STALE_MONTH', 'This month changed. Review it and try again.');
  const data = await computeMonth(ctx, month, now);
  if (data.partial) refuse('MONTH_PARTIAL', `${monthName(month)} has too many records to total safely, so it can’t be closed.`);
  if (data.challenges && !data.challenges.final) {
    refuse('CHALLENGES_NOT_FINAL', `Challenge results for ${fullMonthName(month)} are final on ${METRICS_FINAL_DAY} ${fullMonthName(shiftMonth(month, 1))}. Close it then.`);
  }
  for (const person of data.people) {
    const write = (kind: 'bonus' | 'top_up', amount: number, label: string, challengeId?: string) => ctx.db.insert('payLines', {
      staffId: person.staffId, month, kind, amount, label, ...(challengeId ? { challengeId } : {}),
      fromClose: true, status: 'active', actor, createdAt: now,
    });
    if (person.pending.topUp > 0) await write('top_up', person.pending.topUp, 'Top-up to guaranteed minimum');
    for (const bonus of person.pending.bonuses) await write('bonus', bonus.amount, bonus.label, bonus.challengeId);
  }
  const totals = sumTotals(data.people);
  const revision = expectedRevision + 1;
  const after = { month, status: 'closed' as const, closedAt: now, closedBy: actor, totals, revision };
  if (before) await ctx.db.replace(before._id, after);
  else await ctx.db.insert('payMonths', after);
  await appendRecordHistory(ctx, { entityType: 'staffPayMonth', entityId: month, actor, kind: 'closed', before: before ?? undefined, after });
  return { revision, totals };
}

/** Reopens a closed month that isn't paid: its close lines are removed. Entries already posted to a later month stay there. */
export async function reopenPayMonth(ctx: MutationCtx, args: { month: string; reason: string; actor: string }) {
  const { month, actor } = args;
  checkMonth(month);
  const problem = reasonProblem(args.reason);
  if (problem) refuse('INVALID_REASON', problem);
  const before = await payMonthRow(ctx, month);
  if (before?.status === 'paid') refuse('MONTH_PAID', `${monthName(month)} is marked paid, so it can’t be reopened.`);
  if (before?.status !== 'closed') refuse('MONTH_NOT_CLOSED', `${monthName(month)} isn’t closed.`);
  const lines = await readCapped(ctx, ctx.db.query('payLines').withIndex('by_month_and_staffId', q => q.eq('month', month)), MONTH_LINE_SCAN);
  if (lines.cut) refuse('MONTH_PARTIAL', `${monthName(month)} has too many pay lines to reopen safely.`);
  for (const line of lines.rows) {
    if (line.fromClose && line.status === 'active') await ctx.db.patch(line._id, { status: 'removed' });
  }
  const revision = before.revision + 1;
  await ctx.db.replace(before._id, { month, status: 'open', revision });
  await appendRecordHistory(ctx, { entityType: 'staffPayMonth', entityId: month, actor, kind: 'reopened', reason: args.reason.trim(),
    before, after: { month, status: 'open', revision } });
  return { revision };
}

/** Records that a closed month was paid. No money moves. */
export async function markPayMonthPaid(ctx: MutationCtx, args: { month: string; actor: string }) {
  const { month, actor } = args;
  checkMonth(month);
  const before = await payMonthRow(ctx, month);
  if (before?.status === 'paid') refuse('MONTH_PAID', `${monthName(month)} is already marked paid.`);
  if (before?.status !== 'closed') refuse('MONTH_NOT_CLOSED', `Close ${monthName(month)} before marking it paid.`);
  const after = { ...before, status: 'paid' as const, paidAt: Date.now(), paidBy: actor, revision: before.revision + 1 };
  await ctx.db.patch(before._id, { status: after.status, paidAt: after.paidAt, paidBy: actor, revision: after.revision });
  await appendRecordHistory(ctx, { entityType: 'staffPayMonth', entityId: month, actor, kind: 'paid', before, after });
  return { revision: after.revision };
}

/** Undoes Mark paid within 60 seconds, by the person who marked it. */
export async function undoPayMonthPaid(ctx: MutationCtx, args: { month: string; actor: string }) {
  const { month, actor } = args;
  checkMonth(month);
  const before = await payMonthRow(ctx, month);
  if (before?.status !== 'paid' || before.paidAt === undefined) refuse('MONTH_NOT_PAID', `${monthName(month)} isn’t marked paid.`);
  if (before.paidBy !== actor || Date.now() - before.paidAt > UNDO_PAID_MS) {
    refuse('UNDO_EXPIRED', 'Mark paid can be undone only within a minute, by the person who marked it.');
  }
  const revision = before.revision + 1;
  await ctx.db.patch(before._id, { status: 'closed', paidAt: undefined, paidBy: undefined, revision });
  const after = { ...before, status: 'closed' as const, paidAt: undefined, paidBy: undefined, revision };
  await appendRecordHistory(ctx, { entityType: 'staffPayMonth', entityId: month, actor, kind: 'paid_undone', before, after });
  return { revision: after.revision };
}

/** Refuses unless `month` is this month or an earlier one that is still open. */
async function requireOpenMonth(ctx: QueryCtx, month: string) {
  checkMonth(month);
  if (month > monthOf(resortTodayIso())) refuse('INVALID_MONTH', 'Choose this month or an earlier one.');
  const row = await payMonthRow(ctx, month);
  if (row && row.status !== 'open') refuse('MONTH_CLOSED', `${monthName(month)} is ${row.status}. Reopen it to change it.`);
}

/** A manual bonus (positive) or deduction (negative) for one person in an open month. */
export async function addPayAdjustment(ctx: MutationCtx, args: {
  staffId: Id<'staff'>; month: string; amount: number; label: string; reason: string; actor: string;
}) {
  const problem = adjustmentProblem(args);
  if (problem) refuse('INVALID_ADJUSTMENT', problem);
  await requireOpenMonth(ctx, args.month);
  if (!await ctx.db.get(args.staffId)) refuse('NOT_FOUND', 'Staff member not found.');
  const { rows } = await monthPayLines(ctx, args.staffId, args.month);
  if (rows.filter(row => row.kind === 'adjustment').length >= ADJUSTMENTS_PER_PERSON) {
    refuse('TOO_MANY_ADJUSTMENTS', `One person can have at most ${ADJUSTMENTS_PER_PERSON} bonuses or deductions a month.`);
  }
  const line = {
    staffId: args.staffId, month: args.month, kind: 'adjustment' as const, amount: args.amount, label: args.label.trim(),
    reason: args.reason.trim(), fromClose: false, status: 'active' as const, actor: args.actor, createdAt: Date.now(),
  };
  const lineId = await ctx.db.insert('payLines', line);
  await appendRecordHistory(ctx, { entityType: 'staffPayMonth', entityId: args.month, actor: args.actor, kind: 'adjustment_added',
    reason: line.reason, after: { lineId, ...line } });
  return lineId;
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
