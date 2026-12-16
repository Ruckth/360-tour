import { v, type Infer } from 'convex/values';
import { utcMidnightMs } from './dates';

/**
 * Customer value rules: earned tier,
 * lifecycle, stay state and the 0–100 score. Pure: the pos domain reads the records and stores
 * facts in `customerMetrics`; everything that depends on today (stay status, lifecycle, the score)
 * is worked out from those facts when read (`valueToday`, `scoreToday`), so none of it goes stale.
 * Money is integer satang (THB only), dates are resort dates.
 */

export const tierValidator = v.union(v.literal('none'), v.literal('bronze'), v.literal('silver'), v.literal('gold'), v.literal('platinum'));
export type Tier = Infer<typeof tierValidator>;
export type Lifecycle = 'new' | 'active' | 'drifting' | 'lapsed' | 'lost';
/** Where the guest is now: staying (departing today included), arriving today, booked later, or none of these. */
export type StayStatus = 'in_house' | 'arriving' | 'upcoming' | 'none';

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
/** The tier is `min` or higher (used to check who may invite). */
export const tierAtLeast = (tier: Tier, min: Tier) => rank(tier) >= rank(min);

/**
 * One payment's part of the tier basis: what it netted, except that a partly refunded one counts at
 * what was paid. A full refund (or a void) leaves nothing. A receipt applies this to the whole
 * receipt: if any of it is still paid, every share credited from it counts at what was paid.
 */
export const tierBasis = (paid: number, net: number) => (net > 0 && net < paid ? paid : Math.max(0, net));

/**
 * An earned tier: when it was last promoted (`tierAt`) and the tier held before that promotion
 * (`tierBefore`, the clawback floor), with the floor's own promotion time and floor (`floorAt`,
 * `floorBefore`) so a clawback to the floor can itself still be clawed back inside its window.
 */
export type EarnedTier = { tier: Tier; tierAt?: number; tierBefore?: Tier; floorAt?: number; floorBefore?: Tier };

/**
 * The earned tier after a recompute: the highest tier the tier basis has reached. Within 30 days of a
 * promotion, if the basis falls below that tier (a void, a full refund, a link or payer correction),
 * the tier returns to what the basis supports, never below the tier held before that promotion.
 * `canLower: false` (a partial recompute, whose basis may be cut short) never lowers it.
 */
export function nextTier(held: EarnedTier, basis: number, now: number, canLower = true): EarnedTier {
	const supported = tierForSpend(basis);
	if (rank(supported) > rank(held.tier)) return { tier: supported, tierAt: now, tierBefore: held.tier, floorAt: held.tierAt, floorBefore: held.tierBefore };
	if (canLower && rank(supported) < rank(held.tier) && held.tierAt !== undefined && now - held.tierAt <= CLAWBACK_MS) {
		const floor = held.tierBefore ?? 'none';
		if (rank(supported) > rank(floor)) return { tier: supported, tierAt: held.tierAt, tierBefore: floor, floorAt: held.floorAt, floorBefore: held.floorBefore };
		// Back to the floor with the floor's own promotion time, and on down while each step is still inside its window.
		return nextTier({ tier: floor, tierAt: held.floorAt, tierBefore: held.floorBefore }, basis, now, canLower);
	}
	return held;
}

/**
 * A merge keeps the higher earned tier. When the merged customer's higher tier can still be taken
 * back, its floor becomes the higher of the kept customer's own tier and the merged one's floor, so
 * a clawback never drops the kept customer below what they had earned themselves.
 */
export function mergeTiers(kept: EarnedTier, merged: EarnedTier): EarnedTier {
	// Equal tiers: keep the stronger protection, the expired window (no promotion time) or the older promotion.
	if (rank(merged.tier) === rank(kept.tier)) return kept.tierAt === undefined || (merged.tierAt !== undefined && kept.tierAt <= merged.tierAt) ? kept : merged;
	if (rank(merged.tier) < rank(kept.tier)) return kept;
	return rank(kept.tier) > rank(merged.tierBefore ?? 'none')
		? { tier: merged.tier, tierAt: merged.tierAt, tierBefore: kept.tier, floorAt: kept.tierAt, floorBefore: kept.tierBefore }
		: merged;
}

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

type StayFields = { status: 'pending' | 'confirmed' | 'cancelled' | 'completed'; stayStatus?: 'checked_in' | 'checked_out'; checkIn: string; checkOut: string };

