import { ConvexError, v, type ObjectType } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import { type MutationCtx, type QueryCtx } from '../auth/model';
import { isIsoDate, nightsBetween } from '../shared/dates';
import { resortTodayIso } from '../shared/time';
import { validateMarketingSlug } from '../shared/marketingSlugs';
import { MAX_QUOTE_SUBTOTAL, evaluateOffer, normalizeCouponCode, type CouponRules, type OfferResult, type QuoteLine } from '../shared/offers';
import { evaluateRangeCoupon } from '../shared/stayRange';
import { readBranch } from '../branches/model';
import type { CouponRow, LinkRow, SlugCheck } from '../shared/marketingTypes';
import { couponItemKind, MAX_COUPON_BRANCHES, normalizeCouponTargets, type CouponTargetProblem } from '../shared/guestCouponScope';
import { refuse } from '../shared/refuse';
import { appendRecordHistory } from '../audit/model';
import type { RecordOrigin } from '../shared/staffTasks';
import { resolveCouponCode } from './inviteCoupons';

/** What a read needs: plain database reads, so an Ask AI dry run (read-only) can use it too. */
export type Reader = Pick<QueryCtx, 'db'>;

export const publishStatus = v.union(v.literal('draft'), v.literal('active'), v.literal('paused'), v.literal('archived'));

export const campaignStatus = v.union(publishStatus, v.literal('ended'));

export const destination = v.union(
	v.object({ kind: v.literal('home') }),
	v.object({ kind: v.literal('booking'), propertySlug: v.optional(v.string()) }),
	v.object({ kind: v.literal('villa'), propertySlug: v.string() }),
	v.object({ kind: v.literal('experiences') }),
	v.object({ kind: v.literal('chat') }),
	v.object({ kind: v.literal('services') })
);

export const benefit = v.union(
	v.object({ kind: v.literal('percent'), percent: v.number() }),
	v.object({ kind: v.literal('fixed'), amount: v.number() })
);

export const couponRules = {
	benefit,
	scope: v.union(v.literal('accommodation'), v.literal('services'), v.literal('accommodation_and_services')),
	eligibleKinds: v.optional(v.array(couponItemKind)),
	branchIds: v.optional(v.array(v.id('branches'))),
	propertySlugs: v.optional(v.array(v.string())),
	bookFrom: v.optional(v.string()),
	bookTo: v.optional(v.string()),
	stayFrom: v.optional(v.string()),
	stayTo: v.optional(v.string()),
	minNights: v.optional(v.number()),
	minEligibleSubtotal: v.optional(v.number()),
	maxSaving: v.optional(v.number()),
	usageLimit: v.optional(v.number()),
	discountBudget: v.optional(v.number()),
	terms: v.optional(v.string())
};

export const quoteArgs = {
	code: v.string(),
	propertySlug: v.string(),
	checkIn: v.string(),
	checkOut: v.string(),
	services: v.optional(v.array(v.object({ label: v.string(), amount: v.number() })))
};

export type RuleFields = Pick<Doc<'couponVersions'>, keyof typeof couponRules>;

export type QuoteArgs = ObjectType<typeof quoteArgs>;
type TestQuoteArgs = Pick<QuoteArgs, 'code' | 'services'> & Partial<Omit<QuoteArgs, 'code' | 'services'>>;

export function validatedCouponCode(raw: string) {
	const code = normalizeCouponCode(raw);
	if (!/^[A-Z0-9-]{3,32}$/.test(code)) throw new ConvexError({ code: 'invalid_coupon_code', message: 'Invalid coupon code. Use 3 to 32 letters, numbers or hyphens.' });
	return code;
}

export async function getOrThrow<Table extends 'marketingCampaigns' | 'marketingLinks' | 'coupons'>(ctx: Reader, table: Table, id: Id<Table>): Promise<Doc<Table>> {
	const row = await ctx.db.get(id);
	// Friend-offer system coupons belong to the invite programme; staff never edit, publish or link them.
	if (!row || ('system' in row && row.system)) {
		const label = { marketingCampaigns: 'Campaign', marketingLinks: 'Link', coupons: 'Coupon' }[table];
		throw new ConvexError({ code: `${label.toLowerCase()}_not_found`, message: `${label} not found. Refresh and choose an existing ${label.toLowerCase()}.` });
	}
	return row;
}

