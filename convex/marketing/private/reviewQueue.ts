import type { QueryCtx } from '../../_generated/server';
import { flags } from '../../lib/env';

/** Referral credits counted for "needs a decision"; past it every place shows "99+". */
export const REVIEW_WAITING_READ = 99;

/**
 * Pending credits with no lifecycle stage: captured while the affiliate programme was off, so only a
 * person decides them, whether the programme is on now or not. Newest first.
 */
export function manualReviewCredits(ctx: QueryCtx, take: number) {
	return ctx.db.query('affiliateCredits').withIndex('by_state_and_stage', q => q.eq('state', 'pending').eq('stage', undefined)).order('desc').take(take);
}

/**
 * Referral credits waiting for staff to approve or reject: with the affiliate programme on, credits in
 * stage `review` and the manual ones above; off, credits still pending (state `pending`). Affiliates ›
 * Overview's "N bookings need a decision", the Marketing nav and Review tab badges
 * (`affiliateOverview.needsDecision`) and Today's "N referrals to decide" all read it, with one cap, so
 * the numbers never differ.
 */
export async function reviewWaitingCount(ctx: QueryCtx, limit = REVIEW_WAITING_READ): Promise<{ count: number; more: boolean }> {
	let found: number;
	if (flags.affiliateProgramme()) {
		const inReview = (await ctx.db.query('affiliateCredits').withIndex('by_stage_and_releaseAt', q => q.eq('stage', 'review')).take(limit + 1)).length;
		found = inReview > limit ? inReview : inReview + (await manualReviewCredits(ctx, limit + 1 - inReview)).length;
	} else found = (await ctx.db.query('affiliateCredits').withIndex('by_state', q => q.eq('state', 'pending')).take(limit + 1)).length;
	return { count: Math.min(found, limit), more: found > limit };
}