/**
 * Whether a stay has started (attendance recorded, or its check-in is today or earlier). Its money
 * counts toward the tier only then: a prepayment months ahead doesn't confer a tier.
 */
export const stayStarted = (stay: { stayStatus?: string; checkIn: string }, today: string) => Boolean(stay.stayStatus) || stay.checkIn <= today;

/**
 * One linked stay on `today`. Recorded attendance comes first: a checked-in stay is in house until
 * its check-out is recorded, even past its check-out date. Otherwise the booked dates decide, and a
 * stay checking out today is still in house. Cancelled stays and unconfirmed holds don't count (`ignored`).
 */
export function stayState(stay: StayFields, today: string): 'ignored' | 'completed' | StayStatus {
	if (stay.status === 'cancelled') return 'ignored';
	if (stay.stayStatus === 'checked_out') return 'completed';
	if (stay.stayStatus === 'checked_in') return 'in_house';
	if (stay.status === 'pending') return 'ignored';
	if (stay.checkOut < today) return 'completed';
	if (stay.checkIn === today) return 'arriving';
	return stay.checkIn < today ? 'in_house' : 'upcoming';
}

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

/** The stored facts read-time values are worked out from (a `customerMetrics` row). */
export type ValueFacts = {
	stays: number; lastStay?: string; lastActivity?: string; visitDays: number; spend: number;
	/** The stay in house or next booked when the row was computed, and whether it was checked in. */
	heldIn?: string; heldOut?: string; checkedIn: boolean;
	/** The next check-in that hadn't arrived when computed (a same-day transfer's second stay included). */
	nextIn?: string;
	coveredRevenue: number; serviceCost: number;
};

/**
 * Today's view of the stored facts: where the held stay is now (a stay that ended since the row was
 * computed counts as completed), the last visit (stay or paid non-stay activity) and the lifecycle.
 */
export function valueToday(facts: ValueFacts, today: string) {
	const { heldIn, heldOut, checkedIn } = facts;
	const ended = heldIn !== undefined && heldOut !== undefined && !checkedIn && heldOut < today;
	const held: StayStatus = heldIn === undefined || heldOut === undefined || ended ? 'none'
		: checkedIn ? 'in_house' : heldIn === today ? 'arriving' : heldIn < today ? 'in_house' : 'upcoming';
	// Departing today stays first; otherwise a stay checking in today (a same-day transfer) is arriving.
	const stayStatus: StayStatus = held !== 'in_house' && facts.nextIn === today ? 'arriving' : held;
	const lastStay = ended && (!facts.lastStay || heldOut > facts.lastStay) ? heldOut : facts.lastStay;
	const lastVisit = [lastStay, facts.lastActivity].filter((date): date is string => date !== undefined).sort().pop();
	return {
		stayStatus, stays: facts.stays + (ended ? 1 : 0), lastStay, lastVisit,
		/** In house: the check-out date; arriving or upcoming: the check-in. */
		stayDate: stayStatus === 'none' ? undefined : stayStatus === 'in_house' ? heldOut : stayStatus === 'arriving' ? today : heldIn,
		lifecycle: lifecycleFor(lastVisit, stayStatus !== 'none', today),
	};
}

/** The score and its parts on `today` (finance only). */
export function scoreToday(facts: ValueFacts, today: string) {
	const now = valueToday(facts, today);
	const booked = now.stayStatus !== 'none';
	const marginBps = facts.coveredRevenue > 0 ? Math.round((facts.coveredRevenue - facts.serviceCost) * 10_000 / facts.coveredRevenue) : undefined;
	const marginCoverageBps = facts.spend > 0 ? Math.min(10_000, Math.round(facts.coveredRevenue * 10_000 / facts.spend)) : 0;
	const revenue = revenueScore(facts.spend);
	const retention = retentionScore({ daysSinceVisit: now.lastVisit ? daysBetween(now.lastVisit, today) : null, booked, stays: now.stays, visitDays: facts.visitDays });
	const margin = marginBps === undefined ? undefined : marginScore(marginBps);
	return {
		score: valueScore({ spend: facts.spend, stays: now.stays, booked, revenue, retention, margin, marginCoverageBps }),
		revenue, retention, margin, marginBps, marginCoverageBps,
	};
}

/** The last day a held stay keeps its guest in house (checked in: until check-out is recorded). For the In house view's index. */
export const UNTIL_CHECKED_OUT = '9999-12-31';
