import { v, type Infer } from 'convex/values';
import { addDays, utcMidnightMs } from './dates';

/**
 * Customer value rules (docs/plans/customer-pages/metrics.md, README "Decided"): earned tier,
 * lifecycle, stay state and the 0–100 score. Pure: the pos domain reads the records and stores
 * the result in `customerMetrics`. Money is integer satang (THB only), dates are resort dates.
 */

export const tierValidator = v.union(v.literal('none'), v.literal('bronze'), v.literal('silver'), v.literal('gold'), v.literal('platinum'));
export type Tier = Infer<typeof tierValidator>;
export const lifecycleValidator = v.union(v.literal('new'), v.literal('active'), v.literal('drifting'), v.literal('lapsed'), v.literal('lost'));
export type Lifecycle = Infer<typeof lifecycleValidator>;
/** Where the guest is now: staying (departing today included), arriving today, booked later, or none of these. */
export const stayStatusValidator = v.union(v.literal('in_house'), v.literal('arriving'), v.literal('upcoming'), v.literal('none'));
export type StayStatus = Infer<typeof stayStatusValidator>;

const TIERS: readonly Tier[] = ['none', 'bronze', 'silver', 'gold', 'platinum'];
/** Lifetime net spend (satang) where each tier starts: Silver ฿25k, Gold ฿75k (VIP), Platinum ฿200k. */
export const TIER_FROM = { silver: 2_500_000, gold: 7_500_000, platinum: 20_000_000 } as const;
/** A promotion can be taken back only this long after it happened (a void or refund of the money behind it). */
export const CLAWBACK_MS = 30 * 86_400_000;

const rank = (tier: Tier) => TIERS.indexOf(tier);

export function tierForSpend(spend: number): Tier {
	if (spend >= TIER_FROM.platinum) return 'platinum';
	if (spend >= TIER_FROM.gold) return 'gold';
	if (spend >= TIER_FROM.silver) return 'silver';
	return spend > 0 ? 'bronze' : 'none';
}

export const isVip = (tier: Tier) => rank(tier) >= rank('gold');

export type EarnedTier = { tier: Tier; tierAt?: number; tierBefore?: Tier };

/**
 * The earned tier after a recompute. It rises with spend and never falls, except within 30 days of
 * a promotion: if voids or refunds take spend back below the new tier in that window, the tier
 * returns to what spend supports, never below the tier held before that promotion.
 */
export function nextTier(held: EarnedTier, spend: number, now: number): EarnedTier {
	const supported = tierForSpend(spend);
	if (rank(supported) > rank(held.tier)) return { tier: supported, tierAt: now, tierBefore: held.tier };
	if (rank(supported) < rank(held.tier) && held.tierAt !== undefined && now - held.tierAt <= CLAWBACK_MS) {
		const floor = held.tierBefore ?? 'none';
		return rank(supported) > rank(floor) ? { tier: supported, tierAt: held.tierAt, tierBefore: floor } : { tier: floor };
	}
	return held;
}

/** The higher of two earned tiers (a merge keeps the kept customer's and the merged one's best). */
export const higherTier = (a: EarnedTier, b: EarnedTier) => (rank(b.tier) > rank(a.tier) ? b : a);

export function daysBetween(from: string, to: string) {
	return Math.round((utcMidnightMs(to) - utcMidnightMs(from)) / 86_400_000);
}

/** Lifecycle from the last completed stay or paid visit, for once-a-year resort guests. */
export function lifecycleFor(lastVisit: string | undefined, booked: boolean, today: string): Lifecycle {
	if (!lastVisit) return 'new';
	if (booked) return 'active';
	const days = daysBetween(lastVisit, today);
	return days <= 180 ? 'active' : days <= 365 ? 'drifting' : days <= 730 ? 'lapsed' : 'lost';
}

/** The days after `lastVisit` on which its lifecycle changes, for the nightly refresh. */
export const lifecycleChanges = (lastVisit: string) => [181, 366, 731].map(days => addDays(lastVisit, days));

