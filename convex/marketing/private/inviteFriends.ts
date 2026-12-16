import { v, type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { stayState } from '../../shared/customerValue';
import { resortYear } from '../../shared/referralLedger';
import type { ProgrammeSettings } from '../../shared/referralProgram';
import { resortTodayIso } from '../../shared/time';

/**
 * What an inviter sees of the friends they invited. A friend is one guest
 * credit the invite won (payee = this guest): their first letter, how far they are (booked, staying,
 * stayed, credit added) and the reward. Never a name, contact, date of birth or what they paid. Staff
 * also see what was booked ("Pool Villa · 3 nights") and the arrival date, on the customer profile.
 */

/** Newest friends read per record. */
const FRIENDS = 50;
/** A guest's referral lines read per record (as the ledger's guest book). */
const LINES = 500;
/** Referral vouchers read per record. */
const VOUCHERS = 100;
/** Earlier sales read when looking for who invited a customer. */
const INVITED_BY = 10;

export const friendStep = v.union(v.literal('booked'), v.literal('staying'), v.literal('stayed'), v.literal('credit'), v.literal('cancelled'));
export const friendReward = v.union(v.literal('waiting'), v.literal('added'), v.literal('capped'), v.literal('cancelled'));
export const friendRow = v.object({
	id: v.id('affiliateCredits'),
	initial: v.string(),
	/** A stay (booking) or a visit (spa or dining order). */
	kind: v.union(v.literal('stay'), v.literal('visit')),
	step: friendStep,
	bookedAt: v.number(),
	stayedAt: v.optional(v.number()),
	creditAt: v.optional(v.number()),
	releaseAt: v.optional(v.number()),
	/** Satang: what was added, else the estimate. */
	reward: v.number(),
	rewardState: friendReward,
	/** Staff only: what was booked and the arrival date. */
	what: v.optional(v.string()),
	stayOn: v.optional(v.string()),
});
export type FriendRow = Infer<typeof friendRow>;

export const friendsView = v.object({
	friends: v.array(friendRow),
	more: v.boolean(),
	/** Friends whose reward still stands (the milestone count). */
	rewarded: v.number(),
	rewardsThisYear: v.number(),
	capPerYear: v.number(),
	milestones: v.array(v.object({ friends: v.number(), bonus: v.number(), reached: v.boolean() })),
	credit: v.object({
		/** Credit issued from invites, less what was taken back (satang; spent credit stays counted). */
		given: v.number(),
		waiting: v.number(),
		used: v.number(),
		latestAt: v.union(v.number(), v.null()),
		validMonths: v.number(),
		usableAt: v.array(v.union(v.literal('stays'), v.literal('spa'), v.literal('dining'))),
	}),
});
export type FriendsView = Infer<typeof friendsView>;

/** Thai names can start with a leading vowel (เ แ โ ใ ไ) written before the first consonant. */
const LEADING_VOWEL = /^[เ-ไ]/u;

/** One letter of a name, nothing else. */
export function nameInitial(name: string | undefined) {
	const letters = [...(name ?? '').normalize('NFC').trim()];
	const first = LEADING_VOWEL.test(letters[0] ?? '') ? letters[1] : letters[0];
	return first && /\p{L}/u.test(first) ? first.toUpperCase() : '?';
}

type Line = Doc<'referralLedger'>;

/**
 * What a guest's invite vouchers came to, from the vouchers themselves (not the ledger lines, which
 * reverse at full value): `given` = issued less what was taken back (spent credit stays the guest's),
 * `used` = spent. ฿500 issued, ฿300 spent, then the friend refunded → given ฿300, used ฿300.
 */
export async function referralVoucherTotals(ctx: QueryCtx, vouchers: readonly Doc<'vouchers'>[]) {
	let given = 0;
	let used = 0;
	for (const voucher of vouchers) {
		// Only a voucher whose balance dropped can have been taken back.
		const entries = voucher.goodwillBalance < voucher.faceValue
			? await ctx.db.query('voucherEntries').withIndex('by_voucherId_and_kind', q => q.eq('voucherId', voucher._id).eq('kind', 'revoke')).take(20) : [];
		const revoked = entries.reduce((sum, entry) => sum + Math.max(entry.before.goodwill - entry.after.goodwill, 0), 0);
		given += voucher.faceValue - revoked;
		used += Math.max(voucher.faceValue - voucher.goodwillBalance - revoked, 0);
	}
	return { given, used };
}

/**
 * `estimate`: the reward shown before the sale is paid (a fixed reward; a percentage of a sale not yet
 * paid is ฿0 until money is taken).
 */
function rewardOf(credit: Doc<'affiliateCredits'>, lines: readonly Line[], estimate: number): { reward: number; state: FriendRow['rewardState']; issued: boolean } {
	const own = lines.filter(line => line.kind !== 'milestone');
	const total = own.reduce((sum, line) => sum + line.amount, 0);
	// Over the yearly cap: released at ฿0, so the credit is void, but the friend did stay.
	if (own.length && total <= 0 && own.some(line => line.note === 'cap_reached')) return { reward: 0, state: 'capped', issued: false };
	if (credit.stage === 'void') return { reward: 0, state: 'cancelled', issued: false };
	if (!own.length) return { reward: credit.expected || estimate, state: 'waiting', issued: false };
	// Issued, or settled against spent credit the guest owed (no voucher, but the reward counted).
	const issued = own.some(line => line.voucherId !== undefined || line.settledAt !== undefined) && total > 0;
	if (total <= 0) return { reward: 0, state: 'cancelled', issued: false };
	return { reward: total, state: issued ? 'added' : 'waiting', issued };
}

function stepOf(credit: Doc<'affiliateCredits'>, booking: Doc<'bookings'> | null, reward: ReturnType<typeof rewardOf>, today: string): FriendRow['step'] {
	if (reward.state === 'capped') return 'stayed';
	if (credit.stage === 'void') return 'cancelled';
	if (reward.issued) return 'credit';
	if (credit.completedAt !== undefined) return 'stayed';
	if (booking) {
		const state = stayState(booking, today);
		if (state === 'completed') return 'stayed';
		if (state === 'in_house') return 'staying';
	}
	return 'booked';
}

async function saleWhat(ctx: QueryCtx, credit: Doc<'affiliateCredits'>, booking: Doc<'bookings'> | null) {
	if (booking) {
		const property = await ctx.db.get(booking.propertyId);
		return `${property?.name ?? 'Stay'} · ${booking.nights} ${booking.nights === 1 ? 'night' : 'nights'}`;
	}
	const category = credit.parts?.find(part => part.amount > 0)?.category;
	return category === 'spa' ? 'Spa' : category === 'dining' ? 'Dining' : 'Visit';
}

/**
 * The friends a guest (all their records) invited, newest first, with the reward and credit totals.
 * `staff` adds what was booked and the arrival date.
 */
export async function inviteFriends(
	ctx: QueryCtx, customerIds: readonly Id<'customers'>[], settings: ProgrammeSettings, options: { staff: boolean }, now = Date.now(),
): Promise<FriendsView> {
	const today = resortTodayIso(now);
	const ids = new Set<string>(customerIds);
	const credits: Doc<'affiliateCredits'>[] = [];
	const lines: Line[] = [];
	const vouchers: Doc<'vouchers'>[] = [];
	let more = false;
	for (const customerId of customerIds) {
		const rows = await ctx.db.query('affiliateCredits')
			.withIndex('by_inviterCustomerId_and_createdAt', q => q.eq('inviterCustomerId', customerId)).order('desc').take(FRIENDS + 1);
		more ||= rows.length > FRIENDS;
		// Only friends this guest's invite won: a partner's sale or a refused invite isn't theirs to see.
		credits.push(...rows.slice(0, FRIENDS).filter(row => row.payee?.kind === 'guest' && ids.has(row.payee.customerId)));
		lines.push(...await ctx.db.query('referralLedger').withIndex('by_customerId_and_createdAt', q => q.eq('customerId', customerId)).take(LINES));
		vouchers.push(...await ctx.db.query('vouchers')
			.withIndex('by_customerId_and_sourceKind_and_branchId', q => q.eq('customerId', customerId).eq('source.kind', 'referral')).take(VOUCHERS));
	}
	credits.sort((a, b) => b.createdAt - a.createdAt);
	const byCredit = new Map<string, Line[]>();
	for (const line of lines) byCredit.set(line.creditId, [...(byCredit.get(line.creditId) ?? []), line]);
	const voucherAt = new Map<string, number>(vouchers.map(voucher => [voucher._id, voucher._creationTime]));
	const estimate = settings.invites.reward.kind === 'fixed' ? settings.invites.reward.amount : 0;

	const friends: FriendRow[] = [];
	for (const credit of credits.slice(0, FRIENDS)) {
		const booking = credit.bookingId ? await ctx.db.get(credit.bookingId) : null;
		const order = credit.orderId ? await ctx.db.get(credit.orderId) : null;
		const friendName = booking?.guestName ?? (order?.customerId ? (await ctx.db.get(order.customerId))?.name : undefined);
		const own = byCredit.get(credit._id) ?? [];
		const reward = rewardOf(credit, own, estimate);
		const issuedAt = own.filter(line => line.voucherId || line.settledAt).map(line => (line.voucherId && voucherAt.get(line.voucherId)) || line.settledAt || line.createdAt);
		friends.push({
			id: credit._id,
			initial: nameInitial(friendName),
			kind: booking ? 'stay' : 'visit',
			step: stepOf(credit, booking, reward, today),
			bookedAt: credit.createdAt,
			...(credit.completedAt !== undefined ? { stayedAt: credit.completedAt } : {}),
			...(reward.issued && issuedAt.length ? { creditAt: Math.max(...issuedAt) } : {}),
			...(credit.releaseAt !== undefined && reward.state === 'waiting' ? { releaseAt: credit.releaseAt } : {}),
			reward: reward.reward,
			rewardState: reward.state,
			...(options.staff ? { what: await saleWhat(ctx, credit, booking), ...(booking ? { stayOn: booking.checkIn } : {}) } : {}),
		});
	}

	// The ledger's own counts (ledgerLines guestBook): a friend counts while their reward stands.
	const totals = new Map<string, { total: number; firstAt: number }>();
	const milestoneHeld = new Map<number, number>();
	for (const line of lines) {
		if (line.kind === 'milestone') {
			const friendsAt = Number(/^milestone_(\d+)$/.exec(line.note ?? '')?.[1] ?? Number.NaN);
			if (Number.isFinite(friendsAt)) milestoneHeld.set(friendsAt, (milestoneHeld.get(friendsAt) ?? 0) + line.amount);
			continue;
		}
		const entry = totals.get(line.creditId) ?? { total: 0, firstAt: line.createdAt };
		entry.total += line.amount;
		totals.set(line.creditId, entry);
	}
	const yearFrom = resortYear(now).from;
	const standing = [...totals.values()].filter(entry => entry.total > 0);
	const { given, used } = await referralVoucherTotals(ctx, vouchers);
	return {
		friends,
		more: more || credits.length > FRIENDS,
		rewarded: standing.length,
		rewardsThisYear: standing.filter(entry => entry.firstAt >= yearFrom).length,
		capPerYear: settings.invites.capPerYear,
		milestones: [...settings.invites.milestones].sort((a, b) => a.friends - b.friends)
			.map(milestone => ({ friends: milestone.friends, bonus: milestone.bonus, reached: (milestoneHeld.get(milestone.friends) ?? 0) > 0 })),
		credit: {
			given,
			waiting: friends.filter(friend => friend.rewardState === 'waiting').reduce((sum, friend) => sum + friend.reward, 0),
			used,
			latestAt: vouchers.length ? Math.max(...vouchers.map(voucher => voucher._creationTime)) : null,
			validMonths: settings.invites.validMonths,
			usableAt: settings.invites.usableAt,
		},
	};
}

/** The first name of whoever invited this customer to their latest invited stay or order, if any. */
export async function invitedBy(ctx: QueryCtx, customerIds: readonly Id<'customers'>[]) {
	let latest: { firstName: string; at: number } | null = null;
	for (const customerId of customerIds) {
		const stays = await ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', customerId)).order('desc').take(INVITED_BY);
		const orders = await ctx.db.query('orders').withIndex('by_customerId_and_paidAt', q => q.eq('customerId', customerId)).order('desc').take(INVITED_BY);
		for (const sale of [...stays, ...orders]) {
			const invite = sale.promotion?.invite;
			if (invite && (!latest || sale._creationTime > latest.at)) latest = { firstName: invite.firstName, at: sale._creationTime };
		}
	}
	return latest?.firstName ?? null;
}
