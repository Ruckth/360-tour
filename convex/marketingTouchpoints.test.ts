// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import schema from './schema';
import { codeMatches, couponEndsWithin, couponShareableOn, linkMatches, marketingSearchText } from './shared/marketingShare';
import { googleReviewWriteLink } from './shared/googleReviews';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
const TODAY = '2027-04-02';
const WRITE = 'https://g.page/r/CTEST/review';
const READ = 'https://maps.app.goo.gl/abc123';

type CouponFields = Partial<Doc<'coupons'>> & { rules?: Partial<Doc<'couponVersions'>> };

async function setup() {
	const t = convexTest(schema, modules);
	const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
	const now = Date.now();
	const ids = await t.run(async ctx => {
		const branchId = await seedTestBranch(ctx);
		// A desk manager with no marketing role, and a marketing viewer with no desk role.
		await ctx.db.insert('staffGrants', { email: 'desk@example.com', tokenIdentifier: 'desk', role: 'manager', branchIds: [branchId], createdAt: now, updatedAt: now, updatedByEmail: 'system:test' });
		await ctx.db.insert('marketingGrants', { email: 'viewer@example.com', tokenIdentifier: 'viewer', role: 'viewer', createdAt: now, updatedAt: now, updatedByEmail: 'owner@example.com' });
		const campaign = (name: string, source: string) => ctx.db.insert('marketingCampaigns', { name, source, medium: 'social', status: 'active', createdAt: now, updatedAt: now, updatedByEmail: 'owner@example.com' });
		const songkran = await campaign('Songkran spa week', 'line');
		const instagram = await campaign('Instagram bio', 'instagram');
		const partners = await campaign('Partners', 'partner');
		const affiliateId = await ctx.db.insert('marketingAffiliates', { name: 'Koh Samui Drivers', slug: 'drivers', campaignId: partners, status: 'active', createdAt: now, updatedAt: now, updatedByEmail: 'owner@example.com' });
		return { songkran, instagram, partners, affiliateId };
	});
	let seq = 0;
	const coupon = (code: string, { rules = {}, ...fields }: CouponFields = {}) => t.run(async ctx => {
		seq += 1;
		const couponId = await ctx.db.insert('coupons', { code, status: 'active', currentVersion: 1, used: 0, discountGranted: 0, createdAt: seq, updatedAt: seq, updatedByEmail: 'owner@example.com', ...fields });
		await ctx.db.insert('couponVersions', { couponId, version: 1, benefit: { kind: 'percent', percent: 1500 }, scope: 'accommodation_and_services', createdAt: seq, createdByEmail: 'owner@example.com', ...rules });
		return couponId;
	});
	const link = (slug: string, name: string, campaignId: Id<'marketingCampaigns'>, fields: Partial<Doc<'marketingLinks'>> = {}) => t.run(ctx => {
		seq += 1;
		return ctx.db.insert('marketingLinks', { slug, name, campaignId, destination: { kind: 'home' }, entry: 'link', status: 'active', opens: 0, createdAt: seq, updatedAt: seq, updatedByEmail: 'owner@example.com', ...fields });
	});
	return {
		t, owner, ...ids, coupon, link,
		desk: t.withIdentity({ emailVerified: true, email: 'desk@example.com', tokenIdentifier: 'desk' }),
		viewer: t.withIdentity({ emailVerified: true, email: 'viewer@example.com', tokenIdentifier: 'viewer' }),
	};
}

beforeEach(() => {
	vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'true');
});
afterEach(() => {
	vi.unstubAllEnvs();
});

