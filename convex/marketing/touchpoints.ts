import { type Infer, v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { marketingQuery } from '../auth/model';
import {
	campaignMatches, codeMatches, couponEndsWithin, couponShareableOn, linkMatches, marketingSearchText, staffMaySendCoupon, staffMaySendLink,
} from '../shared/marketingShare';
import { refuse } from '../shared/refuse';
import { campaignStatus, publishStatus } from './catalogModel';
import { reviewWaitingCount } from './private/reviewQueue';
import { marketingTables } from './tables';

/**
 * Marketing where staff already are: what a chat reply or a To chase row can hand a guest, the
 * sidebar's marketing search, and the Today line. Every read is bounded and needs the marketing
 * `view` permission, like the lists these replace a trip to. Partner coupons, partner links and links
 * carrying a partner's coupon are left out of what staff can send: a guest who books through one would
 * credit that partner.
 */

/** Active coupons and links read for the Insert menu and Copy offer link. */
const SHARE_READ = 100;
/** Links read per coupon (newest first) to find its live short link. */
const COUPON_LINKS_READ = 20;
/** Rows each search source returns. */
const SEARCH_SHOWN = 5;
/** Links and campaigns read per search (the lists' own window). */
const SEARCH_SCAN = 500;
/** Coupons read by code prefix per search, before invite-programme coupons are dropped. */
const SEARCH_CODES = 20;
/** Active coupons read (newest first) for "coupons end in 2 days"; past it the count shows as N+. */
const ENDING_READ = 200;

const isoDate = (value: string) => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) refuse('INVALID_DATE', 'Choose a date as YYYY-MM-DD.');
	return value;
};

/** The coupon's live version, or null while it is being replaced (never thrown: one bad row must not hide the rest). */
async function rulesOf(ctx: QueryCtx, coupon: Doc<'coupons'>) {
	return await ctx.db.query('couponVersions').withIndex('by_coupon_and_version', q =>
		q.eq('couponId', coupon._id).eq('version', coupon.currentVersion)).unique();
}

/** The coupon's own published short link, the newest changed; null when it has none. */
async function liveLinkOf(ctx: QueryCtx, couponId: Id<'coupons'>): Promise<Doc<'marketingLinks'> | null> {
	const links = await ctx.db.query('marketingLinks').withIndex('by_couponId', q => q.eq('couponId', couponId)).order('desc').take(COUPON_LINKS_READ);
	return links.filter(link => link.status === 'active' && !link.affiliateId).sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
}

const shareCoupon = v.object({
	_id: v.id('coupons'),
	code: v.string(),
	benefit: marketingTables.couponVersions.validator.fields.benefit,
	bookTo: v.optional(v.string()),
	/** The coupon's published short link slug, or null to send the code alone. */
	linkSlug: v.union(v.string(), v.null()),
});
const shareLink = v.object({
	_id: v.id('marketingLinks'),
	slug: v.string(),
	name: v.string(),
	campaignName: v.string(),
	/** The campaign's source (`line`, `facebook`…), to put this chat's own channel first. */
	source: v.string(),
	couponCode: v.union(v.string(), v.null()),
});

/** Coupons a guest can use today (with their live link) and published links, newest first. */
export const shareables = marketingQuery({
	permission: 'view',
	args: { today: v.string() },
	returns: v.object({ coupons: v.array(shareCoupon), links: v.array(shareLink) }),
	handler: async (ctx, args) => {
		const today = isoDate(args.today);
		const activeCoupons = await ctx.db.query('coupons').withIndex('by_status', q => q.eq('status', 'active')).order('desc').take(SHARE_READ);
		const coupons: Infer<typeof shareCoupon>[] = [];
		for (const coupon of activeCoupons) {
			if (!staffMaySendCoupon(coupon)) continue;
			const rules = await rulesOf(ctx, coupon);
			if (!rules || !couponShareableOn(coupon, rules, today)) continue;
			const link = await liveLinkOf(ctx, coupon._id);
			coupons.push({ _id: coupon._id, code: coupon.code, benefit: rules.benefit, ...(rules.bookTo ? { bookTo: rules.bookTo } : {}), linkSlug: link?.slug ?? null });
		}
		const activeLinks = await ctx.db.query('marketingLinks').withIndex('by_status', q => q.eq('status', 'active')).order('desc').take(SHARE_READ);
		const campaigns = new Map<Id<'marketingCampaigns'>, Doc<'marketingCampaigns'> | null>();
		const couponRows = new Map<Id<'coupons'>, Doc<'coupons'> | null>();
		const links: Infer<typeof shareLink>[] = [];
		for (const link of activeLinks) {
			if (link.affiliateId) continue;
			let coupon: Doc<'coupons'> | null = null;
			if (link.couponId) {
				if (!couponRows.has(link.couponId)) couponRows.set(link.couponId, await ctx.db.get(link.couponId));
				coupon = couponRows.get(link.couponId) ?? null;
			}
			if (!staffMaySendLink(link, coupon)) continue;
			if (!campaigns.has(link.campaignId)) campaigns.set(link.campaignId, await ctx.db.get(link.campaignId));
			const campaign = campaigns.get(link.campaignId);
			links.push({
				_id: link._id, slug: link.slug, name: link.name, campaignName: campaign?.name ?? '', source: campaign?.source ?? '', couponCode: coupon?.code ?? null,
			});
		}
		return { coupons, links };
	},
});

