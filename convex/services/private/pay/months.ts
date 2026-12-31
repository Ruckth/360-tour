import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { appendRecordHistory } from '../../../audit/model';
import { findStaffGrantByEmail } from '../../../auth/model';
import { monthBounds, monthOf, shiftMonth } from '../../../shared/calendar';
import { refuse } from '../../../shared/refuse';
import { METRICS_FINAL_DAY, monthWindow } from '../../../shared/staffPay/metrics';
import {
  adjustmentProblem, challengeAwards, closable, floorForMonth, isMonthKey, onPayTeam, paidThrough, personTotal, reasonProblem,
  salaryForMonth, salarySegments, topUp,
} from '../../../shared/staffPay/month';
import { SALE_TYPES, type Metal, type SaleType } from '../../../shared/staffPay/programme';
import { fullMonthName } from '../../../shared/staffPay/rules';
import { resortTodayIso } from '../../../shared/time';
import { monthCommission } from './ledger';
import { challengesForMonth } from './levels';
import { readCapped } from './metrics';
import { planAt, planRows } from './plans';
import { payProgrammeAt } from './programme';

/**
 * Pay months (Pay › Month): the month report, closing (top-ups and challenge bonuses), reopening, marking paid, and
 * manual bonuses or deductions. An open month is computed live from the ledger, plans and lines. Closing stores each
 * person's figures in `payMonthPeople`; a closed or paid month reads only those rows, its pay lines (which no longer
 * change) and its stored totals, so later plan, level or staff changes never alter it. Later ledger entries go to the
 * current month.
 */

/** The report lists at most this many people; more sets `partial`, and a partial month can't be closed. */
export const MONTH_PEOPLE_LIMIT = 200;
/** Lines read for one month, and for one person's month. */
const MONTH_LINE_SCAN = 2000;
const PERSON_LINE_SCAN = 200;
/** Manual bonuses and deductions one person may have in one month. */
export const ADJUSTMENTS_PER_PERSON = 50;
/** Mark paid can be undone this long, by the person who marked it. */
export const UNDO_PAID_MS = 60_000;

type PayLine = Doc<'payLines'>;
type PlanRow = Doc<'staffPayPlans'>;
export type LineTotals = { bonus: number; topUp: number; adjustments: number };
type PendingBonus = { challengeId: string; label: string; amount: number };
/** A challenge whose results are incomplete for these people (names): its bonuses go by the figures available. */
type ChallengeWarning = { challengeId: string; title: string; people: string[] };
type StaffLookup = (id: Id<'staff'>) => Promise<Doc<'staff'> | null>;
type MonthSalary = ReturnType<typeof salaryForMonth>;
/** One person in the report, live (open month) or as stored when the month closed. */
type ReportPerson = {
  staffId: Id<'staff'>; name: string; avatarUrl: string | null; color: string; onTeam: boolean;
  level: { id: string; name: string; metal: Metal } | null; groupName: string;
  salary: MonthSalary; floor: number | null; commission: Record<SaleType, number>; commissionTotal: number;
  bonus: number; topUp: number; adjustments: number; total: number;
  underFloor: { now: number; floor: number } | null;
  pending: { topUp: number; bonuses: PendingBonus[] };
  lines: ReturnType<typeof lineView>[];
};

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

/** Closed or paid under Staff pay › Month: the month's figures no longer change. */
export async function payMonthClosed(ctx: QueryCtx, month: string) {
  const row = await payMonthRow(ctx, month);
  return !!row && row.status !== 'open';
}

function checkMonth(month: string) {
  if (!isMonthKey(month)) refuse('INVALID_MONTH', 'Choose a month.');
}

function checkRevision(row: { revision: number } | null, expectedRevision: number) {
  if ((row?.revision ?? 0) !== expectedRevision) refuse('STALE_MONTH', 'This month changed. Review it and try again.');
}

const emptyCommission = (): Record<SaleType, number> => ({ service: 0, product: 0, package: 0, session: 0, stayAddon: 0 });
const NO_SALARY: MonthSalary = { kind: 'none', amount: 0, monthFigure: 0 };

