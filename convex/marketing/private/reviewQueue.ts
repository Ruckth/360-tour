import type { QueryCtx } from '../../_generated/server';
import { flags } from '../../lib/env';

/** Referral credits counted for "needs a decision"; past it every place shows "99+". */
export const REVIEW_WAITING_READ = 99;

/**
 * Referral credits waiting for staff to approve or reject: with the affiliate programme on, credits in
 * stage `review`; off, credits still pending manual review (state `pending`). Affiliates › Overview's
 * "N bookings need a decision", the Marketing nav and Review tab badges (`affiliateOverview.needsDecision`)
 * and Today's "N referrals to decide" all read it, with one cap, so the numbers never differ.
 */
export async function reviewWaitingCount(ctx: QueryCtx, limit = REVIEW_WAITING_READ): Promise<{ count: number; more: boolean }> {
	const rows = flags.affiliateProgramme()
		? await ctx.db.query('affiliateCredits').withIndex('by_stage_and_releaseAt', q => q.eq('stage', 'review')).take(limit + 1)
		: await ctx.db.query('affiliateCredits').withIndex('by_state', q => q.eq('state', 'pending')).take(limit + 1);
	return { count: Math.min(rows.length, limit), more: rows.length > limit };
}
