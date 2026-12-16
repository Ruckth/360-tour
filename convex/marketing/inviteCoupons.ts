import type { Doc } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { flags } from '../lib/env';
import { coveredItemKinds, type CouponItemKind } from '../shared/guestCouponScope';
import {
	INVITE_CATEGORIES, INVITE_DEFAULT_NEW_GUEST, inviteCouponCode, inviteFirstName, inviteVersionRules, isSystemCouponCode,
	newGuestRuleFor, offerFromVersion, programmeInviteOffers, type FriendOffer, type InviteCategory, type NewGuestRule, type PromotionInvite,
} from '../shared/inviteOffers';
import { PROGRAMME_DEFAULTS, type ProgrammeSettings } from '../shared/referralProgram';
import { evaluateOffer, normalizeCouponCode } from '../shared/offers';
import { resortTodayIso } from '../shared/time';
import { couponForNewUse, couponUnavailable, couponVersion } from './couponRedemptions';
import { inviteProblem, type InviteUseInput } from './inviteRules';
import { programmeAt } from './private/programme';

/**
 * Friend offers ride the coupon engine. Each category has one system coupon
 * (`coupons.system = 'invite'`, code `__invite_<category>`) whose immutable versions carry the offer;
 * a guest's personal code lives in `referralInviters` and resolves to the system coupon for the surface.
 * Price lines, holds, consume/reverse, receipts and refusal stats then work as for any coupon.
 */

type ReadCtx = QueryCtx | MutationCtx;

/**
 * Guest invites are live only when rewards can be recorded, so GUEST_INVITES_ENABLED and
 * AFFILIATE_PROGRAMME_ENABLED must both be on. Either off: no tab, tile, banner or friend discount.
 */
export const invitesLive = () => flags.guestInvites() && flags.affiliateProgramme();

/** Rule fields a sync compares; any change writes a new version. */
const RULE_KEYS = ['benefit', 'scope', 'eligibleKinds', 'minNights', 'minEligibleSubtotal', 'newGuest', 'onePerGuest'] as const;