export function auditFields(admin: { email: string }) {
	return { updatedAt: Date.now(), updatedByEmail: admin.email };
}

export function canonical(value: unknown): string {
	return JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
		? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
}

export async function readable(ctx: MutationCtx, key: string, value: unknown): Promise<[string, unknown]> {
	if (key === 'campaignId') return ['campaign', value ? (await ctx.db.get(value as Id<'marketingCampaigns'>))?.name ?? null : null];
	if (key === 'couponId') return ['coupon', value ? (await ctx.db.get(value as Id<'coupons'>))?.code ?? null : null];
	return [key, value ?? null];
}

/** Records the fields that changed. Returns false when nothing did (and nothing was recorded). */
export async function recordChanges(ctx: MutationCtx, entityType: string, entityId: string, actor: string,
	before: Record<string, unknown> | null, after: Record<string, unknown>, kind = 'updated', origin?: RecordOrigin): Promise<boolean> {
	const keys = Object.keys(after).filter(key => !before || canonical(before[key]) !== canonical(after[key]));
	if (!keys.length) return false;
	const values = async (fields: Record<string, unknown>) => Object.fromEntries(await Promise.all(keys.map(key => readable(ctx, key, fields[key]))));
	await appendRecordHistory(ctx, { entityType, entityId, actor, kind: before ? kind : 'created',
		...(before ? { before: await values(before) } : {}), after: await values(after), ...(origin ? { origin } : {}) });
	return true;
}

export function validateRange(from?: string, to?: string) {
	if ((from !== undefined && !isIsoDate(from)) || (to !== undefined && !isIsoDate(to)) || (from && to && from > to)) {
		throw new ConvexError({ code: 'invalid_date_range', message: 'Invalid date range. Use valid dates with the end on or after the start.' });
	}
}

const TARGET_MESSAGES: Record<CouponTargetProblem, string> = {
	no_items: 'Choose at least one kind of item the coupon covers.',
	items_without_scope: 'A stays-only coupon covers no items. Choose Spa or Both to pick the items it covers.',
	branches_with_stays: 'Branch limits are for coupons without stays. Limit stays by villa instead.',
	too_many_branches: `Choose at most ${MAX_COUPON_BRANCHES} branches, or leave the coupon open to every branch.`,
};

/** The rules with item kinds and branches as they are stored (guestCouponScope.normalizeCouponTargets). */
export function normalizeRuleTargets<T extends RuleFields>(rules: T): T {
	const result = normalizeCouponTargets(rules);
	if (!result.ok) throw new ConvexError({ code: 'invalid_coupon_targets', message: TARGET_MESSAGES[result.problem] });
	const stored: RuleFields = { ...rules };
	delete stored.eligibleKinds;
	delete stored.branchIds;
	if (result.eligibleKinds) stored.eligibleKinds = result.eligibleKinds;
	if (result.branchIds) stored.branchIds = result.branchIds as Id<'branches'>[];
	return stored as T;
}

/** The version as change history shows it: branch names instead of ids (at most MAX_COUPON_BRANCHES reads). */
export async function versionHistory(ctx: QueryCtx, rules: RuleFields): Promise<Record<string, unknown>> {
	const { branchIds, ...rest } = rules;
	if (!branchIds?.length) return rest;
	const names = await Promise.all(branchIds.map(async id => (await readBranch(ctx, id))?.name ?? 'Closed branch'));
	return { ...rest, branches: names };
}

export function validateRules(rules: RuleFields) {
	const targets = normalizeCouponTargets(rules);
	if (!targets.ok) throw new ConvexError({ code: 'invalid_coupon_targets', message: TARGET_MESSAGES[targets.problem] });
	const value = rules.benefit.kind === 'percent' ? rules.benefit.percent : rules.benefit.amount;
	if (!Number.isSafeInteger(value) || value <= 0 || (rules.benefit.kind === 'percent' && (value < 100 || value > 10000))) {
		throw new ConvexError({ code: 'invalid_coupon_benefit', message: 'Invalid coupon benefit. Enter a positive amount or a percentage from 1 to 100.' });
	}
	validateRange(rules.bookFrom, rules.bookTo);
	validateRange(rules.stayFrom, rules.stayTo);
	for (const value of [rules.minNights, rules.minEligibleSubtotal, rules.maxSaving, rules.usageLimit, rules.discountBudget]) {
		if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0)) throw new ConvexError({ code: 'invalid_coupon_limits', message: 'Limits must be positive integers. Leave a limit empty if it does not apply.' });
	}
}

