import { describe, expect, it } from 'vitest';
import { reviewGroup } from './referralReview';

const one = [{ eligible: true }];
const two = [{ eligible: true }, { eligible: true }];

describe('reviewGroup', () => {
	it('puts a possible self-invite first, then two eligible claimants, then the first flag the row shows', () => {
		expect(reviewGroup({ flags: ['device_limit', 'self_referral'], candidates: two })).toBe('self_referral');
		expect(reviewGroup({ flags: ['staff_order'], candidates: two })).toBe('two_claim');
		expect(reviewGroup({ flags: [], candidates: one, invite: { eligible: true } })).toBe('two_claim');
		expect(reviewGroup({ flags: ['affiliate_conflict'], candidates: [{ eligible: true }, { eligible: false }] })).toBe('two_claim');
		expect(reviewGroup({ flags: ['unknown', 'staff_referral', 'device_limit'], candidates: one })).toBe('staff');
		expect(reviewGroup({ flags: ['staff_order'], candidates: one })).toBe('staff');
		expect(reviewGroup({ flags: ['device_limit', 'referral_claimed_slug'], candidates: one })).toBe('device_limit');
		expect(reviewGroup({ flags: ['referral_claimed_slug'], candidates: one, invite: { eligible: false } })).toBe('referral_claimed_slug');
	});

	it('calls a credit with no flag a check (over the hand-approval limit, or money that moved)', () => {
		expect(reviewGroup({ flags: [], candidates: one })).toBe('check');
		expect(reviewGroup({ flags: ['something_new'], candidates: [], invite: null })).toBe('check');
	});
});