function canonical(value: unknown): string {
	return JSON.stringify(value ?? null, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
		? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
}

export async function systemCoupon(ctx: ReadCtx, category: InviteCategory) {
	return ctx.db.query('coupons').withIndex('by_code', q => q.eq('code', inviteCouponCode(category))).unique();
}

/**
 * One system coupon per category: created when first offered, a new immutable version whenever the offer
 * changes (redemptions keep theirs), paused when the category's offer is removed (syncProgrammeInvites).
 */
export async function syncInviteCoupons(ctx: MutationCtx, offers: readonly FriendOffer[], actor: string, newGuest: NewGuestRule = INVITE_DEFAULT_NEW_GUEST) {
	const now = Date.now();
	for (const category of INVITE_CATEGORIES) {
		const offer = offers.find(item => item.category === category);
		const coupon = await systemCoupon(ctx, category);
		if (!offer) {
			if (coupon?.status === 'active') await ctx.db.patch(coupon._id, { status: 'paused', updatedAt: now, updatedByEmail: actor });
			continue;
		}
		const rules = inviteVersionRules(offer, newGuest);
		if (!coupon) {
			const couponId = await ctx.db.insert('coupons', {
				code: inviteCouponCode(category), status: 'active', currentVersion: 1, used: 0, discountGranted: 0,
				system: 'invite', inviteCategory: category, createdAt: now, updatedAt: now, updatedByEmail: actor,
			});
			await ctx.db.insert('couponVersions', { couponId, version: 1, ...rules, createdAt: now, createdByEmail: actor });
			continue;
		}
		const current = await couponVersion(ctx, coupon._id, coupon.currentVersion);
		const changed = RULE_KEYS.some(key => canonical(current[key]) !== canonical(rules[key]));
		if (!changed && coupon.status === 'active') continue;
		const version = coupon.currentVersion + (changed ? 1 : 0);
		if (changed) await ctx.db.insert('couponVersions', { couponId: coupon._id, version, ...rules, createdAt: now, createdByEmail: actor });
		await ctx.db.patch(coupon._id, { currentVersion: version, status: 'active', updatedAt: now, updatedByEmail: actor });
	}
}

/**
 * The programme settings guest invites follow: the version in force with
 * AFFILIATE_PROGRAMME_ENABLED on, else the programme defaults.
 */
export async function inviteProgramme(ctx: ReadCtx, now = Date.now()): Promise<{ version: number; settings: ProgrammeSettings }> {
	if (!flags.affiliateProgramme()) return { version: 0, settings: PROGRAMME_DEFAULTS };
	const inForce = await programmeAt(ctx, now);
	return { version: inForce.version, settings: inForce.settings };
}

/**
 * Brings the system coupons to the programme in force: its friend offers (none while invites are off)
 * and who counts as new. Writes only what changed, so programme saves, undo and the hourly activation
 * of scheduled versions can all call it. Idle while GUEST_INVITES_ENABLED is off.
 */
export async function syncProgrammeInvites(ctx: MutationCtx, actor: string, now = Date.now()) {
	if (!flags.guestInvites()) return;
	const { settings } = await inviteProgramme(ctx, now);
	await syncInviteCoupons(ctx, programmeInviteOffers(settings), actor, newGuestRuleFor(settings.invites.newGuestStrict));
}

/** Creates the friend offers in force when no system coupon exists yet. Returns whether it wrote them. */
export async function ensureInviteDefaults(ctx: MutationCtx) {
	for (const category of INVITE_CATEGORIES) if (await systemCoupon(ctx, category)) return false;
	const { settings } = await inviteProgramme(ctx);
	await syncInviteCoupons(ctx, programmeInviteOffers(settings), 'system:guest-invites', newGuestRuleFor(settings.invites.newGuestStrict));
	return true;
}

/** The friend offers in force now: the active system coupons, or the defaults before any exist. */
export async function currentInviteOffers(ctx: ReadCtx): Promise<Omit<FriendOffer, 'id'>[]> {
	const offers: Omit<FriendOffer, 'id'>[] = [];
	let any = false;
	for (const category of INVITE_CATEGORIES) {
		const coupon = await systemCoupon(ctx, category);
		if (!coupon) continue;
		any = true;
		if (coupon.status !== 'active') continue;
		offers.push(offerFromVersion(category, await couponVersion(ctx, coupon._id, coupon.currentVersion)));
	}
	if (any) return offers;
	const { settings } = await inviteProgramme(ctx);
	return programmeInviteOffers(settings).map(({ category, benefit, minimum }) => ({ category, benefit, minimum }));
}

// ---------------------------------------------------------------- code resolution

/** Where a code is typed: a stay (booking, chat, public quote) or checkout items (spa desk, Checkout). */
export type CouponSurface = 'stay' | 'items';
/** An order row as the invite resolver compares offers: the kind a coupon could cover and its coupon base. */
export type InviteItemLine = { kind: CouponItemKind | null; amount: number };
export type ResolvedCoupon = { coupon: Doc<'coupons'>; invite?: PromotionInvite };

/** Spa and dining both offered on one order: the larger saving wins (spa on a tie). */
async function bestItemsCoupon(ctx: ReadCtx, candidates: Doc<'coupons'>[], lines: readonly InviteItemLine[] | undefined) {
	const active = candidates.filter(coupon => coupon.status === 'active');
	if (active.length < 2 || !lines) return active[0] ?? candidates[0];
	const today = resortTodayIso();
	let best = active[0];
	let bestSaving = -1;
	for (const coupon of active) {
		const rules = await couponVersion(ctx, coupon._id, coupon.currentVersion);
		const kinds = coveredItemKinds(rules);
		const covered = lines.flatMap((line, index) => line.kind && kinds.includes(line.kind) && line.amount > 0
			? [{ id: String(index), kind: 'service' as const, label: '', amount: line.amount }] : []);
		const result = evaluateOffer({ lines: covered, directDiscountPercent: 0, today, coupon: { ...couponForNewUse(coupon, rules), eligibleKinds: undefined, branchIds: undefined } });
		const saving = result.couponStatus === 'applied' ? result.couponDiscount : 0;
		if (saving > bestSaving) {
			best = coupon;
			bestSaving = saving;
		}
	}
	return best;
}

/**
 * The coupon a typed code names. An ordinary coupon (`coupons.by_code`) always wins; with invites live
 * (both switches, `invitesLive`), an active inviter's code then resolves to the system coupon for the
 * surface (stay → stays; items → spa or dining, the larger saving on `lines`) plus who invited.
 * System coupon codes (`__…`) are never typeable. Unknown → null, which callers report as `not_found`.
 * Either switch off: exactly the `coupons.by_code` lookup the call sites made before. `via`: `link` when
 * the friend's browser pre-filled the code from the invite link (the `invite` claim class);
 * anything else counts as typed (`code`). Under the default claim order a client can only lower its own claim.
 */
export async function resolveCouponCode(
	ctx: ReadCtx, raw: string, surface: CouponSurface, options: { lines?: readonly InviteItemLine[]; via?: PromotionInvite['via'] } = {},
): Promise<ResolvedCoupon | null> {
	const code = normalizeCouponCode(raw);
	if (!code || isSystemCouponCode(code)) return null;
	const coupon = await ctx.db.query('coupons').withIndex('by_code', q => q.eq('code', code)).unique();
	if (coupon) return { coupon };
	if (!invitesLive()) return null;
	const inviter = await ctx.db.query('referralInviters').withIndex('by_code', q => q.eq('code', code)).unique();
	if (inviter?.status !== 'active') return null;
	const customer = await ctx.db.get(inviter.customerId);
	if (!customer || customer.archivedAt !== undefined) return null;
	const categories: InviteCategory[] = surface === 'stay' ? ['stays'] : ['spa', 'dining'];
	const candidates = (await Promise.all(categories.map(category => systemCoupon(ctx, category)))).filter(row => row !== null);
	if (!candidates.length) return null;
	const chosen = surface === 'stay' ? candidates[0] : await bestItemsCoupon(ctx, candidates, options.lines);
	return { coupon: chosen, invite: { customerId: inviter.customerId, code, firstName: inviteFirstName(customer.name), via: options.via ?? 'typed' } };
}

/** The code a guest sees on price lines and receipts: the invite code for a friend offer, else the coupon's own. */
export const promotionCode = (coupon: Pick<Doc<'coupons'>, 'code'>, invite?: Pick<PromotionInvite, 'code'>) => invite?.code ?? coupon.code;

// ---------------------------------------------------------------- invite rules

/** Refuses with the booking coupon error (`coupon_unavailable`) when the guest can't use the friend offer. */
export async function assertInviteUse(ctx: ReadCtx, input: InviteUseInput): Promise<void> {
	const problem = await inviteProblem(ctx, input);
	if (problem) couponUnavailable(problem);
}
