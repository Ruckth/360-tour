import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { UNLINKED_REVIEW } from '../affiliateCredits';

/** History rows read back to find why a credit is in Review (≤ 200 Review rows × 20 stays well inside a query's reads). */
const RECENT_CHANGES = 20;

/** Whether any referral money line was ever written for the credit (earn, reversal or milestone). */
export async function hasLedgerLines(ctx: QueryCtx, creditId: Id<'affiliateCredits'>) {
  return (await ctx.db.query('referralLedger').withIndex('by_creditId', q => q.eq('creditId', creditId)).first()) !== null;
}

/**
 * Whether money already moved on a credit waiting in Review, so it is decided on its own, never in a batch
 * (an approval or rejection there settles lines, and a batch Undo could not put them back): it holds
 * ledger lines, it completed before (it was on hold or later), or the last time it entered Review was a
 * paid order row moving money between its sale and another. Reopened by Undo keeps the earlier entry.
 */
export async function moneyMoved(ctx: QueryCtx, credit: Doc<'affiliateCredits'>) {
  if (credit.completedAt !== undefined) return true;
  if (await hasLedgerLines(ctx, credit._id)) return true;
  const changes = () => ctx.db.query('affiliateCreditChanges')
    .withIndex('by_creditId_and_revision', q => q.eq('creditId', credit._id))
    .order('desc');
  const latest = await changes().first();
  if (!latest) return false;
  // Most credits enter Review directly, so the newest row usually answers without reading 20.
  const entry = latest.kind === 'created' || latest.kind === 'review_required'
    ? latest
    : (await changes().take(RECENT_CHANGES)).find(change => change.kind === 'created' || change.kind === 'review_required');
  return entry?.kind === 'review_required' && entry.reason === UNLINKED_REVIEW;
}
