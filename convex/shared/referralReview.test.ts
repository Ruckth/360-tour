import { describe, expect, it } from 'vitest';
import { bulkGroup, reviewGroup, reviewGroups } from './referralReview';

const one = [{ eligible: true }];
const two = [{ eligible: true }, { eligible: true }];

describe('reviewGroups', () => {
	it('lists every reason once, a possible self-invite and two claimants first, whatever order the flags came in', () => {
		expect(reviewGroups({ flags: ['device_limit', 'self_referral'], candidates: two })).toEqual(['self_referral', 'two_claim', 'device_limit']);
		expect(reviewGroups({ flags: ['staff_order'], candidates: two })).toEqual(['two_claim', 'staff']);
		expect(reviewGroups({ flags: [], candidates: one, invite: { eligible: true } })).toEqual(['two_claim']);
		expect(reviewGroups({ flags: ['affiliate_conflict'], candidates: [{ eligible: true }, { eligible: false }] })).toEqual(['two_claim']);
		expect(reviewGroups({ flags: ['affiliate_conflict'], candidates: two })).toEqual(['two_claim']);
		expect(reviewGroups({ flags: ['unknown', 'staff_referral', 'staff_order', 'device_limit'], candidates: one })).toEqual(['staff', 'device_limit']);
		expect(reviewGroups({ flags: ['device_limit', 'referral_claimed_slug'], candidates: one })).toEqual(['referral_claimed_slug', 'device_limit']);
	});

	it('names a row with no flag over the approval limit, or money moved when it moved; money moved joins any flags', () => {
		expect(reviewGroups({ flags: [], candidates: one })).toEqual(['over_limit']);
		expect(reviewGroups({ flags: ['something_new'], candidates: [], invite: null })).toEqual(['over_limit']);
		expect(reviewGroups({ flags: [], candidates: one, moneyMoved: true })).toEqual(['money_moved']);
		expect(reviewGroups({ flags: ['device_limit'], candidates: one, moneyMoved: true })).toEqual(['device_limit', 'money_moved']);
	});

	it('leads with the first reason', () => {
		expect(reviewGroup({ flags: ['device_limit', 'self_referral'], candidates: two })).toBe('self_referral');
		expect(reviewGroup({ flags: [], candidates: one, moneyMoved: true })).toBe('money_moved');
	});
});

describe('bulkGroup', () => {
	it('puts a row in a batch only when it has one reason and no money moved on it', () => {
		expect(bulkGroup({ flags: ['device_limit'], candidates: one })).toBe('device_limit');
		expect(bulkGroup({ flags: ['affiliate_conflict'], candidates: two })).toBe('two_claim');
		expect(bulkGroup({ flags: [], candidates: one })).toBe('over_limit');
		expect(bulkGroup({ flags: ['self_referral'], candidates: [], invite: { eligible: true } })).toBe('self_referral');
		// Two reasons: decided one at a time.
		expect(bulkGroup({ flags: ['self_referral'], candidates: one, invite: { eligible: true } })).toBeNull();
		expect(bulkGroup({ flags: ['device_limit', 'referral_claimed_slug'], candidates: one })).toBeNull();
		// Money moved: never in a batch, with or without a flag.
		expect(bulkGroup({ flags: [], candidates: one, moneyMoved: true })).toBeNull();
		expect(bulkGroup({ flags: ['device_limit'], candidates: one, moneyMoved: true })).toBeNull();
	});
});