async function actorName(ctx: QueryCtx, email: string | undefined) {
  if (!email) return undefined;
  return (await findStaffGrantByEmail(ctx, email))?.displayName || email;
}

/** Staff records by id, each read once. */
function staffLookup(ctx: QueryCtx, known: readonly Doc<'staff'>[] = []): StaffLookup {
  const docs = new Map<Id<'staff'>, Doc<'staff'> | null>(known.map(person => [person._id, person]));
  return async id => {
    if (!docs.has(id)) docs.set(id, await ctx.db.get(id));
    return docs.get(id) ?? null;
  };
}

/**
 * People on the pay team in `month` (`onPayTeam`), and whether that list is complete: active people, and people
 * archived since the month started, read by `archivedAt` so any number archived before it is skipped. Archived
 * records with no `archivedAt` left before the date was kept, before any pay month: the range leaves them out.
 */
async function teamInMonth(ctx: QueryCtx, month: string) {
  const active = await readCapped(ctx, ctx.db.query('staff').withIndex('by_status', q => q.eq('status', 'active')), MONTH_PEOPLE_LIMIT);
  const archived = await readCapped(ctx, ctx.db.query('staff')
    .withIndex('by_status_and_archivedAt', q => q.eq('status', 'archived').gte('archivedAt', monthWindow(month).from)), MONTH_PEOPLE_LIMIT);
  return {
    people: [...active.rows, ...archived.rows].filter(person => onPayTeam(person, month)),
    partial: active.cut || archived.cut,
  };
}

/** The month's final day (the 3rd of the next month) has passed: a person still without a final snapshot counts as 0. */
const pastFinalDay = (month: string, today: string) => today > `${shiftMonth(month, 1)}-${String(METRICS_FINAL_DAY).padStart(2, '0')}`;

/**
 * Challenge bonuses that closing `month` would write, per person, from the month's metric snapshots. Only people on
 * the pay team that month count: someone a challenge names who wasn't (archived before it, hired after it) needs no
 * snapshot and earns nothing.
 * - `final`: every person who counts has a final snapshot, or the month's final day has passed (a missing snapshot
 *   then counts as 0). Until then closing waits.
 * - `warnings`: per challenge, the people whose results are incomplete (a partial snapshot, or no final one after the
 *   final day). They never block closing: bonuses are awarded from the figures available.
 */
async function pendingBonuses(ctx: QueryCtx, month: string, today: string, staffById: StaffLookup) {
  const awards = new Map<Id<'staff'>, PendingBonus[]>();
  const warnings: ChallengeWarning[] = [];
  const snapshots = new Map<Id<'staff'>, Doc<'staffMonthMetrics'> | null>();
  const snapshotOf = async (staffId: Id<'staff'>) => {
    if (!snapshots.has(staffId)) {
      snapshots.set(staffId, await ctx.db.query('staffMonthMetrics')
        .withIndex('by_month_and_staffId', q => q.eq('month', month).eq('staffId', staffId)).unique());
    }
    return snapshots.get(staffId) ?? null;
  };
  const settled = pastFinalDay(month, today);
  const challenges = await challengesForMonth(ctx, month);
  let final = true;
  for (const { challenge, people: named } of challenges) {
    const people = [];
    const incomplete: string[] = [];
    for (const { staffId } of named) {
      const staff = await staffById(staffId);
      if (!staff || !onPayTeam(staff, month)) continue;
      const snapshot = await snapshotOf(staffId);
      if (!snapshot?.final && !settled) final = false;
      if (snapshot?.partial || (!snapshot?.final && settled)) incomplete.push(staff.name);
      people.push({ staffId, value: snapshot?.values[challenge.metric] ?? 0, onTeam: true });
    }
    for (const staffId of challengeAwards(challenge, people)) {
      const list = awards.get(staffId) ?? [];
      list.push({ challengeId: challenge.id, label: challenge.title, amount: challenge.amount });
      awards.set(staffId, list);
    }
    if (incomplete.length) warnings.push({ challengeId: challenge.id, title: challenge.title, people: incomplete });
  }
  return { awards, final, warnings, count: challenges.length };
}

