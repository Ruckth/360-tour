import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readCommerceSettings } from '../../commerce/model';
import { goodsOf, openLineCharging, openStayExtras, openVisitCharging, samePerson, stayBills, stayMember, villaDue, visitDue, type StayBills, type StayGoods } from '../../pos/model';
import { MAX_STAY_APPOINTMENTS, readStayAppointments } from './stayAppointments';
import { memberShares, membershipsOn } from '../../shared/membership';
import { lineBalance, roundMoney } from '../../shared/orderMath';
import { stayMoney } from '../../shared/stayMoney';
import { resortDayRange } from '../../shared/time';
import { stayLeftAt, visitOwed, visitUnmarked } from '../../shared/visitOwed';

type Ctx = QueryCtx | MutationCtx;
type Visit = Doc<'appointments'>;
type OnBill = Awaited<ReturnType<typeof openVisitCharging>>;
type StillBooked = { visit: Visit; due: number; counted: boolean };

/** Whether member prices apply, asked once a call and only when a stay has unpaid spa of a member. */
export function memberPrices(ctx: Ctx) {
	let on: Promise<boolean> | undefined;
	return () => on ??= readCommerceSettings(ctx).then(membershipsOn);
}

/**
 * The one reader of what a stay still owes: the villa, its spa owed today (visitOwed) and the extras sold for it
 * (breakfast, a pick-up), each at what its bill asks (villaDue, visitDue, openStayExtras). "Balance due" on Today,
 * Hotel, the stay and the customer, the warning at check-out and what Take payment puts on the bill all come from
 * here. A visit on a bill another customer pays is theirs, unless that bill is this stay's. A cancelled stay, or one whose payment failed, has nothing to take.
 * `ahead`: also look for visits of other days on that bill (`stillBooked`), for the screens with Take payment.
 */
export async function stayDue(ctx: Ctx, booking: Doc<'bookings'>, { on = memberPrices(ctx), rows, now = Date.now(), ahead = false, bills }: { on?: () => Promise<boolean>; rows?: readonly Visit[]; now?: number; ahead?: boolean; bills?: StayBills } = {}) {
	const byVisit = new Map<Id<'appointments'>, number>();
	/** Visits another customer's bill takes. */
	const elsewhere = new Set<Id<'appointments'>>();
	const none = { villa: 0, spa: 0, extras: 0, due: 0, booked: 0, apart: 0, extrasApart: 0, byVisit, elsewhere, unmarked: [] as Visit[], stillBooked: [] as StillBooked[], payer: undefined, goods: { taken: null, apart: [] } as StayGoods, complete: true };
	if (booking.status === 'cancelled' || booking.paymentStatus === 'failed') return none;
	const [found, room, read] = await Promise.all([rows ?? readStayAppointments(ctx, booking._id), stayMoney(booking).owed > 0 ? openLineCharging(ctx, { bookingId: booking._id }) : null, bills ?? stayBills(ctx, booking._id)]);
	const villa = villaDue(booking, room);
	const goods = await openStayExtras(ctx, booking, room?.order ?? null, read);
	const day = resortDayRange(now), leftAt = stayLeftAt(booking);
	const open = await Promise.all(found.slice(0, MAX_STAY_APPOINTMENTS)
		.filter(visit => visit.currency === booking.currency && (visitOwed(visit, day, leftAt) || visitUnmarked(visit, ahead ? Number.POSITIVE_INFINITY : day.end)))
		.map(async visit => ({ visit, onBill: await openVisitCharging(ctx, visit) })));
	/** `stays`: on the stay's own bill, or on none yet, so Take payment on the stay takes it. */
	const mine: Array<{ visit: Visit; onBill: OnBill; stays: boolean }> = [];
	for (const { visit, onBill } of open) {
		const order = onBill?.order, linked = order?.bookingId === booking._id;
		// It charges the villa, or was opened for the stay: a link one of its visits made doesn't make a friend's bill the stay's.
		const stays = !order || order._id === room?.order._id || linked && !order.implicitSourceLink;
		if (!stays && order.customerId && !(booking.customerId && await samePerson(ctx, order.customerId, booking.customerId))) elsewhere.add(visit._id);
		else mine.push({ visit, onBill, stays: stays || linked });
	}
	const owed = mine.filter(({ visit }) => visitOwed(visit, day, leftAt));
	const onStay = owed.filter(({ visit, stays }) => stays && !visit.rangeOffer);
	// A visit added to a bill somebody else pays gets their price, not the guest's.
	const theirs = !room?.order.customerId || Boolean(booking.customerId && await samePerson(ctx, room.order.customerId, booking.customerId));
	const member = theirs && onStay.length && booking.customerId && await on() ? await stayMember(ctx, booking, onStay.map(({ visit }) => visit)) : null;
	let booked = 0, apart = 0;
	// A bill with a payer already has their price; nobody's gets the guest when payment is taken from the stay.
	const priced = ({ visit, onBill, stays }: (typeof mine)[number]) => visitDue(visit, onBill, member && stays && !visit.rangeOffer && !onBill?.order.customerId
		? memberShares([{ _id: visit._id, kind: 'appointment' }], member.memberships).get(visit._id) : undefined);
	for (const row of owed) {
		const { visit } = row, due = priced(row);
		byVisit.set(visit._id, due);
		if (visit.status === 'booked') booked += due;
		if (visit.rangeOffer) apart += due;
	}
	const spa = roundMoney([...byVisit.values()].reduce((sum, amount) => sum + amount, 0));
	const sumOf = (lines: readonly Doc<'orderLines'>[], shares?: ReturnType<typeof memberShares>) => lines.reduce((sum, line) => roundMoney(sum + lineBalance(shares?.has(line._id) ? { ...line, memberDiscount: shares.get(line._id) } : line)), 0);
	const taken = goods.taken ? goodsOf(goods.taken) : [];
	// A no-show fee on a bill of its own is that bill's: it is no extra.
	const extrasApart = roundMoney(goods.apart.reduce((sum, bill) => sum + sumOf(goodsOf(bill).filter(line => !line.fee)), 0));
	const extras = roundMoney(extrasApart + sumOf(taken, member && !goods.taken?.order.customerId ? memberShares(taken, member.memberships) : undefined));
	return {
		villa, spa, extras, due: roundMoney(villa + spa + extras),
		/** Of `spa`: still booked for today, so asked about at check-out instead of charged. */
		booked,
		/** Of `spa`: taken on the appointment itself, never at Checkout. */
		apart,
		/** Of `extras`: on a bill of their own for the stay, which Take payment doesn't open. */
		extrasApart,
		/** The bills `extras` are on. */
		goods,
		byVisit, elsewhere,
		/**
		 * Visits still booked that the bill Take payment opens asks for: today's, in `spa` already, and (`ahead`)
		 * one of another day staff put on it, which isn't. Said beside the button, so its amount is the bill's.
		 */
		stillBooked: mine.filter(({ visit, onBill, stays }) => visit.status === 'booked' && !visit.rangeOffer && stays && (byVisit.has(visit._id) || onBill))
			.map((row): StillBooked => ({ visit: row.visit, due: byVisit.get(row.visit._id) ?? priced(row), counted: byVisit.has(row.visit._id) })),
		/** Visits up to today that nobody marked done or no-show. */
		unmarked: mine.filter(({ visit }) => visitUnmarked(visit, day.end)).map(({ visit }) => visit).sort((a, b) => a.start - b.start),
		/** The guest, when Take payment puts them on the bill for their member price. */
		payer: member?.customerId,
		complete: found.length <= MAX_STAY_APPOINTMENTS && goods.complete,
	};
}