describe('shared share rules', () => {
	const live = { status: 'active' as const, used: 0, discountGranted: 0 };
	it('reads a coupon as shareable only while a guest could use it today', () => {
		expect(couponShareableOn(live, {}, TODAY)).toBe(true);
		expect(couponShareableOn({ ...live, status: 'paused' }, {}, TODAY)).toBe(false);
		expect(couponShareableOn({ ...live, system: 'invite' }, {}, TODAY)).toBe(false);
		expect(couponShareableOn(live, { bookTo: '2027-04-01' }, TODAY)).toBe(false);
		expect(couponShareableOn(live, { bookTo: TODAY }, TODAY)).toBe(true);
		expect(couponShareableOn(live, { bookFrom: '2027-04-03' }, TODAY)).toBe(false);
		// Held uses and held discount count, as at checkout.
		expect(couponShareableOn({ ...live, used: 9, held: 1 }, { usageLimit: 10 }, TODAY)).toBe(false);
		expect(couponShareableOn({ ...live, discountGranted: 400, heldDiscount: 100 }, { discountBudget: 500 }, TODAY)).toBe(false);
	});

	it('counts a coupon as ending when its last booking day is within two days', () => {
		expect(couponEndsWithin(live, { bookTo: TODAY }, TODAY)).toBe(true);
		expect(couponEndsWithin(live, { bookTo: '2027-04-04' }, TODAY)).toBe(true);
		expect(couponEndsWithin(live, { bookTo: '2027-04-05' }, TODAY)).toBe(false);
		expect(couponEndsWithin(live, {}, TODAY)).toBe(false);
		expect(couponEndsWithin({ ...live, status: 'paused' }, { bookTo: TODAY }, TODAY)).toBe(false);
	});

	it('matches codes from their start, slugs from their start and names anywhere', () => {
		expect(marketingSearchText(' S ')).toBe('');
		expect(marketingSearchText('  Song   Kran ')).toBe('song kran');
		expect(codeMatches('SONGKRAN15', 'song')).toBe(true);
		expect(codeMatches('SONGKRAN15', 'kran')).toBe(false);
		expect(linkMatches({ slug: 'ig-bio', name: 'Instagram bio' }, '/ig')).toBe(true);
		expect(linkMatches({ slug: 'ig-bio', name: 'Instagram bio' }, 'gram b')).toBe(true);
		expect(linkMatches({ slug: 'ig-bio', name: 'Instagram bio' }, 'bio x')).toBe(false);
	});
});