/**
 * One person's pay for one month, the Month report's arithmetic. Salary and the guaranteed minimum are prorated to the
 * days they were paid for (a leaver stops on their archive day, `paidThrough`). For an open past month (`projecting`)
 * it adds the top-up and challenge bonuses closing would write (also in `pending`).
 */
function payFigures({ staff, rows, month, projecting, commission, lines, awarded }: {
  staff: Doc<'staff'>; rows: readonly PlanRow[]; month: string; projecting: boolean;
  commission: Record<SaleType, number>; lines: readonly PayLine[]; awarded: readonly PendingBonus[];
}) {
  const onTeam = onPayTeam(staff, month);
  const through = paidThrough(staff);
  const salary = onTeam ? salaryForMonth(salarySegments(rows, month, through), month) : NO_SALARY;
  const floor = onTeam ? floorForMonth(rows, month, through) : null;
  const commissionTotal = SALE_TYPES.reduce((sum, type) => sum + commission[type], 0);
  const saved = lineTotals(lines);
  const pendingTopUp = projecting && onTeam ? topUp(floor, salary.monthFigure ?? 0, commissionTotal) : 0;
  const bonus = saved.bonus + awarded.reduce((sum, award) => sum + award.amount, 0);
  const topUpTotal = saved.topUp + pendingTopUp;
  return {
    onTeam, salary, floor, commission, commissionTotal, bonus, topUp: topUpTotal, adjustments: saved.adjustments,
    total: personTotal({ monthFigure: salary.monthFigure, commission: commissionTotal, bonus, topUp: topUpTotal, adjustments: saved.adjustments }),
    pending: { topUp: pendingTopUp, bonuses: [...awarded] },
  };
}

const lineView = (line: PayLine) => ({
  lineId: line._id, kind: line.kind, amount: line.amount, label: line.label, fromClose: line.fromClose,
  createdAt: line.createdAt, actor: line.actor, ...(line.reason !== undefined ? { reason: line.reason } : {}),
});

/** One person's row in a closed or paid month, as stored when it closed. */
const storedPerson = (ctx: QueryCtx, month: string, staffId: Id<'staff'>) => ctx.db.query('payMonthPeople')
  .withIndex('by_month_and_staffId', q => q.eq('month', month).eq('staffId', staffId)).unique();

/** Where one person's month stands: `row` is what was stored for them when it closed. Closed without a row: nothing was due. */
export async function personMonthState(ctx: QueryCtx, month: string, staffId: Id<'staff'>) {
  const closed = await payMonthRow(ctx, month);
  if (!closed || closed.status === 'open') return { state: 'open' as const, row: null };
  return { state: closed.status, row: await storedPerson(ctx, month, staffId), closedAt: closed.closedAt, paidAt: closed.paidAt };
}

/**
 * One person's pay for one month as Pay › Month shows it, for the profile and My pay. A closed or paid month reads the
 * row stored when it closed (none: they weren't paid in it). An open month is live from `commission` (their ledger
 * totals by sale type, which the caller has read), their plan rows and pay lines, with what closing would add for an
 * open past month (also in `pending`). `lines`: their active pay lines in the month.
 */
export async function personMonthPay(ctx: QueryCtx, staff: Doc<'staff'>, month: string, args: {
  now: number; rows: readonly PlanRow[]; commission: Record<SaleType, number>;
}) {
  const { state, row: stored, closedAt, paidAt } = await personMonthState(ctx, month, staff._id);
  const lines = await monthPayLines(ctx, staff._id, month);
  if (state !== 'open') {
    return {
      state, closedAt, paidAt, salary: stored?.salary ?? NO_SALARY, commission: stored?.commission ?? emptyCommission(),
      commissionTotal: stored?.commissionTotal ?? 0, bonus: stored?.bonus ?? 0, topUp: stored?.topUp ?? 0,
      adjustments: stored?.adjustments ?? 0, total: stored?.total ?? 0, pending: { topUp: 0, bonuses: [] as PendingBonus[] },
      lines: lines.rows, partial: lines.partial,
    };
  }
  const today = resortTodayIso(args.now);
  const projecting = month < monthOf(today);
  const bonuses = projecting ? await pendingBonuses(ctx, month, today, staffLookup(ctx, [staff])) : null;
  const figures = payFigures({ staff, rows: args.rows, month, projecting, commission: args.commission, lines: lines.rows,
    awarded: bonuses?.awards.get(staff._id) ?? [] });
  return {
    state, closedAt, paidAt, salary: figures.salary, commission: figures.commission, commissionTotal: figures.commissionTotal,
    bonus: figures.bonus, topUp: figures.topUp, adjustments: figures.adjustments, total: figures.total, pending: figures.pending,
    lines: lines.rows, partial: lines.partial,
  };
}

