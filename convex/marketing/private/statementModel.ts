import { v, type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { appendRecordHistory } from '../../audit/model';
import { readBranchByKey } from '../../branches/model';
import { flags } from '../../lib/env';
import {
  carriesAfterChange, certificateNumber, closeStatus, payeeKind, statementChecks, statementReference, statementTotals,
  withholdingFor, withholdingValidator, type Check, type Period, type Withholding,
} from '../../shared/affiliateStatements';
import { addDays } from '../../shared/dates';
import { maskPayoutMethod, thaiBank, type PartnerPayoutMethod } from '../../shared/partnerPayout';
import { categoryValidator, type ProgrammeSettings } from '../../shared/referralProgram';
import { refuse } from '../../shared/refuse';
import { RESORT_BRANCH_KEY } from '../../shared/resortBranch';
import { maskThaiId } from '../../shared/thaiId';
import { resortMidnight } from '../../shared/time';
import { appendCreditChange } from '../affiliateCredits';
import { programmeAt } from './programme';

export const SYSTEM = 'system:affiliate';
/** Partners closed per transaction; the rest continue in a scheduled call. */
export const PARTNERS_PER_CLOSE = 4;
/** Lines one statement takes; more (never expected) wait for the next period. */
const LINES_PER_STATEMENT = 1000;
/** Statements one run (period) shows and pays. */
export const RUN_LIMIT = 200;
const RECENT_RUNS = 12;
/** Older runs with statements still to pay that the Payouts tab points to. */
const UNPAID_RUNS = 6;
export const SYNC_LINES = 100;
export const SETTLE_CREDITS = 100;
const CREDIT_LINES = 200;
export const PORTAL_STATEMENTS = 24;
/** Statements to pay read for the per-partner closed-unpaid totals. */
const CLOSED_UNPAID = 1000;
export const STATEMENT_ENTITY = 'affiliateStatement';

export type Statement = Doc<'affiliateStatements'>;
export type LedgerLine = Doc<'referralLedger'>;
export type PayoutProfile = Doc<'partnerPayoutProfiles'>;

export const payToValidator = v.object({
  kind: v.union(v.literal('promptpay'), v.literal('bank'), v.literal('wise')),
  bank: v.string(),
  account: v.string(),
});
export type PayTo = Infer<typeof payToValidator>;
export const statusValidator = v.union(v.literal('closed'), v.literal('carried'), v.literal('paid'));
export const withholdingView = v.union(withholdingValidator, v.null());

export const lineView = v.object({
  at: v.number(),
  kind: v.union(v.literal('earn'), v.literal('reversal'), v.literal('milestone')),
  note: v.union(v.string(), v.null()),
  categories: v.array(categoryValidator),
  amount: v.number(),
});

export const statementView = v.object({
  statementId: v.id('affiliateStatements'),
  periodFrom: v.string(),
  periodTo: v.string(),
  payBy: v.string(),
  status: statusValidator,
  reference: v.string(),
  commission: v.number(),
  reversals: v.number(),
  carriedIn: v.number(),
  gross: v.number(),
  withholding: withholdingView,
  net: v.number(),
  payTo: v.union(payToValidator, v.null()),
  paidAt: v.union(v.number(), v.null()),
  paidOn: v.union(v.string(), v.null()),
  transferRef: v.union(v.string(), v.null()),
  carriedTo: v.union(v.string(), v.null()),
  lineCount: v.number(),
  certificate: v.boolean(),
  certificateNo: v.union(v.string(), v.null()),
  minPayout: v.number(),
  carryOver: v.boolean(),
});

export const payerView = v.object({ name: v.string(), address: v.string(), taxId: v.string(), branch: v.string() });
export const payeeView = v.object({ payee: payeeKind, legalName: v.string(), taxId: v.string(), taxBranch: v.string(), address: v.string() });

export const profileOf = (ctx: QueryCtx, affiliateId: Id<'marketingAffiliates'>) =>
  ctx.db.query('partnerPayoutProfiles').withIndex('by_affiliateId', q => q.eq('affiliateId', affiliateId)).unique();

export const openLines = (ctx: QueryCtx, affiliateId: Id<'marketingAffiliates'>) =>
  ctx.db.query('referralLedger')
    .withIndex('by_affiliateId_and_statementId', q => q.eq('affiliateId', affiliateId).eq('statementId', undefined))
    .take(LINES_PER_STATEMENT);

export const statementLines = (ctx: QueryCtx, statement: Pick<Statement, '_id' | 'affiliateId'>) =>
  ctx.db.query('referralLedger')
    .withIndex('by_affiliateId_and_statementId', q => q.eq('affiliateId', statement.affiliateId).eq('statementId', statement._id))
    .take(LINES_PER_STATEMENT);

export const periodStatements = (ctx: QueryCtx, periodTo: string, status?: Statement['status']) =>
  ctx.db.query('affiliateStatements')
    .withIndex('by_periodTo_and_status', q => (status ? q.eq('periodTo', periodTo).eq('status', status) : q.eq('periodTo', periodTo)))
    .take(RUN_LIMIT + 1);

/** Whether the payout run that ended on this day closed with something to pay; one that only carried balances over has nothing. */
export const runToPay = async (ctx: QueryCtx, periodTo: string) => flags.affiliateProgramme()
  && (await ctx.db.query('affiliateStatements').withIndex('by_periodTo_and_status', q => q.eq('periodTo', periodTo).eq('status', 'closed')).first()) !== null;

/** Where the money goes, masked: “PromptPay ···1234”, “KBANK ···4410”, “Wise s•••@gmail.com”. */
export function payToOf(method: PartnerPayoutMethod | undefined): PayTo | undefined {
  if (!method) return undefined;
  const masked = maskPayoutMethod(method);
  if (masked.kind === 'promptpay') return { kind: 'promptpay', bank: 'PromptPay', account: masked.id };
  if (masked.kind === 'bank') return { kind: 'bank', bank: thaiBank(masked.bank)?.short ?? masked.bank, account: masked.accountNo };
  return { kind: 'wise', bank: 'Wise', account: masked.email };
}

/** The full payout account, for the finance print view only. */
export function accountOf(profile: PayoutProfile | null) {
  const method = profile?.method;
  if (!method) return undefined;
  if (method.kind === 'promptpay') return { kind: method.kind, bank: 'PromptPay', account: method.id, name: profile?.legalName ?? '' };
  if (method.kind === 'bank') return { kind: method.kind, bank: thaiBank(method.bank)?.short ?? method.bank, account: method.accountNo, name: method.accountName };
  return { kind: method.kind, bank: 'Wise', account: method.email, name: profile?.legalName ?? '' };
}

/** Sales on these lines whose credit went back to Review. */
async function reviewSales(ctx: QueryCtx, lines: readonly LedgerLine[]) {
  const credits = await Promise.all([...new Set(lines.map(line => line.creditId))].map(id => ctx.db.get(id)));
  return credits.filter(credit => credit?.stage === 'review').length;
}

export type LiveStatement = {
  commission: number;
  reversals: number;
  gross: number;
  withholding: Withholding | undefined;
  net: number;
  payTo: PayTo | undefined;
  checks: Check[];
  /** Open lines written after close for sales on the statement: in the total now, attached when it is paid. */
  late: LedgerLine[];
  /** A change after close took the total under the minimum frozen at close (or below ฿0): Mark paid carries it. */
  carry: boolean;
};

/**
 * A statement as it would be paid now: its lines plus the open lines of its sales written since close,
 * withholding by the partner's payee type and the rates in force (keeping the amount finance entered for
 * an individual), the transfer, and the pre-pay checks. A paid or carried statement is returned as stored.
 */
export async function liveStatement(ctx: QueryCtx, statement: Statement, settings: ProgrammeSettings, now: number): Promise<LiveStatement> {
  if (statement.status !== 'closed') {
    return {
      commission: statement.commission, reversals: statement.reversals, gross: statement.gross, withholding: statement.withholding,
      net: statement.net, payTo: statement.payTo, checks: statement.checks, late: [], carry: false,
    };
  }
  const [profile, lines, open] = await Promise.all([profileOf(ctx, statement.affiliateId), statementLines(ctx, statement), openLines(ctx, statement.affiliateId)]);
  const sales = new Set(lines.map(line => line.creditId));
  const late = open.filter(line => sales.has(line.creditId));
  const change = statementTotals(late, -Infinity);
  const gross = statement.gross + change.gross;
  const carry = late.length > 0 && carriesAfterChange(gross, statement.minPayout);
  const withholdingOn = flags.affiliateWithholding();
  const payee = profile?.payee ?? null;
  const entered = statement.withholding?.payee === 'individual' ? statement.withholding : undefined;
  const withholding = !carry && withholdingOn && payee ? withholdingFor(payee, gross, settings.payouts.withholding, entered) : undefined;
  const net = carry ? 0 : gross - (withholding?.amount ?? 0);
  const payTo = payToOf(profile?.method);
  const checks = statementChecks({
    net,
    reviewSales: await reviewSales(ctx, [...lines, ...late]),
    lateLines: late.length,
    uncheckedLines: late.filter(line => line.createdAt > statement.checkedAt).length,
    method: profile?.method?.kind ?? null,
    methods: settings.payouts.methods,
    withholdingOn,
    issue50: settings.payouts.issue50,
    payee,
    hasTaxId: Boolean(profile?.taxId),
    withholding: withholding ?? null,
    changedAt: profile?.changedAt ?? null,
    confirmedAt: statement.detailsConfirmedAt ?? null,
    now,
    resortTaxId: settings.payouts.resortTaxId,
    resortBranch: settings.payouts.resortBranch,
  });
  return { commission: statement.commission + change.commission, reversals: statement.reversals + change.reversals, gross, withholding, net, payTo, checks, late, carry };
}

export type CloseRules = {
  period: Period;
  payBy: string;
  /** The period a carried balance moves to (by the schedule in force at close). */
  carriedTo: string;
  minPayout: number;
  carryOver: boolean;
  version: number;
  settings: ProgrammeSettings;
};

export async function closeFor(ctx: MutationCtx, affiliateId: Id<'marketingAffiliates'>, rules: CloseRules, now: number) {
  const { period } = rules;
  const existing = await ctx.db.query('affiliateStatements')
    .withIndex('by_affiliateId_and_periodTo', q => q.eq('affiliateId', affiliateId).eq('periodTo', period.to))
    .first();
  if (existing) return;
  const endAt = resortMidnight(addDays(period.to, 1));
  const lines = (await openLines(ctx, affiliateId)).filter(line => line.createdAt < endAt);
  if (!lines.length) return;
  const totals = statementTotals(lines, resortMidnight(period.from));
  const status = closeStatus(totals.gross, rules.minPayout);
  const id = await ctx.db.insert('affiliateStatements', {
    affiliateId, periodFrom: period.from, periodTo: period.to, status, createdAt: now, revision: 1,
    ...totals, net: 0, checks: [], checkedAt: now, programVersion: rules.version, minPayout: rules.minPayout, carryOver: rules.carryOver,
    payBy: rules.payBy, lineCount: lines.length,
    ...(status === 'carried' ? { carriedTo: rules.carriedTo } : {}),
  });
  if (status === 'closed') {
    for (const line of lines) await ctx.db.patch(line._id, { statementId: id });
    const live = await liveStatement(ctx, (await ctx.db.get(id))!, rules.settings, now);
    await ctx.db.patch(id, { ...(live.withholding ? { withholding: live.withholding } : {}), net: live.net, ...(live.payTo ? { payTo: live.payTo } : {}), checks: live.checks });
  }
  await appendRecordHistory(ctx, {
    entityType: STATEMENT_ENTITY, entityId: id, actor: SYSTEM, kind: status,
    reason: status === 'closed' ? 'Period closed' : totals.gross < 0 ? 'A negative balance carries to the next period' : 'Under the minimum payout',
    after: { periodTo: period.to, gross: totals.gross, lineCount: lines.length },
  });
}

/** A partner's lines on a credit all sit on paid statements (and there is at least one). */
async function paidInFull(ctx: QueryCtx, creditId: Id<'affiliateCredits'>, affiliateId: Id<'marketingAffiliates'>) {
  const lines = (await ctx.db.query('referralLedger').withIndex('by_creditId', q => q.eq('creditId', creditId)).take(CREDIT_LINES))
    .filter(line => line.affiliateId === affiliateId);
  if (!lines.length) return false;
  const paid = new Map<Id<'affiliateStatements'>, boolean>();
  for (const line of lines) {
    if (!line.statementId) return false;
    if (!paid.has(line.statementId)) paid.set(line.statementId, (await ctx.db.get(line.statementId))?.status === 'paid');
    if (!paid.get(line.statementId)) return false;
  }
  return true;
}

/**
 * A partner's credit is paid once all its lines for that partner sit on paid statements, and payable
 * again when one no longer does (Undo). A credit that moved to someone else is theirs to settle.
 */
export async function followStatements(ctx: MutationCtx, credit: Doc<'affiliateCredits'>, affiliateId: Id<'marketingAffiliates'>, actor: string, reason?: string) {
  if (credit.payee?.kind !== 'partner' || credit.payee.affiliateId !== affiliateId) return;
  if (credit.stage !== 'payable' && credit.stage !== 'paid') return;
  const paid = await paidInFull(ctx, credit._id, affiliateId);
  const to = paid && credit.stage === 'payable' ? 'paid' as const : !paid && credit.stage === 'paid' ? 'payable' as const : null;
  if (!to) return;
  const fields = { stage: to, revision: credit.revision + 1, updatedAt: Date.now() };
  await ctx.db.patch(credit._id, fields);
  await appendCreditChange(ctx, { ...credit, ...fields }, actor, 'stage_changed', reason ?? `${credit.stage} → ${to}`);
}

/**
 * Money closed into statements not paid yet, per partner (gross, before withholding). Lines written after
 * close are still open, so they count with the partner's open lines, not here. The Overview's owed and
 * `partnerBalances.payable` add it to the open lines (private/partnerOwed).
 */
export async function closedUnpaidByPartner(ctx: QueryCtx) {
  const rows = await ctx.db.query('affiliateStatements').withIndex('by_status_and_periodTo', q => q.eq('status', 'closed')).take(CLOSED_UNPAID + 1);
  const totals = new Map<Id<'marketingAffiliates'>, number>();
  for (const row of rows.slice(0, CLOSED_UNPAID)) totals.set(row.affiliateId, (totals.get(row.affiliateId) ?? 0) + row.gross);
  return { totals, partial: rows.length > CLOSED_UNPAID };
}

/** Up to 12 periods that have statements, newest first (one index step each). */
export async function recentPeriods(ctx: QueryCtx) {
  const periods: string[] = [];
  while (periods.length < RECENT_RUNS) {
    const before = periods[periods.length - 1];
    const row = await ctx.db.query('affiliateStatements')
      .withIndex('by_periodTo_and_status', q => (before ? q.lt('periodTo', before) : q))
      .order('desc')
      .first();
    if (!row) break;
    periods.push(row.periodTo);
  }
  return periods;
}

/** Periods with a statement still to pay, oldest first (one index step each). */
export async function unpaidPeriods(ctx: QueryCtx) {
  const periods: string[] = [];
  while (periods.length < UNPAID_RUNS) {
    const after = periods[periods.length - 1];
    const row = await ctx.db.query('affiliateStatements')
      .withIndex('by_status_and_periodTo', q => (after ? q.eq('status', 'closed').gt('periodTo', after) : q.eq('status', 'closed')))
      .first();
    if (!row) break;
    periods.push(row.periodTo);
  }
  return periods;
}

export function requireProgramme() {
  if (!flags.affiliateProgramme()) refuse('refused', 'The affiliate programme is off.');
}

export async function requireStatement(ctx: QueryCtx, statementId: Id<'affiliateStatements'>, expectedRevision?: number) {
  const statement = await ctx.db.get(statementId);
  if (!statement) refuse('NOT_FOUND', 'Statement not found.');
  if (expectedRevision !== undefined && statement.revision !== expectedRevision) refuse('STALE_STATEMENT', 'This statement changed. Check the run again.');
  return statement;
}

/** What the partner is paid and why, compared when Check again stores it. */
export const moneyKey = (statement: { net: number; withholding?: Withholding | undefined }) =>
  JSON.stringify([statement.net, statement.withholding?.payee ?? null, statement.withholding?.amount ?? null, statement.withholding?.confirmed ?? null]);

/** The resort as payer on the 50 ทวิ: legal name and address from the default branch, tax ID and branch from the programme. */
export async function payerNow(ctx: QueryCtx, settings: ProgrammeSettings) {
  const branch = await readBranchByKey(ctx, RESORT_BRANCH_KEY);
  return {
    name: branch?.issuer.legalName ?? '',
    address: branch?.issuer.address ?? '',
    taxId: settings.payouts.resortTaxId,
    branch: settings.payouts.resortBranch,
  };
}

/** The partner's tax details as paid; the payee type is the one withholding used. */
export function payeeNow(profile: PayoutProfile | null, withholding: Withholding | undefined) {
  if (!profile?.payee) return undefined;
  return {
    payeeType: withholding?.payee ?? profile.payee,
    legalName: profile.legalName ?? '',
    taxId: profile.taxId ?? '',
    taxBranch: profile.taxBranch ?? '',
    address: profile.address ?? '',
  };
}

/** The next 50 ทวิ number in a resort calendar year. A number is never given twice, even after Undo. */
export async function nextCertificateNo(ctx: MutationCtx, year: string) {
  const counter = await ctx.db.query('affiliateCertificateCounters').withIndex('by_year', q => q.eq('year', year)).unique();
  const last = (counter?.last ?? 0) + 1;
  if (counter) await ctx.db.patch(counter._id, { last });
  else await ctx.db.insert('affiliateCertificateCounters', { year, last });
  return certificateNumber(year, last);
}

/** A sale changed after close and the total fell under the minimum: the statement carries and its lines open again. */
export async function carryStatement(ctx: MutationCtx, statement: Statement, live: LiveStatement, carriedTo: string, actor: string, now: number) {
  const lines = [...await statementLines(ctx, statement), ...live.late];
  for (const line of lines) await ctx.db.patch(line._id, { statementId: undefined });
  await ctx.db.patch(statement._id, {
    status: 'carried', revision: statement.revision + 1, commission: live.commission, reversals: live.reversals, gross: live.gross,
    lineCount: lines.length, withholding: undefined, net: 0, payTo: undefined, checks: [], checkedAt: now, carriedTo,
  });
  await appendRecordHistory(ctx, {
    entityType: STATEMENT_ENTITY, entityId: statement._id, actor, kind: 'carried',
    reason: live.gross < 0 ? 'A sale changed after close: the minus carries to the next period' : 'A sale changed after close: under the minimum payout',
    before: { status: 'closed', gross: statement.gross }, after: { status: 'carried', gross: live.gross, carriedTo },
  });
}

/** A statement for the portal and the print views: a statement to pay shows its live amounts, like the run. */
export function statementRow(statement: Statement, slug: string, live: LiveStatement) {
  return {
    statementId: statement._id,
    periodFrom: statement.periodFrom, periodTo: statement.periodTo, payBy: statement.payBy, status: statement.status,
    reference: statementReference(statement.periodTo, slug),
    commission: live.commission, reversals: live.reversals, carriedIn: statement.carriedIn, gross: live.gross,
    withholding: live.withholding ?? null, net: live.net, payTo: live.payTo ?? null,
    paidAt: statement.paidAt ?? null, paidOn: statement.paidOn ?? null, transferRef: statement.transferRef ?? null,
    carriedTo: statement.carriedTo ?? null, lineCount: statement.lineCount + live.late.length, certificate: statement.certificate ?? false,
    certificateNo: statement.certificateNo ?? null, minPayout: statement.minPayout, carryOver: statement.carryOver,
  };
}

export async function linesOf(ctx: QueryCtx, statement: Statement, late: readonly LedgerLine[]) {
  const lines = [...await statementLines(ctx, statement), ...late];
  const credits = new Map<Id<'affiliateCredits'>, Doc<'affiliateCredits'> | null>();
  for (const id of new Set(lines.map(line => line.creditId))) credits.set(id, await ctx.db.get(id));
  return lines.map(line => ({
    at: line.createdAt,
    kind: line.kind,
    note: line.note ?? null,
    categories: (credits.get(line.creditId)?.parts ?? []).filter(part => part.amount > 0).map(part => part.category),
    amount: line.amount,
  }));
}

/** The resort as payer: frozen when paid, else as it would be paid now. */
export async function payerOf(ctx: QueryCtx, statement: Statement, settings: ProgrammeSettings) {
  return statement.payer ?? payerNow(ctx, settings);
}

/** The partner as payee: frozen when paid, else their tax details now. Masked unless `fullTaxId`. */
export function payeeOf(profile: PayoutProfile | null, statement: Statement, fullTaxId: boolean) {
  const details = statement.payee ?? payeeNow(profile, statement.withholding);
  if (!details) return null;
  return {
    payee: details.payeeType,
    legalName: details.legalName,
    taxId: details.taxId ? (fullTaxId ? details.taxId : maskThaiId(details.taxId)) : '',
    taxBranch: details.taxBranch,
    address: details.address,
  };
}

/** What a print view reads: the programme now, the statement as it would be paid, the partner and their profile. */
export async function printParts(ctx: QueryCtx, statement: Statement) {
  const now = Date.now();
  const settings = (await programmeAt(ctx, now)).settings;
  const [live, partner, profile] = await Promise.all([
    liveStatement(ctx, statement, settings, now), ctx.db.get(statement.affiliateId), profileOf(ctx, statement.affiliateId),
  ]);
  return { settings, live, partner, profile };
}

export async function ownStatement(ctx: QueryCtx & { partner: { affiliateId: Id<'marketingAffiliates'> } }, statementId: Id<'affiliateStatements'>) {
  if (!flags.affiliateProgramme()) refuse('refused', 'Statements are not available.');
  const statement = await ctx.db.get(statementId);
  // Someone else's statement reads as missing, never as forbidden.
  if (!statement || statement.affiliateId !== ctx.partner.affiliateId) refuse('NOT_FOUND', 'Statement not found.');
  return statement;
}
