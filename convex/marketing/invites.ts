import { ConvexError, v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { appendRecordHistory } from '../audit/model';
import { authenticatedMutation, authenticatedQuery, internalMutation, marketingAccess, marketingMutation, marketingQuery, publicMutation, publicQuery, staffQuery } from '../auth/model';
import { flags } from '../lib/env';
import { enforceRateLimit } from '../messaging/model';
import { activeMemberships, customerTiers, guestOwnerIds, linkedGuest, requireReach, withoutErasing } from '../pos/model';
import { stayState, tierAtLeast } from '../shared/customerValue';
import { friendOfferView, inviteCodeCandidates, inviteFirstName, invitePath } from '../shared/inviteOffers';
import { canReadMarketingPersonalData } from '../shared/marketingPrivacy';
import { normalizeCouponCode } from '../shared/offers';
import { programmeSettingsValidator, type ProgrammeSettings } from '../shared/referralProgram';
import { resortTodayIso } from '../shared/time';
import { currentInviteOffers, ensureInviteDefaults, inviteProgramme, invitesLive, systemCoupon } from './inviteCoupons';
import { friendsView, inviteFriends, invitedBy, nameInitial, referralVoucherTotals } from './private/inviteFriends';
import { publicRecordInviteOpenResult, publicResolveInviteResult } from './validators';

/**
 * A returning guest's personal invite code and link (`/i/<code>`), behind
 * GUEST_INVITES_ENABLED. The guest endpoints derive the guest from the Clerk session (pos guest
 * identity); the public ones return the inviter's first name and the offers, nothing else.
 * Who may invite follows the programme (`invites.on`, `invites.who`), and the guest, staff and
 * owner reads of invited friends (always masked: a first letter and how far they are). The guest
 * endpoints need AFFILIATE_PROGRAMME_ENABLED too (`invitesLive`): no invite goes out that can't earn.
 */

const invites = programmeSettingsValidator.fields.invites.fields;
const inviteReason = v.union(
	v.literal('no_completed_stay'), v.literal('paused'),
	// The programme's `invites.on` and `invites.who`.
	v.literal('invites_off'), v.literal('not_member'), v.literal('below_tier'),
);
type InviteReason = typeof inviteReason.type;
const mineResult = v.union(
	v.null(),
	v.object({ enabled: v.literal(false) }),
	v.object({
		enabled: v.literal(true), eligible: v.boolean(), reason: v.optional(inviteReason),
		code: v.optional(v.string()), path: v.optional(v.string()), opens: v.number(), offers: v.array(friendOfferView),
		/** The guest's first name, for {name} in the share message. */
		firstName: v.string(),
		terms: v.object({
			who: invites.who, tier: invites.tier, reward: invites.reward, bookWithinDays: invites.bookWithinDays,
			newGuestStrict: invites.newGuestStrict, releaseDays: invites.releaseDays, validMonths: invites.validMonths,
			usableAt: invites.usableAt, capPerYear: invites.capPerYear, milestones: invites.milestones,
		}),
		share: v.object({ channels: invites.channels, message: invites.message }),
	}),
);

/** Earlier work read per record when deciding who may invite. */
const VISITS = 20;

/**
 * `invites.who = stayed`: at least one completed stay that wasn't cancelled or refunded, or a completed
 * service that was paid for, on the guest's records.
 */
async function hasCompletedVisit(ctx: QueryCtx, customerIds: readonly Id<'customers'>[]) {
	const now = Date.now();
	const today = resortTodayIso(now);
	for (const customerId of customerIds) {
		const stays = await ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', customerId).lte('checkIn', today)).order('desc').take(VISITS);
		if (stays.some(stay => stayState(stay, today) === 'completed' && stay.paymentStatus !== 'refunded')) return true;
		const services = await ctx.db.query('appointments')
			.withIndex('by_attendeeId_and_status_and_end', q => q.eq('attendeeId', customerId).eq('status', 'completed').lte('end', now)).order('desc').take(VISITS);
		if (services.some(service => service.paymentStatus !== 'refunded' && service.amountPaid - service.amountRefunded > 0)) return true;
	}
	return false;
}

/** `invites.who = members`: a paid membership that is current today on any of the guest's records. */
async function hasActiveMembership(ctx: QueryCtx, customerIds: readonly Id<'customers'>[]) {
	for (const customerId of customerIds) {
		try {
			if ((await activeMemberships(ctx, customerId)).length) return true;
		} catch (error) {
			// More current memberships than one read takes: staff review them, but the guest is a member.
			if (error instanceof ConvexError && (error.data as { code?: string }).code === 'membership_review') return true;
			throw error;
		}
	}
	return false;
}

/**
 * Why the guest may not invite under the programme in force, or undefined when they may. Invites off wins;
 * a guest with a code keeps it unless staff paused or blocked it (narrowing `who` stops new codes only);
 * a guest without one must fit `who`.
 */
async function inviteBlocker(ctx: QueryCtx, customerIds: readonly Id<'customers'>[], settings: ProgrammeSettings, inviter: Doc<'referralInviters'> | null): Promise<InviteReason | undefined> {
	if (!settings.invites.on) return 'invites_off';
	if (inviter) return inviter.status === 'active' ? undefined : 'paused';
	switch (settings.invites.who) {
		case 'members': return await hasActiveMembership(ctx, customerIds) ? undefined : 'not_member';
		case 'tier': {
			const tiers = await customerTiers(ctx, customerIds);
			return [...tiers.values()].some(tier => tierAtLeast(tier, settings.invites.tier)) ? undefined : 'below_tier';
		}
		default: return await hasCompletedVisit(ctx, customerIds) ? undefined : 'no_completed_stay';
	}
}

const inviterFor = (ctx: QueryCtx, customerId: Id<'customers'>) =>
	ctx.db.query('referralInviters').withIndex('by_customerId', q => q.eq('customerId', customerId)).first();

/** The signed-in guest's invite: whether they may invite, their code and link, opens, the friend offers and the terms in force. */
export const mine = authenticatedQuery({
	args: {},
	returns: mineResult,
	handler: async ctx => {
		if (!invitesLive()) return { enabled: false as const };
		const guest = await linkedGuest(ctx);
		if (!guest) return null;
		const { settings } = await inviteProgramme(ctx);
		const inviter = await inviterFor(ctx, guest.customer._id);
		const reason = await inviteBlocker(ctx, (await guestOwnerIds(ctx, guest.customer)).ids, settings, inviter);
		const inv = settings.invites;
		return {
			enabled: true as const, eligible: !reason, ...(reason ? { reason } : {}),
			...(inviter && !reason ? { code: inviter.code, path: invitePath(inviter.code) } : {}),
			opens: inviter?.opens ?? 0, offers: await currentInviteOffers(ctx),
			firstName: inviteFirstName(guest.customer.name),
			terms: {
				who: inv.who, tier: inv.tier, reward: inv.reward, bookWithinDays: inv.bookWithinDays, newGuestStrict: inv.newGuestStrict,
				releaseDays: inv.releaseDays, validMonths: inv.validMonths, usableAt: inv.usableAt, capPerYear: inv.capPerYear, milestones: inv.milestones,
			},
			share: { channels: inv.channels, message: inv.message },
		};
	},
});

/** Random fractions from the platform CSPRNG. */
function secureRandom() {
	const values = new Uint32Array(16);
	crypto.getRandomValues(values);
	let index = 0;
	return () => values[index++ % values.length] / 0x1_0000_0000;
}

/** A code free in both coupons and inviters: the Latin first name + 2–3 random characters, else GUEST + 4. */
async function uniqueInviteCode(ctx: QueryCtx, name: string) {
	for (const code of inviteCodeCandidates(name, secureRandom())) {
		if (await ctx.db.query('coupons').withIndex('by_code', q => q.eq('code', code)).unique()) continue;
		if (await ctx.db.query('referralInviters').withIndex('by_code', q => q.eq('code', code)).unique()) continue;
		return code;
	}
	throw new ConvexError({ code: 'INVITE_CODE_UNAVAILABLE', message: 'Could not make an invite code. Try again.' });
}

/** Creates the signed-in guest's code when they may invite. Idempotent; returns the active code or null. */
export const ensureMine = authenticatedMutation({
	args: {},
	returns: v.union(v.null(), v.object({ code: v.string(), path: v.string() })),
	handler: async ctx => {
		if (!invitesLive()) return null;
		const guest = await linkedGuest(ctx);
		if (!guest) return null;
		await ctx.runMutation(internal.marketing.invites.ensureDefaults, {});
		const { settings } = await inviteProgramme(ctx);
		const existing = await inviterFor(ctx, guest.customer._id);
		if (await inviteBlocker(ctx, (await guestOwnerIds(ctx, guest.customer)).ids, settings, existing)) return null;
		if (existing) return { code: existing.code, path: invitePath(existing.code) };
		const code = await uniqueInviteCode(ctx, guest.customer.name);
		const now = Date.now();
		await ctx.db.insert('referralInviters', { customerId: guest.customer._id, code, status: 'active', opens: 0, createdAt: now, updatedAt: now });
		return { code, path: invitePath(code) };
	},
});

/** The default friend offers, written once when no system coupon exists (see inviteCoupons.ts). */
export const ensureDefaults = internalMutation({
	args: {},
	returns: v.boolean(),
	handler: async ctx => ensureInviteDefaults(ctx),
});

/** Invite codes as typed or linked: letters and digits only. */
const LINK_CODE = /^[A-Z0-9]{3,12}$/;

async function activeInviter(ctx: QueryCtx, raw: string) {
	const code = normalizeCouponCode(raw);
	if (!LINK_CODE.test(code)) return null;
	// Codes are unique against coupons, and a coupon would win on every surface: such a link names no inviter.
	if (await ctx.db.query('coupons').withIndex('by_code', q => q.eq('code', code)).unique()) return null;
	const inviter = await ctx.db.query('referralInviters').withIndex('by_code', q => q.eq('code', code)).unique();
	if (inviter?.status !== 'active') return null;
	const customer = await ctx.db.get(inviter.customerId);
	return customer && customer.archivedAt === undefined ? { inviter, customer } : null;
}

/** The `/i/<code>` landing: the inviter's first name, the friend offers, how long the friend has to book and the share buttons; or null (unknown, paused, invites off). */
export const resolve = publicQuery({
	returns: publicResolveInviteResult,
	reason: 'Anonymous friend landing for a guest invite link; projects only the inviter first name and the friend offers.',
	args: { code: v.string() },
	handler: async (ctx, args) => {
		if (!invitesLive()) return null;
		const { settings } = await inviteProgramme(ctx);
		if (!settings.invites.on) return null;
		const found = await activeInviter(ctx, args.code);
		return found ? {
			firstName: inviteFirstName(found.customer.name), offers: await currentInviteOffers(ctx),
			bookWithinDays: settings.invites.bookWithinDays, channels: settings.invites.channels,
		} : null;
	},
});

/** Counts a human open of an invite link. One per-code rate budget, like link opens; bots and excess opens are dropped. */
export const recordOpen = publicMutation({
	returns: publicRecordInviteOpenResult,
	reason: 'Anonymous invite link opening telemetry; validated code, bots ignored and a per-code rate limit.',
	args: { code: v.string(), bot: v.boolean() },
	handler: async (ctx, args): Promise<null> => {
		if (!invitesLive() || args.bot) return null;
		const found = await activeInviter(ctx, args.code);
		if (!found) return null;
		try {
			await enforceRateLimit(ctx, `invite-open:${found.inviter._id}`, 120, 60_000);
		} catch (error) {
			if (error instanceof Error && error.message.startsWith('Too many requests.')) return null;
			throw error;
		}
		await ctx.db.patch(found.inviter._id, { opens: found.inviter.opens + 1 });
		return null;
	},
});

// ---------------------------------------------------------------- owner

const INVITER_LIMIT = 100;
const inviterStatus = v.union(v.literal('active'), v.literal('paused'), v.literal('blocked'));
const inviterRow = v.object({
	_id: v.id('referralInviters'), code: v.string(), status: inviterStatus, opens: v.number(),
	/** The guest's profile, where staff pause or block the code. */
	customerId: v.id('customers'),
	/** The guest's name for owners, managers and finance; "Guest" for other marketing roles (as credit rows). */
	label: v.string(),
	statusReason: v.union(v.string(), v.null()), reasonHidden: v.boolean(),
	createdAt: v.number(), updatedAt: v.number(),
});

/** Inviters, newest first (at most 100). */
export const listInviters = marketingQuery({
	permission: 'view',
	args: {},
	returns: v.object({ rows: v.array(inviterRow), more: v.boolean() }),
	handler: async ctx => {
		const fullDetail = canReadMarketingPersonalData(ctx.marketing);
		const rows = await ctx.db.query('referralInviters').order('desc').take(INVITER_LIMIT + 1);
		return {
			rows: await Promise.all((await withoutErasing(ctx, rows.slice(0, INVITER_LIMIT), row => row.customerId)).map(async (row: Doc<'referralInviters'>) => ({
				_id: row._id, code: row.code, status: row.status, opens: row.opens, customerId: row.customerId,
				label: fullDetail ? (await ctx.db.get(row.customerId))?.name ?? 'Guest' : 'Guest',
				statusReason: fullDetail ? row.statusReason ?? null : null, reasonHidden: !fullDetail && row.statusReason !== undefined,
				createdAt: row.createdAt, updatedAt: row.updatedAt,
			}))),
			more: rows.length > INVITER_LIMIT,
		};
	},
});

/** Pauses or blocks a guest's code (a reason is required), or makes it active again. A paused code stops resolving at once; offers already on a stay or order keep their price. */
export const setInviterStatus = marketingMutation({
	permission: 'partners',
	args: { inviterId: v.id('referralInviters'), status: inviterStatus, reason: v.optional(v.string()) },
	returns: v.null(),
	handler: async (ctx, args) => {
		const inviter = await ctx.db.get(args.inviterId);
		if (!inviter) throw new ConvexError({ code: 'inviter_not_found', message: 'Invite code not found. Refresh and try again.' });
		const reason = args.reason?.trim() || undefined;
		if (args.status !== 'active' && (!reason || reason.length > 500)) {
			throw new ConvexError({ code: 'reason_required', message: 'Enter a reason of 1–500 characters.' });
		}
		if (inviter.status === args.status && inviter.statusReason === reason) return null;
		await ctx.db.patch(inviter._id, { status: args.status, statusReason: reason, updatedAt: Date.now(), updatedByEmail: ctx.marketing.email });
		await appendRecordHistory(ctx, {
			entityType: 'referralInviter', entityId: inviter._id, actor: ctx.marketing.email, kind: 'status_changed', ...(reason ? { reason } : {}),
			before: { status: inviter.status }, after: { status: args.status },
		});
		return null;
	},
});

// ---------------------------------------------------------------- friends

/** The signed-in guest's invited friends, masked: a first letter, how far each is, the reward, and the credit totals. */
export const myFriends = authenticatedQuery({
	args: {},
	returns: v.union(v.null(), friendsView),
	handler: async ctx => {
		if (!flags.guestInvites()) return null;
		const guest = await linkedGuest(ctx);
		if (!guest) return null;
		const { settings } = await inviteProgramme(ctx);
		return inviteFriends(ctx, (await guestOwnerIds(ctx, guest.customer)).ids, settings, { staff: false });
	},
});

const staffInviter = v.object({
	_id: v.id('referralInviters'), code: v.string(), status: inviterStatus, statusReason: v.optional(v.string()),
	/** Spent invite credit a refund took back, owed from the next invite credit (satang; 0 when none). */
	creditOwed: v.number(),
});

/**
 * A customer's invites for the staff profile, masked as on the guest's own page (staff also see what
 * was booked and any credit the guest owes). `canManage`: the viewer may pause or block the code
 * (marketing `partners`). `linkLive`: the guest's `/i/<code>` page opens now (as `resolve` reads it:
 * invites live and switched on, the code active, the profile not archived), so staff may hand it out.
 */
export const forCustomer = staffQuery({
	capability: 'operations',
	args: { customerId: v.id('customers') },
	returns: v.union(v.null(), v.object({
		friends: friendsView, inviter: v.union(staffInviter, v.null()), invitedBy: v.union(v.string(), v.null()),
		releaseDays: v.number(), canManage: v.boolean(), linkLive: v.boolean(),
	})),
	handler: async (ctx, args) => {
		if (!flags.guestInvites()) return null;
		await requireReach(ctx, ctx.staff, args.customerId);
		const customer = await ctx.db.get(args.customerId);
		if (!customer) return null;
		const { settings } = await inviteProgramme(ctx);
		const ids = (await guestOwnerIds(ctx, customer)).ids;
		const inviter = await inviterFor(ctx, customer._id);
		const linkLive = inviter !== null && invitesLive() && settings.invites.on && (await activeInviter(ctx, inviter.code))?.inviter._id === inviter._id;
		return {
			friends: await inviteFriends(ctx, ids, settings, { staff: true }),
			inviter: inviter ? {
				_id: inviter._id, code: inviter.code, status: inviter.status, ...(inviter.statusReason ? { statusReason: inviter.statusReason } : {}),
				creditOwed: inviter.creditOwed ?? 0,
			} : null,
			invitedBy: await invitedBy(ctx, ids),
			releaseDays: settings.invites.releaseDays,
			canManage: (await marketingAccess(ctx)).capabilities.partners,
			linkLive,
		};
	},
});

const PERIOD_DAYS = { month: 30, quarter: 90, year: 365 } as const;
/** Inviters read for the owner summary (newest first). */
const SUMMARY_INVITERS = 200;
/** Invited sales read per inviter for the summary. */
const SUMMARY_SALES = 100;
/** Invite vouchers read per inviter for the summary. */
const SUMMARY_VOUCHERS = 100;
const BLOCKED = ['own_invite', 'not_new_guest', 'invite_used'] as const;

/**
 * Affiliates › Guests: the programme over the last 30, 90 or 365 days. Links opened (all time: opens
 * aren't dated), friends who booked, new guests among them (the invite won), credit given, invite codes
 * refused at checkout by reason, and the top inviters (first name or initial only).
 */
export const programmeSummary = marketingQuery({
	permission: 'sales',
	args: { period: v.union(v.literal('month'), v.literal('quarter'), v.literal('year')) },
	returns: v.object({
		enabled: v.boolean(),
		status: v.object({ on: v.boolean(), who: invites.who, tier: invites.tier }),
		opened: v.number(), booked: v.number(), newGuests: v.number(), creditGiven: v.number(),
		blocked: v.object({ total: v.number(), own_invite: v.number(), not_new_guest: v.number(), invite_used: v.number() }),
		top: v.array(v.object({ customerId: v.id('customers'), name: v.string(), friends: v.number(), credit: v.number() })),
		partial: v.boolean(),
	}),
	handler: async (ctx, args) => {
		const { settings } = await inviteProgramme(ctx);
		const status = { on: settings.invites.on, who: settings.invites.who, tier: settings.invites.tier };
		const empty = { opened: 0, booked: 0, newGuests: 0, creditGiven: 0, blocked: { total: 0, own_invite: 0, not_new_guest: 0, invite_used: 0 }, top: [], partial: false };
		if (!invitesLive()) return { enabled: false, status, ...empty };
		// eslint-disable-next-line convex-queries/no-clock -- report for a period that ends when it was opened
		const now = Date.now();
		const from = now - PERIOD_DAYS[args.period] * 86_400_000;
		const fullName = canReadMarketingPersonalData(ctx.marketing);
		const inviters = await ctx.db.query('referralInviters').order('desc').take(SUMMARY_INVITERS + 1);
		let partial = inviters.length > SUMMARY_INVITERS;
		let opened = 0, booked = 0, newGuests = 0, creditGiven = 0;
		const rows: { customerId: Id<'customers'>; friends: number; credit: number }[] = [];
		for (const inviter of inviters.slice(0, SUMMARY_INVITERS)) {
			opened += inviter.opens;
			const sales = await ctx.db.query('affiliateCredits')
				.withIndex('by_inviterCustomerId_and_createdAt', q => q.eq('inviterCustomerId', inviter.customerId).gte('createdAt', from)).take(SUMMARY_SALES + 1);
			partial ||= sales.length > SUMMARY_SALES;
			const won = sales.filter(sale => sale.payee?.kind === 'guest' && sale.stage !== 'void').length;
			// Credit issued in the period, less what was taken back since (spent credit stays given).
			const vouchers = await ctx.db.query('vouchers')
				.withIndex('by_customerId_and_sourceKind_and_branchId', q => q.eq('customerId', inviter.customerId).eq('source.kind', 'referral')).order('desc').take(SUMMARY_VOUCHERS + 1);
			partial ||= vouchers.length > SUMMARY_VOUCHERS;
			const { given: credit } = await referralVoucherTotals(ctx, vouchers.slice(0, SUMMARY_VOUCHERS).filter(voucher => voucher._creationTime >= from));
			booked += sales.length;
			newGuests += won;
			creditGiven += credit;
			if (won || credit) rows.push({ customerId: inviter.customerId, friends: won, credit });
		}
		// Even an initial with a sum is about one guest: not for someone whose own list opens only today's customers.
		const top = 'personal' in ctx.marketing ? [] : await Promise.all(rows.sort((a, b) => b.friends - a.friends || b.credit - a.credit).slice(0, 5).map(async row => {
			const name = (await ctx.db.get(row.customerId))?.name ?? '';
			return { ...row, name: fullName ? inviteFirstName(name) || 'Guest' : `${nameInitial(name)}***` };
		}));
		const blocked = { total: 0, own_invite: 0, not_new_guest: 0, invite_used: 0 };
		const fromDay = resortTodayIso(from);
		for (const category of ['stays', 'spa', 'dining'] as const) {
			const coupon = await systemCoupon(ctx, category);
			if (!coupon) continue;
			const days = await ctx.db.query('couponRefusalDays').withIndex('by_couponId_and_day', q => q.eq('couponId', coupon._id).gte('day', fromDay)).take(1000);
			for (const day of days) {
				const problem = BLOCKED.find(name => name === day.problem);
				if (!problem) continue;
				blocked[problem] += day.count;
				blocked.total += day.count;
			}
		}
		return { enabled: true, status, opened, booked, newGuests, creditGiven, blocked, top, partial };
	},
});