/** A closed or paid month's people, from the rows stored when it closed; only the photo and colour are current. */
async function storedPeople(ctx: QueryCtx, month: string, linesByStaff: Map<Id<'staff'>, PayLine[]>) {
  const stored = await readCapped(ctx, ctx.db.query('payMonthPeople').withIndex('by_month_and_staffId', q => q.eq('month', month)), MONTH_PEOPLE_LIMIT);
  const people: ReportPerson[] = [];
  for (const person of stored.rows) {
    const staff = await ctx.db.get(person.staffId);
    people.push({
      staffId: person.staffId, name: person.name, avatarUrl: staff?.avatarUrl ?? null, color: staff?.color ?? '', onTeam: person.onTeam,
      level: person.level, groupName: person.groupName, salary: person.salary, floor: person.floor,
      commission: person.commission, commissionTotal: person.commissionTotal,
      bonus: person.bonus, topUp: person.topUp, adjustments: person.adjustments, total: person.total,
      underFloor: null, pending: { topUp: 0, bonuses: [] },
      lines: (linesByStaff.get(person.staffId) ?? []).map(lineView),
    });
  }
  return { people, partial: stored.cut };
}

/**
 * Everything Pay › Month shows for one month, and what closing it writes. People: those on the team that month with
 * a pay plan, plus anyone with commission, pay lines or a challenge bonus in it. An open past month also carries
 * `pending`: the top-ups and challenge bonuses closing would write (already counted in `bonus` and `topUp`), and
 * `challengeWarnings` for challenge results that are incomplete. A closed or paid month comes from `payMonthPeople`.
 */
