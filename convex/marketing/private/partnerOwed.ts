import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { paidInYear } from '../../shared/affiliateStatements';
import { closedUnpaidByPartner } from './statementModel';
import { creditLines, payeeTotal } from './ledgerLines';

/**
 * What partners are owed now, whatever month the sale was in: the Overview's "Owed to partners" and top
 * partners, and `partnerBalances` (a top partner's detail), so the two always agree. Bounded reads;
 * `partial` says a total may be short.
 */

/** A partner's lines not on a statement yet. */
const PARTNER_LINES = 200;
/** On-hold credits whose ledger lines are read. */
const LINES_READ = 500;
/** Paid statements read for "paid this year". */
const PAID_READ = 1000;

type Totals = Map<Id<'marketingAffiliates'>, number>;
const add = (totals: Totals, affiliateId: Id<'marketingAffiliates'>, amount: number) =>
  totals.set(affiliateId, (totals.get(affiliateId) ?? 0) + amount);

/**
 * `onHold`: commission still to be earned at release, each on-hold credit's estimate less what the partner
 * already holds on it (a re-approved credit's earlier earn lines). `payable`: approved and not paid yet,
 * the partner's lines on no statement plus statements closed and not paid (gross, before withholding).
 */
export async function partnerOwed(ctx: QueryCtx, partners: readonly Doc<'marketingAffiliates'>[], onHold: readonly Doc<'affiliateCredits'>[]) {
  const owed = { onHold: new Map() as Totals, payable: new Map() as Totals, partial: false };
  await Promise.all(partners.map(async partner => {
    const open = await ctx.db.query('referralLedger')
      .withIndex('by_affiliateId_and_statementId', q => q.eq('affiliateId', partner._id).eq('statementId', undefined))
      .take(PARTNER_LINES + 1);
    if (open.length > PARTNER_LINES) owed.partial = true;
    add(owed.payable, partner._id, open.slice(0, PARTNER_LINES).reduce((total, line) => total + line.amount, 0));
  }));
  const closed = await closedUnpaidByPartner(ctx);
  if (closed.partial) owed.partial = true;
  for (const [affiliateId, amount] of closed.totals) add(owed.payable, affiliateId, amount);
  const holding = onHold.flatMap(credit => (credit.payee?.kind === 'partner' ? [{ credit, payee: credit.payee }] : []));
  if (holding.length > LINES_READ) owed.partial = true;
  await Promise.all(holding.slice(0, LINES_READ).map(async ({ credit, payee }) => {
    add(owed.onHold, payee.affiliateId, (credit.expected ?? 0) - payeeTotal(await creditLines(ctx, credit._id), payee));
  }));
  return owed;
}

/**
 * What paid statements transferred (net) with a transfer date in the resort year `year` ("2027"), per
 * partner: the portal Home's "Paid this year" rule. A period is paid after it ends, so this year's
 * transfers are on periods ending from last year on.
 */
export async function paidInYearByPartner(ctx: QueryCtx, year: string) {
  const rows = await ctx.db.query('affiliateStatements')
    .withIndex('by_status_and_periodTo', q => q.eq('status', 'paid').gte('periodTo', `${Number(year) - 1}-01-01`))
    .take(PAID_READ + 1);
  const totals: Totals = new Map();
  for (const row of rows.slice(0, PAID_READ)) if (paidInYear(row, year)) add(totals, row.affiliateId, row.net);
  return { totals, partial: rows.length > PAID_READ };
}
