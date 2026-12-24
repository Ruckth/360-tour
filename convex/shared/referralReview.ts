/**
 * Why a programme credit waits in Affiliates › Review, and which rows may be decided together (owner
 * decision D4: bulk only for rows with the same flag). A row shows every reason it has; only a row with
 * exactly one reason, and no money moved on it, joins a batch of that reason. Pure, so the Review tab and
 * the batch command agree on a row.
 */

/** Credits decided (or undone) in one batch. */
export const REVIEW_BATCH_LIMIT = 50;

export type ReviewGroup =
	| 'self_referral'
	| 'two_claim'
	| 'staff'
	| 'referral_claimed_slug'
	| 'device_limit'
	| 'money_moved'
	| 'over_limit';
/** The reasons a batch can decide: a credit with money moved on it is always decided on its own. */
export type BulkGroup = Exclude<ReviewGroup, 'money_moved'>;

/** The order a row lists its reasons in: a possible self-invite and two claimants first. */
const ORDER: readonly ReviewGroup[] = ['self_referral', 'two_claim', 'staff', 'referral_claimed_slug', 'device_limit', 'money_moved', 'over_limit'];

/** Snapshot flags that name a reason; other flags add none. */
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
	/**
	 * Money already moved on the credit: it holds ledger lines, it completed before (it was on hold or
	 * later), or a paid row moved money between its sale and another (marketing/private/reviewFacts).
	 */
	moneyMoved?: boolean;
};

/**
 * Every reason a row waits, in ORDER and once each: its flags, two or more eligible claimants (partners
 * or the inviting guest), money moved; with none of these, a commission over the hand-approval limit.
 */
export function reviewGroups(credit: ReviewGroupInput): ReviewGroup[] {
	const found = new Set<ReviewGroup>();
	const claimants = credit.candidates.filter(candidate => candidate.eligible).length + (credit.invite?.eligible ? 1 : 0);
	if (claimants > 1) found.add('two_claim');
	for (const flag of credit.flags) {
		const group = FLAG_GROUP[flag];
		if (group) found.add(group);
	}
	if (credit.moneyMoved) found.add('money_moved');
	if (!found.size) found.add('over_limit');
	return ORDER.filter(group => found.has(group));
}

/** The reason a row leads with (its badge colour and preset reasons). */
export function reviewGroup(credit: ReviewGroupInput): ReviewGroup {
	return reviewGroups(credit)[0]!;
}

/** The batch a row may join: only a row with one reason, never one with money moved on it. */
export function bulkGroup(credit: ReviewGroupInput): BulkGroup | null {
	const groups = reviewGroups(credit);
	const only = groups.length === 1 ? groups[0]! : null;
	return only === null || only === 'money_moved' ? null : only;
}