/**
 * The sidebar's marketing results: coupons by the start of their code, links by slug or name,
 * campaigns by name. Up to five of each; invite-programme coupons never show.
 */
export const search = marketingQuery({
	permission: 'view',
	args: { query: v.string() },
	returns: v.object({
		coupons: v.array(v.object({ _id: v.id('coupons'), code: v.string(), status: publishStatus })),
		links: v.array(v.object({ _id: v.id('marketingLinks'), slug: v.string(), name: v.string(), status: publishStatus })),
		campaigns: v.array(v.object({ _id: v.id('marketingCampaigns'), name: v.string(), status: campaignStatus })),
	}),
	handler: async (ctx, args) => {
		const text = marketingSearchText(args.query);
		if (!text) return { coupons: [], links: [], campaigns: [] };
		const code = text.replace(/\s+/g, '').toUpperCase();
		const coupons = (await ctx.db.query('coupons').withIndex('by_code', q => q.gte('code', code).lt('code', `${code}\uffff`)).take(SEARCH_CODES))
			.filter(coupon => !coupon.system && codeMatches(coupon.code, text))
			.slice(0, SEARCH_SHOWN)
			.map(({ _id, code, status }) => ({ _id, code, status }));
		const links = (await ctx.db.query('marketingLinks').order('desc').take(SEARCH_SCAN))
			.filter(link => linkMatches(link, text))
			.slice(0, SEARCH_SHOWN)
			.map(({ _id, slug, name, status }) => ({ _id, slug, name, status }));
		const campaigns = (await ctx.db.query('marketingCampaigns').order('desc').take(SEARCH_SCAN))
			.filter(campaign => campaignMatches(campaign, text))
			.slice(0, SEARCH_SHOWN)
			.map(({ _id, name, status }) => ({ _id, name, status }));
		return { coupons, links, campaigns };
	},
});

/**
 * Today's marketing line: referrals waiting for a decision (`reviewWaitingCount`, the same count as
 * the Affiliates badges and Overview's "needs a decision"; pending manual review while the programme is
 * off) and shareable coupons
 * whose last booking day is within two days, from the newest active coupons (`couponsCapped` when there
 * were more to read). `today` is the resort date the page shows.
 */
export const todayLine = marketingQuery({
	permission: 'view',
	args: { today: v.string() },
	returns: v.object({ referralsToDecide: v.number(), referralsCapped: v.boolean(), couponsEnding: v.number(), couponsCapped: v.boolean() }),
	handler: async (ctx, args) => {
		const today = isoDate(args.today);
		const review = await reviewWaitingCount(ctx);
		const active = await ctx.db.query('coupons').withIndex('by_status', q => q.eq('status', 'active')).order('desc').take(ENDING_READ + 1);
		let couponsEnding = 0;
		for (const coupon of active.slice(0, ENDING_READ)) {
			if (coupon.system) continue;
			const rules = await rulesOf(ctx, coupon);
			if (rules && couponEndsWithin(coupon, rules, today)) couponsEnding += 1;
		}
		return { referralsToDecide: review.count, referralsCapped: review.more, couponsEnding, couponsCapped: active.length > ENDING_READ };
	},
});
