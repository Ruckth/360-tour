import { ConvexError, v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { appendRecordHistory } from '../audit/model';
import { authenticatedMutation, authenticatedQuery, internalMutation, marketingMutation, marketingQuery, publicMutation, publicQuery } from '../auth/model';
import { flags } from '../lib/env';
import { enforceRateLimit } from '../messaging/model';
import { guestOwnerIds, linkedGuest } from '../pos/model';
import { stayState } from '../shared/customerValue';
import { friendOfferView, inviteCodeCandidates, inviteFirstName, invitePath } from '../shared/inviteOffers';
import { canReadMarketingPersonalData } from '../shared/marketingPrivacy';
import { normalizeCouponCode } from '../shared/offers';
import { resortTodayIso } from '../shared/time';
import { currentInviteOffers, ensureInviteDefaults } from './inviteCoupons';
import { publicRecordInviteOpenResult, publicResolveInviteResult } from './validators';

/**
 * A returning guest's personal invite code and link (`/i/<code>`), behind
 * GUEST_INVITES_ENABLED. The guest endpoints derive the guest from the Clerk session (pos guest
 * identity); the public ones return the inviter's first name and the offers, nothing else.
 */

const inviteReason = v.union(v.literal('no_completed_stay'), v.literal('paused'));
const mineResult = v.union(
	v.null(),
	v.object({ enabled: v.literal(false) }),
	v.object({
		enabled: v.literal(true), eligible: v.boolean(), reason: v.optional(inviteReason),
		code: v.optional(v.string()), path: v.optional(v.string()), opens: v.number(), offers: v.array(friendOfferView),
	}),
);

/** Earlier work read per record when deciding who may invite. */
const VISITS = 20;

/**
 * Who may invite, for now (PR8 moves this to the programme's `who`): at least one completed stay that
 * wasn't cancelled or refunded, or a completed service that was paid for, on the guest's records.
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

const inviterFor = (ctx: QueryCtx, customerId: Id<'customers'>) =>
	ctx.db.query('referralInviters').withIndex('by_customerId', q => q.eq('customerId', customerId)).first();

/** The signed-in guest's invite: whether they may invite, their code and link, opens and the friend offers. */
export const mine = authenticatedQuery({
	args: {},
	returns: mineResult,
	handler: async ctx => {
		if (!flags.guestInvites()) return { enabled: false as const };
		const guest = await linkedGuest(ctx);
		if (!guest) return null;
		const inviter = await inviterFor(ctx, guest.customer._id);
		const paused = !!inviter && inviter.status !== 'active';
		const visited = await hasCompletedVisit(ctx, (await guestOwnerIds(ctx, guest.customer)).ids);
		const reason = paused ? 'paused' as const : visited ? undefined : 'no_completed_stay' as const;
		return {
			enabled: true as const, eligible: !reason, ...(reason ? { reason } : {}),
			...(inviter && !paused ? { code: inviter.code, path: invitePath(inviter.code) } : {}),
			opens: inviter?.opens ?? 0, offers: await currentInviteOffers(ctx),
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
		if (!flags.guestInvites()) return null;
		const guest = await linkedGuest(ctx);
		if (!guest) return null;
		await ctx.runMutation(internal.marketing.invites.ensureDefaults, {});
		const existing = await inviterFor(ctx, guest.customer._id);
		if (existing) return existing.status === 'active' ? { code: existing.code, path: invitePath(existing.code) } : null;
		if (!await hasCompletedVisit(ctx, (await guestOwnerIds(ctx, guest.customer)).ids)) return null;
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

/** The `/i/<code>` landing: the inviter's first name and the friend offers, or null (unknown, paused, switch off). */
export const resolve = publicQuery({
	returns: publicResolveInviteResult,
	reason: 'Anonymous friend landing for a guest invite link; projects only the inviter first name and the friend offers.',
	args: { code: v.string() },
	handler: async (ctx, args) => {
		if (!flags.guestInvites()) return null;
		const found = await activeInviter(ctx, args.code);
		return found ? { firstName: inviteFirstName(found.customer.name), offers: await currentInviteOffers(ctx) } : null;
	},
});

/** Counts a human open of an invite link. One per-code rate budget, like link opens; bots and excess opens are dropped. */
export const recordOpen = publicMutation({
	returns: publicRecordInviteOpenResult,
	reason: 'Anonymous invite link opening telemetry; validated code, bots ignored and a per-code rate limit.',
	args: { code: v.string(), bot: v.boolean() },
	handler: async (ctx, args): Promise<null> => {
		if (!flags.guestInvites() || args.bot) return null;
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
			rows: await Promise.all(rows.slice(0, INVITER_LIMIT).map(async (row: Doc<'referralInviters'>) => ({
				_id: row._id, code: row.code, status: row.status, opens: row.opens,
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