export async function validateRuleProperties(ctx: QueryCtx, { propertySlugs, branchIds }: Pick<RuleFields, 'propertySlugs' | 'branchIds'>, keptBranchIds: readonly string[] = []) {
	for (const slug of new Set(propertySlugs)) {
		const property = await ctx.db.query('properties').withIndex('by_slug', q => q.eq('slug', slug)).unique();
		if (!property) throw new ConvexError({ code: 'property_not_found', message: 'Property not found. Choose an available villa.' });
	}
	// At most MAX_COUPON_BRANCHES after validateRules, so these reads stay small.
	for (const branchId of new Set(branchIds)) {
		if (keptBranchIds.includes(branchId)) continue;
		const branch = await readBranch(ctx, branchId);
		if (!branch || branch.state === 'archived') throw new ConvexError({ code: 'branch_not_found', message: 'Branch not found. Choose an open branch.' });
	}
}

export async function currentRules(ctx: Reader, coupon: Doc<'coupons'>): Promise<Doc<'couponVersions'>> {
	const rules = await ctx.db.query('couponVersions').withIndex('by_coupon_and_version', q =>
		q.eq('couponId', coupon._id).eq('version', coupon.currentVersion)).unique();
	if (!rules) refuse('not_found', 'Coupon version not found');
	return rules;
}

export function linkRow(link: Doc<'marketingLinks'>, campaign: Doc<'marketingCampaigns'> | null, coupon: Doc<'coupons'> | null): LinkRow {
	return { ...link, campaignName: campaign?.name ?? '', ...(coupon && { couponCode: coupon.code }), shortUrlPath: '/' + link.slug };
}

export async function enrichLink(ctx: QueryCtx, link: Doc<'marketingLinks'>): Promise<LinkRow> {
	const [campaign, coupon] = await Promise.all([ctx.db.get(link.campaignId), link.couponId ? ctx.db.get(link.couponId) : null]);
	return linkRow(link, campaign, coupon);
}

export async function enrichCoupon(ctx: QueryCtx, coupon: Doc<'coupons'>): Promise<CouponRow> {
	const campaign = coupon.campaignId ? await ctx.db.get(coupon.campaignId) : null;
	const rules = await currentRules(ctx, coupon);
	return { ...coupon, rules, ...(campaign && { campaignName: campaign.name }) };
}

export async function slugCheck(ctx: Reader, slug: string, linkId?: Id<'marketingLinks'>): Promise<SlugCheck> {
	const checked = validateMarketingSlug(slug);
	if (checked.reason) return { ok: false, slug: checked.slug, reason: checked.reason };
	const existing = await ctx.db.query('marketingLinks').withIndex('by_slug', q => q.eq('slug', checked.slug)).unique();
	return existing && existing._id !== linkId
		? { ok: false, slug: checked.slug, reason: 'taken' }
		: { ok: true, slug: checked.slug };
}

export async function validateLinkDestination(ctx: Reader, destination: Doc<'marketingLinks'>['destination'], active: boolean) {
	if (!('propertySlug' in destination) || destination.propertySlug === undefined) return;
	const slug = destination.propertySlug;
	const property = await ctx.db.query('properties').withIndex('by_slug', q => q.eq('slug', slug)).unique();
	if (active && property?.status !== 'active') {
		throw new ConvexError({ code: 'villa_not_public', message: 'This villa is not public. Publish the villa or choose an active villa before activating this link.' });
	}
	if (!property) throw new ConvexError({ code: 'property_not_found', message: 'Property not found. Choose an available villa.' });
}