export async function computeMonth(ctx: QueryCtx, month: string, now = Date.now()) {
  checkMonth(month);
  const today = resortTodayIso(now);
  const currentMonth = monthOf(today);
  if (month > currentMonth) refuse('INVALID_MONTH', 'Choose this month or an earlier one.');
  const row = await payMonthRow(ctx, month);
  const state = row?.status ?? 'open';
  const lines = await readCapped(ctx, ctx.db.query('payLines').withIndex('by_month_and_staffId', q => q.eq('month', month)), MONTH_LINE_SCAN);
  const linesByStaff = new Map<Id<'staff'>, PayLine[]>();
  for (const line of lines.rows) {
    if (line.status !== 'active') continue;
    linesByStaff.set(line.staffId, [...linesByStaff.get(line.staffId) ?? [], line]);
  }
  const sortPeople = (people: ReportPerson[]) => people.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));

  if (state !== 'open') {
    const stored = await storedPeople(ctx, month, linesByStaff);
    return {
      month, today, currentMonth, state, row, partial: stored.partial || lines.cut, people: sortPeople(stored.people),
      challenges: null, challengeWarnings: [] as ChallengeWarning[],
    };
  }

  const { endDate } = monthBounds(month);
  const asOf = month === currentMonth ? today : endDate;
  const { programme } = await payProgrammeAt(ctx, month === currentMonth ? now : monthWindow(month).to - 1);
  const commission = await monthCommission(ctx, month);
  const team = await teamInMonth(ctx, month);
  let partial = commission.partial || lines.cut || team.partial;
  const staffById = staffLookup(ctx, team.people);
  const projecting = month < currentMonth;
  const bonuses = projecting ? await pendingBonuses(ctx, month, today, staffById) : null;

  const byType = new Map<Id<'staff'>, Record<SaleType, number>>();
  for (const total of commission.totals) {
    const types = byType.get(total.staffId) ?? emptyCommission();
    types[total.saleType] += total.amount;
    byType.set(total.staffId, types);
  }

  const candidates = new Set<Id<'staff'>>([
    ...team.people.map(person => person._id), ...byType.keys(), ...linesByStaff.keys(), ...bonuses?.awards.keys() ?? [],
  ]);
  const people: ReportPerson[] = [];
  for (const staffId of candidates) {
    const staff = await staffById(staffId);
    if (!staff) continue;
    const rows = await planRows(ctx, staffId);
    const types = byType.get(staffId);
    const own = linesByStaff.get(staffId) ?? [];
    const awarded = bonuses?.awards.get(staffId) ?? [];
    const figures = payFigures({ staff, rows, month, projecting, commission: types ?? emptyCommission(), lines: own, awarded });
    const planned = figures.onTeam && rows.some(r => r.status === 'active' && r.effectiveFrom <= endDate);
    if (!planned && !types && !own.length && !awarded.length) continue;

    // The level and group they were on at the month's end, or on the day they left.
    const through = paidThrough(staff);
    const plan = planAt(rows, through !== null && through < asOf ? through : asOf, programme);
    const level = programme.levels.find(l => l.id === plan.levelId);
    const reached = (figures.salary.monthFigure ?? 0) + figures.commissionTotal;
    people.push({
      staffId, name: staff.name, avatarUrl: staff.avatarUrl ?? null, color: staff.color, onTeam: figures.onTeam,
      level: level ? { id: level.id, name: level.name, metal: level.metal } : null,
      groupName: programme.groups.find(g => g.id === plan.groupId)?.name ?? 'No commission',
      salary: figures.salary, floor: figures.floor, commission: figures.commission, commissionTotal: figures.commissionTotal,
      bonus: figures.bonus, topUp: figures.topUp, adjustments: figures.adjustments, total: figures.total,
      underFloor: figures.floor !== null && reached < figures.floor ? { now: reached, floor: figures.floor } : null,
      pending: figures.pending,
      lines: own.map(lineView),
    });
  }
  sortPeople(people);
  if (people.length > MONTH_PEOPLE_LIMIT) partial = true;
  return {
    month, today, currentMonth, state, row, partial, people: people.slice(0, MONTH_PEOPLE_LIMIT),
    challenges: bonuses ? { count: bonuses.count, final: bonuses.final } : null,
    challengeWarnings: bonuses?.warnings ?? [],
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
    /** Open past month: challenges with incomplete results. They don't block closing; the bonuses go by what's there. */
    challengeWarnings: data.challengeWarnings,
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

/** Deletes a month's stored people (`payMonthPeople`): reopening clears them, and closing writes them afresh. */
async function clearMonthPeople(ctx: MutationCtx, month: string) {
  const { rows, cut } = await readCapped(ctx, ctx.db.query('payMonthPeople').withIndex('by_month_and_staffId', q => q.eq('month', month)), MONTH_PEOPLE_LIMIT);
  if (cut) refuse('MONTH_PARTIAL', `${monthName(month)} has too many people to change safely.`);
  for (const row of rows) await ctx.db.delete(row._id);
}

/**
 * Closes a past month: writes each person's top-up (P17) and challenge bonuses as lines, stores each person's figures
 * (`payMonthPeople`) and the totals, and locks it. Refused for the current month, a partial report, or challenges
 * whose metrics aren't final yet. Incomplete challenge results don't block it.
 */
export async function closePayMonth(ctx: MutationCtx, args: { month: string; expectedRevision: number; actor: string }) {
  const { month, expectedRevision, actor } = args;
  checkMonth(month);
  const now = Date.now();
  if (!closable(month, resortTodayIso(now))) refuse('MONTH_NOT_CLOSABLE', 'Only a month that has ended can be closed.');
  const before = await payMonthRow(ctx, month);
  if (before && before.status !== 'open') refuse('MONTH_CLOSED', `${monthName(month)} is already ${before.status}.`);
  checkRevision(before, expectedRevision);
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
  await clearMonthPeople(ctx, month);
  for (const person of data.people) {
    await ctx.db.insert('payMonthPeople', {
      month, staffId: person.staffId, name: person.name, onTeam: person.onTeam, level: person.level, groupName: person.groupName,
      salary: person.salary, floor: person.floor, commission: person.commission, commissionTotal: person.commissionTotal,
      bonus: person.bonus, topUp: person.topUp, adjustments: person.adjustments, total: person.total,
    });
  }
  const totals = sumTotals(data.people);
  const revision = expectedRevision + 1;
  const after = { month, status: 'closed' as const, closedAt: now, closedBy: actor, totals, revision };
  if (before) await ctx.db.replace(before._id, after);
  else await ctx.db.insert('payMonths', after);
  await appendRecordHistory(ctx, { entityType: 'staffPayMonth', entityId: month, actor, kind: 'closed', before: before ?? undefined, after });
  return { revision, totals };
}

/**
 * Reopens a closed month that isn't paid: its close lines and stored people are removed. Entries already posted to a
 * later month stay there.
 */
export async function reopenPayMonth(ctx: MutationCtx, args: { month: string; reason: string; expectedRevision: number; actor: string }) {
  const { month, actor } = args;
  checkMonth(month);
  const problem = reasonProblem(args.reason);
  if (problem) refuse('INVALID_REASON', problem);
  const before = await payMonthRow(ctx, month);
  if (before?.status === 'paid') refuse('MONTH_PAID', `${monthName(month)} is marked paid, so it can’t be reopened.`);
  if (before?.status !== 'closed') refuse('MONTH_NOT_CLOSED', `${monthName(month)} isn’t closed.`);
  checkRevision(before, args.expectedRevision);
  const lines = await readCapped(ctx, ctx.db.query('payLines').withIndex('by_month_and_staffId', q => q.eq('month', month)), MONTH_LINE_SCAN);
  if (lines.cut) refuse('MONTH_PARTIAL', `${monthName(month)} has too many pay lines to reopen safely.`);
  for (const line of lines.rows) {
    if (line.fromClose && line.status === 'active') await ctx.db.patch(line._id, { status: 'removed' });
  }
  await clearMonthPeople(ctx, month);
  const revision = before.revision + 1;
  await ctx.db.replace(before._id, { month, status: 'open', revision });
  await appendRecordHistory(ctx, { entityType: 'staffPayMonth', entityId: month, actor, kind: 'reopened', reason: args.reason.trim(),
    before, after: { month, status: 'open', revision } });
  return { revision };
}

/** Records that a closed month was paid. No money moves. */
export async function markPayMonthPaid(ctx: MutationCtx, args: { month: string; expectedRevision: number; actor: string }) {
  const { month, actor } = args;
  checkMonth(month);
  const before = await payMonthRow(ctx, month);
  if (before?.status === 'paid') refuse('MONTH_PAID', `${monthName(month)} is already marked paid.`);
  if (before?.status !== 'closed') refuse('MONTH_NOT_CLOSED', `Close ${monthName(month)} before marking it paid.`);
  checkRevision(before, args.expectedRevision);
  const after = { ...before, status: 'paid' as const, paidAt: Date.now(), paidBy: actor, revision: before.revision + 1 };
  await ctx.db.patch(before._id, { status: after.status, paidAt: after.paidAt, paidBy: actor, revision: after.revision });
  await appendRecordHistory(ctx, { entityType: 'staffPayMonth', entityId: month, actor, kind: 'paid', before, after });
  return { revision: after.revision };
}

/** Undoes Mark paid within 60 seconds, by the person who marked it, while the month hasn't changed since. */
export async function undoPayMonthPaid(ctx: MutationCtx, args: { month: string; expectedRevision: number; actor: string }) {
  const { month, actor } = args;
  checkMonth(month);
  const before = await payMonthRow(ctx, month);
  if (before?.status !== 'paid' || before.paidAt === undefined) refuse('MONTH_NOT_PAID', `${monthName(month)} isn’t marked paid.`);
  checkRevision(before, args.expectedRevision);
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
