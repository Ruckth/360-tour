import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import type { PromotionInvite } from '../shared/inviteOffers';
import type { CouponProblem } from '../shared/offers';
import { bookingHoldExpiresAt } from '../shared/siteSettings';

/**
 * Who may use a friend offer. Reads only, and imports nothing from the coupon
 * engine, so holds and reopen checks (couponRedemptions.ts) can call it too.
 */

type ReadCtx = QueryCtx | MutationCtx;

/** The guest using a friend offer, as far as the surface knows them. */
export type InviteGuest = { customerId?: Id<'customers'>; emailNormalized?: string; phoneDigits?: string };
export type InviteUseInput = {
	invite: PromotionInvite;
	guest: InviteGuest;
	version: Pick<Doc<'couponVersions'>, 'newGuest' | 'onePerGuest'>;
	/** The sale being checked, which never counts against itself. */
	exclude?: { bookingId?: Id<'bookings'>; orderId?: Id<'orders'> };
};

/** Rows read per lookup; a guest with more than this many earlier stays or receipts is not new anyway. */
const FOOTPRINT = 20;
const LIVE_REDEMPTION: ReadonlySet<Doc<'couponRedemptions'>['state']> = new Set(['held', 'consumed']);

/** Thai numbers in one form for the self-invite check: "+66 81…", "6681…" and "081…" are the same phone. */
const localPhone = (digits: string) => digits.replace(/\D/g, '').replace(/^66/, '0');

/**
 * An unpaid online hold past its deadline that expiry hasn't swept yet (as `expireHold` and
 * `holdExpired` decide). It never became a stay, so it is neither an earlier visit nor a used offer.
 */
function lapsedHold(booking: Doc<'bookings'>, now: number) {
	return booking.status === 'pending' && booking.paymentStatus !== 'paid' && (booking.source !== 'admin' || !!booking.rangeOffer)
		&& !booking.activeTransferCheckId && bookingHoldExpiresAt(booking) <= now;
}

async function liveInviteUse(ctx: ReadCtx, promotion: { invite?: unknown; redemptionId?: Id<'couponRedemptions'> } | undefined) {
	if (!promotion?.invite || !promotion.redemptionId) return false;
	const redemption = await ctx.db.get(promotion.redemptionId);
	return !!redemption && LIVE_REDEMPTION.has(redemption.state);
}

/**
 * Why this guest can't use this friend offer, or null. Order: `own_invite` (the inviter's customer,
 * email or phone), `not_new_guest` (an earlier stay that wasn't cancelled; with `newGuest: 'no_record'`
 * also any other customer record with that email or phone, or paid receipts on the guest's own record),
 * `invite_used` (a held or used friend offer on an earlier stay or receipt). Lapsed unpaid holds and the
 * sale being checked don't count. Reads are bounded.
 */
export async function inviteProblem(ctx: ReadCtx, { invite, guest, version, exclude = {} }: InviteUseInput): Promise<CouponProblem | null> {
	const email = guest.emailNormalized?.trim().toLowerCase() || undefined;
	const phone = guest.phoneDigits?.replace(/\D/g, '') || undefined;
	if (guest.customerId && guest.customerId === invite.customerId) return { code: 'own_invite' };
	const inviter = await ctx.db.get(invite.customerId);
	const samePhone = !!phone && !!inviter?.phoneDigits && localPhone(inviter.phoneDigits) === localPhone(phone);
	if (inviter && ((email && inviter.emailNormalized === email) || samePhone)) return { code: 'own_invite' };
	if (!version.newGuest && !version.onePerGuest) return null;

	const now = Date.now();
	const bookings = new Map<Id<'bookings'>, Doc<'bookings'>>();
	const add = (rows: Doc<'bookings'>[]) => {
		for (const row of rows) if (row._id !== exclude.bookingId && !lapsedHold(row, now)) bookings.set(row._id, row);
	};
	if (email) add(await ctx.db.query('bookings').withIndex('by_guestEmailNormalized', q => q.eq('guestEmailNormalized', email)).order('desc').take(FOOTPRINT));
	if (phone) add(await ctx.db.query('bookings').withIndex('by_guestPhoneDigits', q => q.eq('guestPhoneDigits', phone)).order('desc').take(FOOTPRINT));
	if (guest.customerId) add(await ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', guest.customerId)).order('desc').take(FOOTPRINT));
	const others = new Map<Id<'customers'>, Doc<'customers'>>();
	for (const row of [
		...(email ? await ctx.db.query('customers').withIndex('by_emailNormalized_and_archivedAt', q => q.eq('emailNormalized', email).eq('archivedAt', undefined)).take(5) : []),
		...(phone ? await ctx.db.query('customers').withIndex('by_phoneDigits_and_archivedAt', q => q.eq('phoneDigits', phone).eq('archivedAt', undefined)).take(5) : []),
	]) if (row._id !== guest.customerId) others.set(row._id, row);
	const paidOrders = async (customerId: Id<'customers'>) => (await ctx.db.query('orders')
		.withIndex('by_customerId_and_paidAt', q => q.eq('customerId', customerId).gt('paidAt', 0)).order('desc').take(FOOTPRINT))
		.filter(order => order.status === 'paid' && order._id !== exclude.orderId);
	const ownOrders = guest.customerId ? await paidOrders(guest.customerId) : [];

	if (version.newGuest) {
		if ([...bookings.values()].some(booking => booking.status !== 'cancelled')) return { code: 'not_new_guest' };
		if (version.newGuest === 'no_record' && (others.size > 0 || ownOrders.length > 0)) return { code: 'not_new_guest' };
	}
	if (version.onePerGuest) {
		for (const booking of bookings.values()) if (await liveInviteUse(ctx, booking.promotion)) return { code: 'invite_used' };
		for (const order of ownOrders) if (await liveInviteUse(ctx, order.promotion)) return { code: 'invite_used' };
		for (const customerId of others.keys()) {
			for (const order of await paidOrders(customerId)) if (await liveInviteUse(ctx, order.promotion)) return { code: 'invite_used' };
		}
	}
	return null;
}

/**
 * The invite as the sale's referral snapshot freezes it, with whether the guest could still
 * use it at capture time (new guest, once per guest, not the inviter): a reward is earned only when eligible.
 */
export async function capturedInvite(ctx: ReadCtx, input: InviteUseInput) {
	const problem = await inviteProblem(ctx, input);
	return { ...input.invite, eligible: !problem, ...(problem ? { reason: problem.code } : {}) };
}
