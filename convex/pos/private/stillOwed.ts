import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { isCredit } from '../../shared/commerce';
import { sessionShare } from '../../shared/commerce/returns';
import { monthEnd, reportRangeBounds } from '../../shared/marketingReport';
import { projectVoucherMovement } from '../../shared/tenderProjection';
import { resortMidnight } from '../../shared/time';
import { coversBranch } from './creditSpend';
import { grantEnded } from './sessionDesk';
import { stoppedPastEnd, voucherEnded } from './voucherEdits';

type Grant = Doc<'sessionGrants'>;
type Voucher = Doc<'vouchers'>;

/** Read of each kind at most; past it the answer says so and the page writes "at least". */
const HELD = 2_000;
const KEPT = 500;
const MONTH = 1_000;

/** What the paid sessions a package has left are worth: each its own share of the price, as at its use or refund. */
export function grantWorth({ paidShare, total, returnedUnits, usedUnits = [], paidUnits }: Pick<Grant, 'paidShare' | 'total' | 'returnedUnits' | 'usedUnits' | 'paidUnits'>) {
  let worth = 0, left = paidUnits;
  for (let unit = returnedUnits + 1; left > 0 && unit <= total; unit++) {
    if (usedUnits.includes(unit)) continue;
    worth += sessionShare(paidShare, total, unit);
    left--;
  }
  return worth;
}

const part = () => ({ owed: 0, sold: 0, used: 0, givenBack: 0 });

/**
 * What guests paid for and haven't used, at the branches this person works at: vouchers and credit at what they can still
 * pay, sessions at what was paid for them, as of the start of `day`. Goodwill is the resort's gift and stands apart. So
 * does the money a package keeps after its last day (docs/commerce/packages.md): a manager can still refund or extend it.
 *
 * Sold, used and given back are that month's movements in the two ledgers: a voucher's by the same rule as the daily
 * tally of Marketing's report (projectVoucherMovement), a session's by the share each one carries.
 */