type StayFields = { status: 'pending' | 'confirmed' | 'cancelled' | 'completed'; stayStatus?: 'checked_in' | 'checked_out'; checkIn: string; checkOut: string };

/**
 * One linked stay on `today`. Recorded check-in and check-out come first, then the booked dates.
 * Cancelled stays and unconfirmed holds don't count (`ignored`). A stay checking out today is still in house.
 */
export function stayState(stay: StayFields, today: string): 'ignored' | 'completed' | StayStatus {
	if (stay.status === 'cancelled') return 'ignored';
	if (stay.stayStatus === 'checked_out') return 'completed';
	if (stay.stayStatus === 'checked_in') return stay.checkOut < today ? 'completed' : 'in_house';
	if (stay.status === 'pending') return 'ignored';
	if (stay.checkOut < today) return 'completed';
	if (stay.checkIn === today) return 'arriving';
	return stay.checkIn < today ? 'in_house' : 'upcoming';
}

/** The next days on which a stay's state can change by date alone (arrival, the day after, after check-out). */
export const stayChanges = (stay: Pick<StayFields, 'checkIn' | 'checkOut'>) => [stay.checkIn, addDays(stay.checkIn), addDays(stay.checkOut)];

/** Score weights (percent). Referrals drop out until referrals are recorded; Margin scales with its coverage. */
export const SCORE_WEIGHTS = { revenue: 35, retention: 30, margin: 20, referrals: 15 } as const;
/** Fixed anchors: Revenue reaches 100 at ฿300k (log scale from ฿15k). Referrals would cap at ฿200k once recorded. */
const REVENUE_SCALE = 1_500_000;
export const REVENUE_CAP = 30_000_000;

const clamp = (value: number) => Math.min(100, Math.max(0, Math.round(value)));

export function revenueScore(spend: number) {
	return clamp(100 * Math.log(1 + Math.max(0, spend) / REVENUE_SCALE) / Math.log(1 + REVENUE_CAP / REVENUE_SCALE));
}

/** Gross margin (basis points) across a resort's 20%–80% band. */
export function marginScore(marginBps: number) {
	return clamp(100 * (marginBps - 2_000) / 6_000);
}

/**
 * Retention: recency (0–40), repeat stays or paid visit days (0–35), a booked stay (0–15). Reviews
 * aren't linked to customers yet, so the 90 available points are scaled to 100.
 */
export function retentionScore(input: { daysSinceVisit: number | null; booked: boolean; stays: number; visitDays: number }) {
	const { daysSinceVisit: d, booked, stays, visitDays } = input;
	const recency = d === null ? (booked ? 25 : 0)
		: booked || d <= 180 ? 40 : d <= 365 ? Math.round(40 - 20 * (d - 180) / 185) : d <= 730 ? Math.round(20 - 15 * (d - 365) / 365) : 0;
	const repeat = stays > 0 ? Math.min(35, Math.round(35 * Math.log(1 + stays) / Math.log(5))) : Math.min(20, Math.round(20 * Math.log(1 + visitDays) / Math.log(6)));
	return clamp((recency + repeat + (booked ? 15 : 0)) * 100 / 90);
}

/**
 * The 0–100 score: weighted Revenue, Retention and Margin, re-weighted over the components that have
 * data. Margin counts in proportion to the revenue it covers (services only). Null: nothing to score yet.
 */
export function valueScore(input: { spend: number; stays: number; booked: boolean; revenue: number; retention: number; margin?: number; marginCoverageBps: number }) {
	if (input.spend <= 0 && input.stays === 0 && !input.booked) return undefined;
	const marginWeight = input.margin === undefined ? 0 : SCORE_WEIGHTS.margin * input.marginCoverageBps / 10_000;
	const total = SCORE_WEIGHTS.revenue * input.revenue + SCORE_WEIGHTS.retention * input.retention + marginWeight * (input.margin ?? 0);
	return clamp(total / (SCORE_WEIGHTS.revenue + SCORE_WEIGHTS.retention + marginWeight));
}