describe('marketing touchpoints', () => {
	it('lists coupons a guest can use today with their live link, and published links, never partner ones', async () => {
		const s = await setup();
		const songkran = await s.coupon('SONGKRAN15', { rules: { bookTo: '2027-04-16' } });
		await s.coupon('WELCOME500', { rules: { benefit: { kind: 'fixed', amount: 50_000 } } });
		await s.coupon('PAUSED10', { status: 'paused' });
		await s.coupon('EXPIRED20', { rules: { bookTo: '2027-03-31' } });
		await s.coupon('SOLDOUT5', { used: 5, rules: { usageLimit: 5 } });
		await s.coupon('__invite_stay', { system: 'invite' });
		await s.coupon('DRIVER10', { affiliateId: s.affiliateId });
		await s.link('songkran', 'Songkran LINE post', s.songkran, { couponId: songkran });
		await s.link('songkran-old', 'Old Songkran post', s.songkran, { couponId: songkran, status: 'paused' });
		await s.link('ig-bio', 'Instagram bio', s.instagram);
		await s.link('drivers', 'Driver cards', s.partners, { affiliateId: s.affiliateId });

		const result = await s.viewer.query(api.marketing.touchpoints.shareables, { today: TODAY });
		expect(result.coupons).toEqual([
			{ _id: expect.any(String), code: 'WELCOME500', benefit: { kind: 'fixed', amount: 50_000 }, linkSlug: null },
			{ _id: songkran, code: 'SONGKRAN15', benefit: { kind: 'percent', percent: 1500 }, bookTo: '2027-04-16', linkSlug: 'songkran' },
		]);
		expect(result.links).toEqual([
			{ _id: expect.any(String), slug: 'ig-bio', name: 'Instagram bio', campaignName: 'Instagram bio', source: 'instagram', couponCode: null },
			{ _id: expect.any(String), slug: 'songkran', name: 'Songkran LINE post', campaignName: 'Songkran spa week', source: 'line', couponCode: 'SONGKRAN15' },
		]);
		await expect(s.viewer.query(api.marketing.touchpoints.shareables, { today: '2 April' })).rejects.toThrow('YYYY-MM-DD');
	});

	it('needs Marketing access for coupons, links, search and the Today line', async () => {
		const s = await setup();
		for (const caller of [s.t, s.desk]) {
			await expect(caller.query(api.marketing.touchpoints.shareables, { today: TODAY })).rejects.toThrow(/Not (authenticated|authorized)/);
			await expect(caller.query(api.marketing.touchpoints.search, { query: 'song' })).rejects.toThrow(/Not (authenticated|authorized)/);
			await expect(caller.query(api.marketing.touchpoints.todayLine, { today: TODAY })).rejects.toThrow(/Not (authenticated|authorized)/);
		}
	});

	it('finds coupons by code, links by slug or name and campaigns by name, five of each at most', async () => {
		const s = await setup();
		await s.coupon('SONGKRAN15');
		await s.coupon('SONGKRAN-SPA', { status: 'archived' });
		await s.coupon('WELCOME500');
		await s.coupon('__invite_songkran', { system: 'invite' });
		await s.link('songkran', 'LINE rich menu', s.songkran);
		await s.link('ig-bio', 'Songkran story', s.instagram);
		for (let index = 0; index < 7; index++) await s.coupon(`NEWYEAR${index}`);

		const found = await s.owner.query(api.marketing.touchpoints.search, { query: ' Song ' });
		expect(found.coupons.map(coupon => coupon.code)).toEqual(['SONGKRAN-SPA', 'SONGKRAN15']);
		expect(found.coupons[0]).toMatchObject({ status: 'archived' });
		expect(found.links.map(link => link.slug).sort()).toEqual(['ig-bio', 'songkran']);
		expect(found.campaigns).toEqual([{ _id: s.songkran, name: 'Songkran spa week', status: 'active' }]);
		expect((await s.owner.query(api.marketing.touchpoints.search, { query: 'new' })).coupons).toHaveLength(5);
		expect(await s.owner.query(api.marketing.touchpoints.search, { query: 's' })).toEqual({ coupons: [], links: [], campaigns: [] });
	});

	it('counts referrals to decide as Affiliates › Overview does, and coupons ending within two days', async () => {
		const s = await setup();
		await s.coupon('ENDSTODAY', { rules: { bookTo: TODAY } });
		await s.coupon('ENDSSUNDAY', { rules: { bookTo: '2027-04-04' } });
		await s.coupon('ENDSLATER', { rules: { bookTo: '2027-04-05' } });
		await s.coupon('ENDEDYESTERDAY', { rules: { bookTo: '2027-04-01' } });
		await s.coupon('PAUSEDENDING', { status: 'paused', rules: { bookTo: TODAY } });
		const credit = (stage: Doc<'affiliateCredits'>['stage'], key: string) => s.t.run(ctx => ctx.db.insert('affiliateCredits', {
			sourceKey: key, snapshot: { capturedAt: 0, candidates: [], flags: [] }, state: 'pending', eligibleNet: 0, approvedNet: 0, eligible: true,
			revision: 1, createdAt: 0, updatedAt: 0, programVersion: 0, stage, payee: { kind: 'partner', affiliateId: s.affiliateId },
		}));
		await credit('review', 'booking:1');
		await credit('review', 'booking:2');
		await credit('tracked', 'booking:3');

		const line = await s.viewer.query(api.marketing.touchpoints.todayLine, { today: TODAY });
		expect(line).toEqual({ referralsToDecide: 2, referralsCapped: false, couponsEnding: 2 });
		const overview = await s.owner.query(api.marketing.affiliateOverview.overview, { month: '2027-04' });
		expect(overview.enabled && overview.needsDecision.review).toBe(line.referralsToDecide);

		vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'false');
		expect(await s.viewer.query(api.marketing.touchpoints.todayLine, { today: TODAY })).toMatchObject({ referralsToDecide: 0 });
	});

	it('gives desk staff the saved write-review link, whether or not guest pages show reviews', async () => {
		const s = await setup();
		expect(googleReviewWriteLink(undefined)).toBeNull();
		expect(await s.desk.query(api.settings.googleReviews.reviewRequestLink, {})).toBeNull();
		await s.owner.mutation(api.settings.googleReviews.save, { expectedRevision: 0, placeId: '', readUrl: READ, writeUrl: WRITE, showLink: false });
		expect(await s.desk.query(api.settings.googleReviews.reviewRequestLink, {})).toBe(WRITE);
		expect(await s.t.query(api.settings.googleReviews.publicLinks, {})).toBeNull();
		await expect(s.t.query(api.settings.googleReviews.reviewRequestLink, {})).rejects.toThrow('Not authenticated');
		// Marketing access alone opens no desk page.
		await expect(s.viewer.query(api.settings.googleReviews.reviewRequestLink, {})).rejects.toThrow('Not authorized');
	});
});
