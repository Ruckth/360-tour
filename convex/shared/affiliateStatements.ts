import { v, type Infer } from 'convex/values';
import { addDays } from './dates';
import { percentageOf } from './money';
import type { ProgrammeSettings } from './referralProgram';
import { thaiIdValid } from './thaiId';
import { DAY_MS } from './time';

/**
 * Affiliate statements and payouts. Pure rules: payout periods and paydays, a
 * statement's totals from its ledger lines, carry-over, withholding by payee type and the pre-pay
 * checks. Money is integer satang. The app never moves money: a statement is marked paid after the
 * owner transferred it in their bank.
 */

export type PayoutSettings = ProgrammeSettings['payouts'];
export type Schedule = PayoutSettings['schedule'];
export type PayoutMethodKind = PayoutSettings['methods'][number];
export type Period = { from: string; to: string };

/** Every second Monday from here starts a two-week period (Monday to Sunday). */
const BIWEEKLY_ANCHOR = '2024-01-01';
const dayIndex = (date: string) => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${BIWEEKLY_ANCHOR}T00:00:00Z`)) / DAY_MS);
const mod = (n: number, m: number) => ((n % m) + m) % m;

/** The payout period holding a resort date: the calendar month, or the 14 days Monday–Sunday. */
export function periodContaining(date: string, schedule: Schedule): Period {
  if (schedule === 'monthly') {
    const from = `${date.slice(0, 7)}-01`;
    const next = `${addDays(`${date.slice(0, 7)}-28`, 4).slice(0, 7)}-01`;
    return { from, to: addDays(next, -1) };
  }
  const from = addDays(date, -mod(dayIndex(date), 14));
  return { from, to: addDays(from, 13) };
}

/** The period that ends on `date`, or null when `date` is not the last day of one. */
export function periodEndingOn(date: string, schedule: Schedule): Period | null {
  const period = periodContaining(date, schedule);
  return period.to === date ? period : null;
}

/** The period after one (a carried balance goes there). */
export const nextPeriod = (period: Period, schedule: Schedule) => periodContaining(addDays(period.to, 1), schedule);

/** Pay by: monthly, the payday of the month after the period; every two weeks, the Friday after it ends. */
export function payByDate(periodTo: string, payouts: Pick<PayoutSettings, 'schedule' | 'payday'>): string {
  if (payouts.schedule === 'biweekly') return addDays(periodTo, 5);
  return `${addDays(periodTo, 1).slice(0, 7)}-${String(payouts.payday).padStart(2, '0')}`;
}

/** "Paid this year": a paid statement whose transfer date (`paidOn`) is in the resort year `year` ("2027"). */
export const paidInYear = (statement: { status: string; paidOn?: string }, year: string) =>
  statement.status === 'paid' && statement.paidOn?.startsWith(`${year}-`) === true;

/* ---------- Totals ---------- */

export type StatementLine = { kind: 'earn' | 'reversal' | 'milestone'; amount: number; createdAt: number };
export type StatementTotals = { commission: number; reversals: number; carriedIn: number; gross: number };

/**
 * Sums lines by kind: earn and milestone lines in the period are commission, reversal lines (negative)
 * are reversals, and lines from before the period (a carried balance) are carried in, whatever their kind.
 */
export function statementTotals(lines: readonly StatementLine[], periodStartAt: number): StatementTotals {
  let commission = 0;
  let reversals = 0;
  let carriedIn = 0;
  for (const line of lines) {
    if (line.createdAt < periodStartAt) carriedIn += line.amount;
    else if (line.kind === 'reversal') reversals += line.amount;
    else commission += line.amount;
  }
  return { commission, reversals, carriedIn, gross: commission + reversals + carriedIn };
}

/**
 * Closed (to pay; ฿0 settles lines that cancel out) or carried: a negative balance always carries as a
 * minus, and a positive one under the minimum payout waits for the next period.
 */
export const closeStatus = (gross: number, minPayout: number): 'closed' | 'carried' =>
  gross < 0 || (gross > 0 && gross < minPayout) ? 'carried' : 'closed';

/**
 * A closed statement whose sales changed after close (a pick change, a reject, a refund) is carried
 * instead of paid when the new total is negative or under the minimum frozen at close (฿0 included:
 * nothing is left to pay).
 */
export const carriesAfterChange = (gross: number, minPayout: number) => gross < 0 || gross < minPayout;

/* ---------- Withholding ---------- */

export const payeeKind = v.union(v.literal('company'), v.literal('individual'), v.literal('nonresident'));
export type PayeeKind = Infer<typeof payeeKind>;

export const withholdingValidator = v.object({
  payee: payeeKind,
  /** null: a Thai individual's 40(2) income is progressive; finance enters the amount. */
  bps: v.union(v.number(), v.null()),
  amount: v.number(),
  form: v.string(),
  /** False until finance confirms an individual's amount. */
  confirmed: v.boolean(),
});
export type Withholding = Infer<typeof withholdingValidator>;

/**
 * Tax withheld on a statement by the payee type's row: a flat rate (company, non-resident) is rounded
 * by shared/money; a Thai individual's progressive rate is the amount finance entered (default ฿0),
 * unconfirmed until they confirm it. Never more than the gross.
 */
export function withholdingFor(
  payee: PayeeKind,
  gross: number,
  rows: PayoutSettings['withholding'],
  entered?: { amount: number; confirmed: boolean },
): Withholding {
  const row = rows.find(item => item.payee === payee);
  const base = Math.max(gross, 0);
  const form = row?.form ?? '';
  if (payee === 'individual' || row?.bps === null || row?.bps === undefined) {
    return { payee, bps: null, amount: Math.min(Math.max(entered?.amount ?? 0, 0), base), form, confirmed: entered?.confirmed ?? false };
  }
  return { payee, bps: row.bps, amount: percentageOf(base, row.bps), form, confirmed: true };
}

export const PAYEE_LABEL: Record<PayeeKind, string> = { company: 'Company', individual: 'Individual', nonresident: 'Non-resident' };

/** “Company · 3%”, “Individual · 40(2)”. */
export function payeeText(withholding: Pick<Withholding, 'payee' | 'bps'>): string {
  return `${PAYEE_LABEL[withholding.payee]} · ${withholding.bps === null ? '40(2)' : `${withholding.bps / 100}%`}`;
}

/* ---------- Pre-pay checks ---------- */

export const CHECK_KEYS = ['approved', 'late', 'method', 'tax', 'withholding', 'changed', 'resort'] as const;
export type CheckKey = (typeof CHECK_KEYS)[number];
export const checkValidator = v.object({
  key: v.union(v.literal('approved'), v.literal('late'), v.literal('method'), v.literal('tax'), v.literal('withholding'), v.literal('changed'), v.literal('resort')),
  ok: v.boolean(),
  detail: v.string(),
});
export type Check = Infer<typeof checkValidator>;

/** What each check makes sure of, as the Payouts tab lists them. */
export const CHECK_TITLES: Record<CheckKey, string> = {
  approved: 'Approved commission',
  late: 'Sales unchanged since close',
  method: 'Bank or PromptPay',
  tax: 'ID number for the 50 ทวิ',
  withholding: 'Withholding by payee type',
  changed: 'Payout details confirmed',
  resort: "Resort's tax ID and branch",
};

/** Payout details changed within this long before paying are confirmed with the partner first. */
export const CHANGED_WINDOW_MS = 7 * DAY_MS;

export const METHOD_LABEL: Record<PayoutMethodKind, string> = { promptpay: 'PromptPay', bank: 'Bank transfer', wise: 'Wise' };

export type CheckInput = {
  /** What would be transferred: payee details are needed only above ฿0. */
  net: number;
  /** Sales on the statement whose credit went back to Review. */
  reviewSales: number;
  /** Lines written after close for sales on the statement (they join it when it is paid). */
  lateLines: number;
  /** Of those, the ones written since the last Check again. */
  uncheckedLines: number;
  method: PayoutMethodKind | null;
  methods: readonly PayoutMethodKind[];
  withholdingOn: boolean;
  issue50: boolean;
  payee: PayeeKind | null;
  hasTaxId: boolean;
  withholding: Withholding | null;
  changedAt: number | null;
  /** When finance last confirmed the partner's changed details for this statement. */
  confirmedAt: number | null;
  now: number;
  resortTaxId: string;
  resortBranch: string;
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** A resort branch: “Head office (00000)” or 5 digits. */
export const resortBranchSet = (branch: string) => branch === 'Head office (00000)' || /^\d{5}$/.test(branch);

/**
 * The pre-pay checks of one statement, in a fixed order. They gate only that partner's row: every row
 * whose checks pass can be paid. Payee checks apply only when money goes out; tax checks only with
 * withholding on; the late-change check only when a sale changed after close.
 */
export function statementChecks(input: CheckInput): Check[] {
  const checks: Check[] = [{
    key: 'approved',
    ok: input.reviewSales === 0,
    detail: input.reviewSales === 0 ? 'Every sale on it is approved' : `${plural(input.reviewSales, 'sale waits', 'sales wait')} in Review`,
  }];
  if (input.lateLines > 0) {
    checks.push({
      key: 'late',
      ok: input.uncheckedLines === 0,
      detail: input.uncheckedLines === 0 ? 'Changes after close are in the total' : 'A sale changed after close — check again',
    });
  }
  if (input.net > 0) {
    const allowed = input.method !== null && input.methods.includes(input.method);
    checks.push({
      key: 'method',
      ok: allowed,
      detail: input.method === null ? 'No payout details yet' : allowed ? METHOD_LABEL[input.method] : `${METHOD_LABEL[input.method]} isn't a payout method you allow`,
    });
    if (input.withholdingOn) {
      const certificate = input.issue50 && (input.withholding?.amount ?? 0) > 0;
      const needsId = input.payee !== 'nonresident' || certificate;
      const taxOk = input.payee !== null && (!needsId || input.hasTaxId);
      checks.push({ key: 'tax', ok: taxOk, detail: input.payee === null ? 'No tax details yet' : taxOk ? 'Tax details on file' : 'ID number missing for the 50 ทวิ' });
      const unconfirmed = input.withholding !== null && !input.withholding.confirmed;
      checks.push({
        key: 'withholding',
        ok: input.payee !== null && !unconfirmed,
        detail: input.payee === null ? 'Payee type unknown' : unconfirmed ? 'Enter the 40(2) amount your accountant confirms' : input.withholding ? payeeText(input.withholding) : PAYEE_LABEL[input.payee],
      });
    }
    const changed = input.changedAt !== null && input.now - input.changedAt < CHANGED_WINDOW_MS && (input.confirmedAt ?? 0) < input.changedAt;
    const days = input.changedAt === null ? 0 : Math.floor((input.now - input.changedAt) / DAY_MS);
    checks.push({
      key: 'changed',
      ok: !changed,
      detail: changed ? `Payout details changed ${days === 0 ? 'today' : `${plural(days, 'day', 'days')} ago`} · confirm with the partner` : 'No recent changes',
    });
  }
  const resortOk = thaiIdValid(input.resortTaxId) && resortBranchSet(input.resortBranch);
  checks.push({ key: 'resort', ok: resortOk, detail: resortOk ? 'Set in Settings' : "Add the resort's tax ID and branch in Settings › Payouts and tax" });
  return checks;
}

export const checksPass = (checks: readonly Check[]) => checks.every(check => check.ok);

/** The reference a bank transfer can carry: `AFF-20270131-somchai`. */
export const statementReference = (periodTo: string, slug: string) => `AFF-${periodTo.replaceAll('-', '')}-${slug}`;

/** Mark paid can be undone for this long. */
export const UNDO_PAID_MS = 10 * 60_000;

/** A 50 ทวิ's running number within the resort calendar year: `2027/0001`. */
export const certificateNumber = (year: string, n: number) => `${year}/${String(n).padStart(4, '0')}`;
