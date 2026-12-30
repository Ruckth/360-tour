// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { REVIEW_WAITING_READ, reviewWaitingCount } from './marketing/private/reviewQueue';
import schema from './schema';
import {
	codeMatches, couponEndsWithin, couponShareableOn, linkMatches, marketingSearchText, staffMaySendCoupon, staffMaySendLink,
} from './shared/marketingShare';
import { googleReviewWriteLink } from './shared/googleReviews';
import { PROGRAMME_DEFAULTS } from './shared/referralProgram';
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

	it('never lets staff send a partner coupon, a partner link or a link carrying a partner coupon', () => {
		const partner = 'affiliate1';
		expect(staffMaySendCoupon({})).toBe(true);
		expect(staffMaySendCoupon({ affiliateId: partner })).toBe(false);
		expect(staffMaySendCoupon({ system: 'invite' })).toBe(false);
		expect(staffMaySendLink({}, null)).toBe(true);
		expect(staffMaySendLink({}, {})).toBe(true);
		expect(staffMaySendLink({ affiliateId: partner }, null)).toBe(false);
		// An ordinary link that opens with a partner's coupon (`?coupon=`) credits that partner.
		expect(staffMaySendLink({}, { affiliateId: partner })).toBe(false);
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
		const driver = await s.coupon('DRIVER10', { affiliateId: s.affiliateId });
		await s.link('songkran', 'Songkran LINE post', s.songkran, { couponId: songkran });
		// An ordinary LINE link that opens with the partner's coupon: sending it would credit the partner.
		await s.link('line-promo', 'LINE promo', s.songkran, { couponId: driver });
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

	it("finds a coupon's live link among its newest links", async () => {
		const s = await setup();
		const summer = await s.coupon('SUMMER10');
		for (let index = 0; index < 20; index++) await s.link(`summer-old-${index}`, 'Old summer post', s.songkran, { couponId: summer, status: 'paused' });
		await s.link('summer', 'Summer LINE post', s.songkran, { couponId: summer });
		const result = await s.viewer.query(api.marketing.touchpoints.shareables, { today: TODAY });
		expect(result.coupons).toMatchObject([{ code: 'SUMMER10', linkSlug: 'summer' }]);
	});

	it('picks the most recently updated live link, hides links to paused partner coupons, and falls back past 100 active links', async () => {
		const s = await setup();
		const coupon = await s.coupon('SPRING10');
		const pausedPartner = await s.coupon('DRIVER-OFF', { affiliateId: s.affiliateId, status: 'paused' });
		await s.link('spring-older', 'Older link updated later', s.songkran, { couponId: coupon, updatedAt: 500 });
		await s.link('spring-newer', 'Newer link updated earlier', s.songkran, { couponId: coupon, updatedAt: 100 });
		await s.link('hidden-partner', 'Paused partner coupon link', s.songkran, { couponId: pausedPartner });

		const small = await s.viewer.query(api.marketing.touchpoints.shareables, { today: TODAY });
		expect(small.coupons).toMatchObject([{ code: 'SPRING10', linkSlug: 'spring-older' }]);
		expect(small.links.map(item => item.slug)).not.toContain('hidden-partner');

		// Fill the 100-link window with partner links created after the coupon's links.
		await s.t.run(async ctx => {
			for (let index = 0; index < 100; index++) {
				await ctx.db.insert('marketingLinks', {
					slug: `partner-${index}`, name: `Partner ${index}`, campaignId: s.partners, affiliateId: s.affiliateId,
					destination: { kind: 'home' }, entry: 'link', status: 'active', opens: 0,
					createdAt: 1000 + index, updatedAt: 1000 + index, updatedByEmail: 'owner@example.com',
				});
			}
		});
		const full = await s.viewer.query(api.marketing.touchpoints.shareables, { today: TODAY });
		expect(full.coupons).toMatchObject([{ code: 'SPRING10', linkSlug: 'spring-older' }]);
		expect(full.links).toEqual([]);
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
		expect(line).toEqual({ referralsToDecide: 2, referralsCapped: false, couponsEnding: 2, couponsCapped: false });
		const overview = await s.owner.query(api.marketing.affiliateOverview.overview, { month: '2027-04' });
		expect(overview.enabled && overview.needsDecision.review).toBe(line.referralsToDecide);
		// One helper for both: past its limit it says there are more.
		expect(await s.t.run(ctx => reviewWaitingCount(ctx))).toEqual({ count: 2, more: false });
		expect(await s.t.run(ctx => reviewWaitingCount(ctx, 1))).toEqual({ count: 1, more: true });

		// Off, the credits still pending manual review (all three here) wait instead.
		vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'false');
		expect(await s.viewer.query(api.marketing.touchpoints.todayLine, { today: TODAY })).toMatchObject({ referralsToDecide: 3 });
		expect(await s.t.run(ctx => reviewWaitingCount(ctx))).toEqual({ count: 3, more: false });
	});

	describe('one "needs a decision" count for Today, the nav and Review tab badges and Overview', () => {
		type Credit = Partial<Doc<'affiliateCredits'>>;
		let seq = 0;
		const credits = (s: Awaited<ReturnType<typeof setup>>, count: number, fields: Credit) => s.t.run(async ctx => {
			for (let index = 0; index < count; index++) {
				seq += 1;
				await ctx.db.insert('affiliateCredits', {
					sourceKey: `booking:${seq}`, snapshot: { capturedAt: 0, candidates: [], flags: [] }, state: 'pending', eligibleNet: 0, approvedNet: 0, eligible: true,
					revision: 1, createdAt: 0, updatedAt: 0, affiliateId: s.affiliateId, ...fields,
				});
			}
		});
		// A programme credit (it has a stage) and one captured while the programme was off (manual review only).
		const staged = (s: Awaited<ReturnType<typeof setup>>, stage: Doc<'affiliateCredits'>['stage'], state: Doc<'affiliateCredits'>['state'] = 'pending') =>
			({ programVersion: 0, stage, state, payee: { kind: 'partner' as const, affiliateId: s.affiliateId } });
		const everywhere = async (s: Awaited<ReturnType<typeof setup>>) => {
			const badge = await s.viewer.query(api.marketing.affiliateOverview.needsDecision, {});
			const today = await s.viewer.query(api.marketing.touchpoints.todayLine, { today: TODAY });
			const overview = await s.owner.query(api.marketing.affiliateOverview.overview, { month: '2027-04' });
			return {
				badge,
				today: { count: today.referralsToDecide, more: today.referralsCapped },
				overview: overview.enabled ? overview.needsDecision.review : null,
			};
		};

		it('with the programme on: credits in Review, "99+" past the cap', async () => {
			const s = await setup();
			// Neither waits for a decision while the programme runs.
			await credits(s, 1, staged(s, 'tracked'));
			await credits(s, 1, staged(s, 'payable', 'approved'));
			await credits(s, REVIEW_WAITING_READ, staged(s, 'review'));
			expect(await everywhere(s)).toEqual({ badge: { count: 99, more: false }, today: { count: 99, more: false }, overview: 99 });
			await credits(s, 1, staged(s, 'review'));
			expect(await everywhere(s)).toEqual({ badge: { count: 99, more: true }, today: { count: 99, more: true }, overview: 99 });
		});

		it('with the programme off: credits pending manual review, "99+" past the cap', async () => {
			vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'false');
			const s = await setup();
			await credits(s, 2, {});
			await credits(s, 1, { state: 'approved' });
			await credits(s, 1, { state: 'rejected' });
			// Overview shows the programme as off, so it has no count.
			expect(await everywhere(s)).toEqual({ badge: { count: 2, more: false }, today: { count: 2, more: false }, overview: null });
			await credits(s, REVIEW_WAITING_READ - 1, {});
			expect(await everywhere(s)).toEqual({ badge: { count: 99, more: true }, today: { count: 99, more: true }, overview: null });

			// Switching the programme on leaves them waiting: they have no stage, and are still counted.
			vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'true');
			expect(await everywhere(s)).toEqual({ badge: { count: 99, more: true }, today: { count: 99, more: true }, overview: 99 });
		});

		it('switched on, a referral captured while off is counted with Review, listed there and decided there', async () => {
			const s = await setup();
			await credits(s, 1, staged(s, 'review'));
			// 40 waiting referrals from before the switch; a decided one and a tracked one stay out.
			await credits(s, 40, { eligible: false });
			await credits(s, 1, { state: 'approved' });
			await credits(s, 1, staged(s, 'tracked'));
			expect((await everywhere(s)).badge).toEqual({ count: 41, more: false });
			const listed = await s.owner.query(api.marketing.referralLedger.list, { stage: 'review' });
			expect(listed.rows).toHaveLength(41);
			expect(listed.rows.filter(row => row.manual)).toHaveLength(40);
			const waiting = listed.rows.find(row => row.manual)!;
			await s.owner.mutation(api.marketing.commands.reviewCredit.reviewCredit, { creditId: waiting._id, decision: 'rejected', reason: 'Guest booked on their own', expectedRevision: waiting.revision });
			expect((await everywhere(s)).badge).toEqual({ count: 40, more: false });
			expect((await s.owner.query(api.marketing.referralLedger.list, { stage: 'review' })).rows).toHaveLength(40);
			// Only Review takes them: the other stages' lists are as before.
			expect((await s.owner.query(api.marketing.referralLedger.list, { stage: 'tracked' })).rows).toHaveLength(1);
		});
	});

	it('reads the newest active coupons for "coupons ending" and says when there were more', async () => {
		const s = await setup();
		await s.t.run(async ctx => {
			for (let index = 0; index < 200; index++) {
				const couponId = await ctx.db.insert('coupons', { code: `OLD${index}`, status: 'active', currentVersion: 1, used: 0, discountGranted: 0, createdAt: 0, updatedAt: 0, updatedByEmail: 'owner@example.com' });
				await ctx.db.insert('couponVersions', { couponId, version: 1, benefit: { kind: 'percent', percent: 1000 }, scope: 'accommodation_and_services', createdAt: 0, createdByEmail: 'owner@example.com' });
			}
		});
		await s.coupon('ENDSTODAY', { rules: { bookTo: TODAY } });
		expect(await s.viewer.query(api.marketing.touchpoints.todayLine, { today: TODAY })).toMatchObject({ couponsEnding: 1, couponsCapped: true });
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

describe("a guest's invite link on the staff profile", () => {
	async function invites() {
		vi.stubEnv('GUEST_INVITES_ENABLED', 'true');
		const s = await setup();
		const now = Date.now();
		const { customerId, inviterId } = await s.t.run(async ctx => {
			const customerId = await ctx.db.insert('customers', {
				name: 'Nicha Wong', email: 'nicha@example.com', emailNormalized: 'nicha@example.com', revision: 0, createdBy: 'owner@example.com', createdAt: now, updatedAt: now,
			});
			const inviterId = await ctx.db.insert('referralInviters', { customerId, code: 'NICHA7K', status: 'active', opens: 0, createdAt: now, updatedAt: now });
			return { customerId, inviterId };
		});
		const linkLive = async () => (await s.owner.query(api.marketing.invites.forCustomer, { customerId }))?.linkLive;
		return { ...s, customerId, inviterId, linkLive };
	}

	it('is live only while the /i/ page opens: invites on, code active, profile not archived', async () => {
		const s = await invites();
		expect(await s.linkLive()).toBe(true);
		expect(await s.t.query(api.marketing.invites.resolve, { code: 'NICHA7K' })).not.toBeNull();

		await s.t.run(ctx => ctx.db.patch(s.inviterId, { status: 'paused' }));
		expect(await s.linkLive()).toBe(false);
		await s.t.run(ctx => ctx.db.patch(s.inviterId, { status: 'active' }));

		await s.t.run(ctx => ctx.db.patch(s.customerId, { archivedAt: Date.now() }));
		expect(await s.linkLive()).toBe(false);
		expect(await s.t.query(api.marketing.invites.resolve, { code: 'NICHA7K' })).toBeNull();
		await s.t.run(ctx => ctx.db.patch(s.customerId, { archivedAt: undefined }));
		expect(await s.linkLive()).toBe(true);

		// The programme switched off (rewards can't be recorded): the page shows nothing.
		vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'false');
		expect(await s.linkLive()).toBe(false);
		vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'true');
	});

	it('is not live while invites are switched off in the programme settings', async () => {
		const s = await invites();
		await s.t.run(ctx => ctx.db.insert('affiliateProgramVersions', {
			version: 1, settings: { ...PROGRAMME_DEFAULTS, invites: { ...PROGRAMME_DEFAULTS.invites, on: false } },
			effectiveAt: 0, effectiveFrom: '2026-01-01', status: 'active', changes: [], money: false, savedAt: 0, savedByEmail: 'owner@example.com',
		}));
		expect(await s.linkLive()).toBe(false);
		expect(await s.t.query(api.marketing.invites.resolve, { code: 'NICHA7K' })).toBeNull();
	});
});
