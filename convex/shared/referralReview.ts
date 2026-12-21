/**
 * Review groups for programme credits waiting in Affiliates › Review: the one flag a row shows, which is
 * also the group that may be decided together (owner decision D4: bulk only for rows with the same flag).
 * Pure, so the Review tab and the batch command agree on a row's group.
 */

/** Credits decided (or undone) in one batch. */
export const REVIEW_BATCH_LIMIT = 50;

export type ReviewGroup = 'self_referral' | 'two_claim' | 'staff' | 'referral_claimed_slug' | 'device_limit' | 'check';

/** Snapshot flags that name a group, mapped to it; other flags fall through to the next. */
const FLAG_GROUP: Record<string, ReviewGroup> = {
	affiliate_conflict: 'two_claim',
	self_referral: 'self_referral',
	staff_order: 'staff',
	staff_referral: 'staff',
	referral_claimed_slug: 'referral_claimed_slug',
	device_limit: 'device_limit',
};

export type ReviewGroupInput = {
	flags: readonly string[];
	candidates: readonly { eligible: boolean }[];
	invite?: { eligible: boolean } | null;
};

/**
 * A possible self-invite first; then two or more eligible claimants (partners or the inviting guest);
 * then the first flag the row shows; else `check` (a commission over the hand-approval limit, or a sale
 * whose money moved).
 */
export function reviewGroup(credit: ReviewGroupInput): ReviewGroup {
	if (credit.flags.includes('self_referral')) return 'self_referral';
	const claimants = credit.candidates.filter(candidate => candidate.eligible).length + (credit.invite?.eligible ? 1 : 0);
	if (claimants > 1) return 'two_claim';
	for (const flag of credit.flags) {
		const group = FLAG_GROUP[flag];
		if (group) return group;
	}
	return 'check';
}
