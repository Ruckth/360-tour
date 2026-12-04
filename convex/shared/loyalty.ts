import { v, type Infer } from 'convex/values';
import { assertSatang } from './money';

/**
 * Guest loyalty points: pure rules shared by the server and the screens. Points are a count, never
 * money: they are not credit, a voucher or a discount until a redemption is built into Checkout.
 *
 * The owner sets the earn rule (`points` for each whole `perAmount` satang paid, THB only). Nothing
 * earns until the owner turns the programme on, and turning it on never awards points for anything
 * finished before that moment. The balance expires with the commerce
 * `pointsExpiryMonths` term through `pointsExpireOn` (commerce settings), counted from the last
 * earning date, so each new earning keeps the whole balance alive.
 */

export const loyaltyRule = v.object({ points: v.number(), perAmount: v.number() });
export type LoyaltyRule = Infer<typeof loyaltyRule>;

/** Only Thai baht earns: a rate is per satang, and amounts in other currencies are never converted. */
export const LOYALTY_CURRENCY = 'THB';
/** The most points one rule may award per step, and the smallest step (฿1). Keeps a typo from minting millions. */
export const MAX_POINTS_PER_STEP = 1_000;
export const MIN_PER_AMOUNT = 100;

export const pointsEntryKind = v.union(v.literal('earned'), v.literal('reversed'), v.literal('expired'), v.literal('redeemed'));
export type PointsEntryKind = Infer<typeof pointsEntryKind>;

/** A rule is whole positive points per whole positive satang step of at least ฿1. */
export function loyaltyRuleError(rule: LoyaltyRule): string | null {
	if (!Number.isSafeInteger(rule.points) || rule.points < 1 || rule.points > MAX_POINTS_PER_STEP) return `Award 1 to ${MAX_POINTS_PER_STEP} whole points per step.`;
	if (!Number.isSafeInteger(rule.perAmount) || rule.perAmount < MIN_PER_AMOUNT) return 'Set a spend step of at least ฿1.';
	return null;
}

/** Whole points for a net paid THB amount (satang): `points` per complete `perAmount`, rounded down. */
export function pointsFor(amount: number, currency: string, rule: LoyaltyRule): number {
	if (currency !== LOYALTY_CURRENCY) return 0;
	assertSatang(amount);
	if (amount <= 0) return 0;
	return Math.floor(amount / rule.perAmount) * rule.points;
}
