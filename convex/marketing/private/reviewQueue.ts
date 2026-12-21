import type { QueryCtx } from '../../_generated/server';
import { flags } from '../../lib/env';

/** Referral credits counted for "needs a decision"; past it every place shows "99+". */
export const REVIEW_WAITING_READ = 99;

/**
 * Referral credits waiting for staff to approve or reject (stage `review`): Affiliates › Overview's
 * "N bookings need a decision", the Marketing nav and Review tab badges (`affiliateOverview.needsDecision`)
 * and Today's "N referrals to decide". One reading with one cap for all of them, so the numbers never
 * differ. Zero while the affiliate programme is switched off.
 */
export async function reviewWaitingCount(ctx: QueryCtx, limit = REVIEW_WAITING_READ): Promise<{ count: number; more: boolean }> {
	if (!flags.affiliateProgramme()) return { count: 0, more: false };
	const rows = await ctx.db.query('affiliateCredits').withIndex('by_stage_and_releaseAt', q => q.eq('stage', 'review')).take(limit + 1);
	return { count: Math.min(rows.length, limit), more: rows.length > limit };
}