export async function quote(ctx: QueryCtx, args: TestQuoteArgs, adminTest: boolean, proposed?: { rules: RuleFields; coupon: Doc<'coupons'> | null }): Promise<OfferResult> {
	const { checkIn, checkOut, propertySlug } = args;
	const hasStay = !adminTest || checkIn !== undefined || checkOut !== undefined || propertySlug !== undefined;
	const lines: QuoteLine[] = [];
	let directDiscountPercent = 0;
	let currency: string | undefined;
	let range: Doc<'properties'>['rangedPrice'];
	if (hasStay) {
		if (!checkIn || !checkOut || !isIsoDate(checkIn) || !isIsoDate(checkOut) || checkOut <= checkIn) {
			throw new ConvexError({ code: 'invalid_stay_dates', message: 'Invalid stay dates. Choose a valid check-out date after check-in.' });
		}
		const property = propertySlug && await ctx.db.query('properties').withIndex('by_slug', q => q.eq('slug', propertySlug)).unique();
		if (!property || (!adminTest && property.status !== 'active')) throw new ConvexError({ code: 'property_not_found', message: 'Property not found. Choose an available villa.' });
		// Guests and New booking check a code before the rate is known; a staff test asks for one price, which there isn't.
		if (property.rangedPrice && adminTest) throw new ConvexError({ code: 'ranged_stay_price', message: 'This stay has a price range. The coupon is evaluated when staff set the final rate.' });
		range = property.rangedPrice;
		const nights = nightsBetween(checkIn, checkOut);
		const amount = property.pricePerNight * nights;
		if (!Number.isSafeInteger(amount) || amount < 0) {
			throw new ConvexError({ code: 'invalid_accommodation_amount', message: 'The stay price must be non-negative integer satang. Check the villa nightly rate and stay dates.' });
		}
		lines.push({ id: 'accommodation', kind: 'accommodation', propertySlug: property.slug, checkIn, checkOut, nights, amount });
		directDiscountPercent = property.directDiscountPercent;
		currency = property.currency;
	}
	if ((args.services?.length ?? 0) > 50) throw new ConvexError({ code: 'too_many_services', message: 'Use at most 50 services in a quote.' });
	for (const [index, service] of (args.services ?? []).entries()) {
		if (!Number.isSafeInteger(service.amount) || service.amount < 0 || service.amount > 1_000_000_000) throw new ConvexError({ code: 'invalid_service_amount', message: 'Invalid service amount. Enter integer satang from 0 to 1,000,000,000 per service.' });
		lines.push({ id: `service-${index}`, kind: 'service', ...service });
	}
	if (lines.reduce((sum, line) => sum + line.amount, 0) > MAX_QUOTE_SUBTOTAL) {
		throw new ConvexError({ code: 'invalid_quote_total', message: 'The quote total is too large. Reduce the stay length or service amounts.' });
	}
	const code = normalizeCouponCode(args.code);
	// A guest's invite code quotes its friend offer (GUEST_INVITES_ENABLED); who may use it is checked at booking.
	const surface = hasStay ? 'stay' : 'items';
	const coupon = proposed ? proposed.coupon : code
		? (await resolveCouponCode(ctx, code, surface, { lines: (args.services ?? []).map(service => ({ kind: 'service' as const, amount: service.amount })) }))?.coupon ?? null : null;
	const rules = proposed?.rules ?? (coupon ? await currentRules(ctx, coupon) : null);
	if (!hasStay && rules && rules.scope !== 'services') {
		throw new ConvexError({ code: 'stay_required', message: 'Choose a villa and stay dates for this coupon.' });
	}
	if (adminTest && rules?.branchIds?.length) {
		throw new ConvexError({ code: 'coupon_branch_untested', message: "This code is limited to branches, and a test quote has no branch, so it can't show the saving. Try it on a checkout order at that branch." });
	}
	const status = coupon?.status ?? 'draft';
	const testedRules: CouponRules | undefined = rules
		? {
			...rules, code, version: coupon?.currentVersion ?? 1,
			// Staff test the rules as written, even on a coupon that isn't live yet.
			status: adminTest && status !== 'archived' ? 'active' : status,
			used: coupon?.used ?? 0, discountGranted: coupon?.discountGranted ?? 0,
			held: coupon?.held, heldDiscount: coupon?.heldDiscount,
		}
		: undefined;
	const evaluate = (rate?: number) => evaluateOffer({
		lines: rate === undefined ? lines : lines.map(line => line.kind === 'accommodation' ? { ...line, amount: rate * line.nights } : line),
		directDiscountPercent, today: resortTodayIso(), coupon: testedRules, currency,
	});
	const result = range ? evaluateRangeCoupon(range, evaluate) : evaluate();
	return code && !testedRules ? { ...result, couponStatus: 'invalid', problem: { code: 'not_found' } } : result;
}

export const campaignTransitions: Record<Doc<'marketingCampaigns'>['status'], Doc<'marketingCampaigns'>['status'][]> = {
	draft: ['active'], active: ['paused', 'ended'], paused: ['active', 'ended'], ended: ['archived'], archived: ['ended']
};