export async function stillOwed(ctx: QueryCtx, actor: StaffActor, day: string) {
  const now = resortMidnight(day);
  const vouchers = new Map<Id<'vouchers'>, Voucher | null>(), grants = new Map<Id<'sessionGrants'>, Grant | null>();
  const answer = { vouchers: part(), sessions: { ...part(), count: 0 }, credit: part(), goodwill: { amount: 0, sessions: 0 }, kept: 0, more: false };
  const upTo = <Row>(rows: Row[], most: number) => {
    if (rows.length > most) answer.more = true;
    return rows.slice(0, most);
  };

  // Credit has no last day and sorts first, so what a full page leaves out is what ends last.
  const byStatus = (status: Voucher['status']) => ctx.db.query('vouchers').withIndex('by_status_and_effectiveExpiresAt', q => q.eq('status', status));
  const [active, stopped, ended, running, past] = await Promise.all([
    byStatus('active').take(HELD + 1), byStatus('disabled').order('desc').take(KEPT + 1), byStatus('expired').order('desc').take(KEPT + 1),
    // One past its last day can be paused, or keep its money.
    ctx.db.query('sessionGrants').withIndex('by_expiresAt', q => q.gt('expiresAt', now)).take(HELD + 1),
    ctx.db.query('sessionGrants').withIndex('by_expiresAt', q => q.lte('expiresAt', now)).order('desc').take(HELD + 1),
  ]);
  for (const voucher of [...upTo(active, HELD), ...upTo(stopped, KEPT), ...upTo(ended, KEPT)]) {
    vouchers.set(voucher._id, voucher);
    if (!coversBranch(actor, voucher.branchId)) continue;
    if (voucherEnded(voucher, now) || stoppedPastEnd(voucher, now)) {
      if (voucher.source.kind === 'package' && voucher.terms.preserveExpiredPackageValue) answer.kept += voucher.paidBalance;
      continue;
    }
    answer[isCredit(voucher) ? 'credit' : 'vouchers'].owed += voucher.paidBalance;
    answer.goodwill.amount += voucher.goodwillBalance;
  }
  for (const grant of [...upTo(running, HELD), ...upTo(past, HELD)]) {
    grants.set(grant._id, grant);
    if (!coversBranch(actor, grant.branchId)) continue;
    if (grantEnded(grant, now)) {
      if (grant.terms.preserveExpiredPackageValue) answer.kept += grantWorth(grant);
      continue;
    }
    answer.sessions.owed += grantWorth(grant);
    answer.sessions.count += grant.paidUnits;
    answer.goodwill.sessions += grant.goodwillUnits;
  }

  const { start, end } = reportRangeBounds(`${day.slice(0, 7)}-01`, monthEnd(day));
  const voucherOf = async (id: Id<'vouchers'>) => {
    if (!vouchers.has(id)) vouchers.set(id, await ctx.db.get(id));
    return vouchers.get(id)!;
  };
  const grantOf = async (id: Id<'sessionGrants'>) => {
    if (!grants.has(id)) grants.set(id, await ctx.db.get(id));
    return grants.get(id)!;
  };
  for (const entry of upTo(await ctx.db.query('voucherEntries').withIndex('by_createdAt', q => q.gte('createdAt', start).lt('createdAt', end)).take(MONTH + 1), MONTH)) {
    const voucher = await voucherOf(entry.voucherId);
    const moved = voucher && coversBranch(actor, voucher.branchId) ? projectVoucherMovement(entry, voucher.source.kind) : null;
    if (!moved) continue;
    const into = answer[isCredit(voucher) ? 'credit' : 'vouchers'];
    if (moved.kind === 'issued') into.sold += moved.paid;
    else if (moved.kind === 'redeemed') into.used += moved.paid;
    else if (moved.kind === 'revoked') into.givenBack += moved.paid;
    // Paid with a voucher and refunded, the value is on one again; a return called off gives back nothing after all.
    else if (moved.kind === 'credited') into[entry.sourceKey.startsWith('return-cancel:') ? 'givenBack' : 'used'] -= moved.paid;
  }

  const usesOf = async (kind: Doc<'sessionUses'>['kind']) => {
    const rows = upTo(await ctx.db.query('sessionUses').withIndex('by_kind_and_createdAt', q => q.eq('kind', kind).gte('createdAt', start).lt('createdAt', end)).order('desc').take(MONTH + 1), MONTH);
    const own: { use: Doc<'sessionUses'>; grant: Grant }[] = [];
    for (const use of rows) {
      const grant = await grantOf(use.grantId);
      if (grant && coversBranch(actor, grant.branchId)) own.push({ use, grant });
    }
    return own;
  };
  // An old use without its number is worth the first session's share: they differ by a satang at most.
  const worthOf = (grant: Grant, use: Doc<'sessionUses'> | null) => use?.bucket === 'paid' ? sessionShare(grant.paidShare, grant.total, use.unit ?? 1) : 0;
  for (const { grant } of await usesOf('issue')) answer.sessions.sold += grant.paidShare;
  for (const { use, grant } of await usesOf('use')) answer.sessions.used += worthOf(grant, use);
  // A session given back was not used after all: taken off on the day it came back, as its VAT is.
  for (const { use, grant } of await usesOf('restore')) answer.sessions.used -= worthOf(grant, use.restoresUseId ? await ctx.db.get(use.restoresUseId) : null);
  // Refunds take sessions from the first on. From what is returned now back to the start of the month, newest first.
  const back = [...await usesOf('cancel'), ...await usesOf('cancel_reversed')].sort((a, b) => b.use._creationTime - a.use._creationTime);
  const returned = new Map<Id<'sessionGrants'>, number>();
  for (const { use, grant } of back) {
    const through = returned.get(grant._id) ?? grant.returnedUnits, before = through - (use.before.paid - use.after.paid);
    for (let unit = Math.min(before, through) + 1; unit <= Math.max(before, through); unit++) {
      answer.sessions.givenBack += Math.sign(through - before) * sessionShare(grant.paidShare, grant.total, unit);
    }
    returned.set(grant._id, before);
  }
  return answer;
}
