import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readCommerceSettings } from '../../commerce/model';
import { openLineCharging, samePerson, stayMember, villaDue, visitDue } from '../../pos/model';
import { MAX_STAY_APPOINTMENTS, readStayAppointments } from './stayAppointments';
import { memberShares, membershipsOn } from '../../shared/membership';
import { roundMoney } from '../../shared/orderMath';
import { stayMoney } from '../../shared/stayMoney';
import { resortDayRange } from '../../shared/time';
import { stayLeftAt, visitOwed, visitUnmarked } from '../../shared/visitOwed';

type Ctx = QueryCtx | MutationCtx;
type Visit = Doc<'appointments'>;
type OnBill = Awaited<ReturnType<typeof openLineCharging>>;

/** Whether member prices apply, asked once a call and only when a stay has unpaid spa of a member. */
export function memberPrices(ctx: Ctx) {
	let on: Promise<boolean> | undefined;
	return () => on ??= readCommerceSettings(ctx).then(membershipsOn);
}

/**
 * The one reader of what a stay still owes: the villa plus its spa owed today (visitOwed), each at what its
 * bill asks (villaDue, visitDue). "Balance due" on Today, Hotel, the stay and the customer, the warning at
 * check-out and what Take payment puts on the bill all come from here. A visit on a bill another customer pays
 * is theirs, unless that bill is this stay's. A cancelled stay, or one whose payment failed, has nothing to take.
 */
export async function stayDue(ctx: Ctx, booking: Doc<'bookings'>, { on = memberPrices(ctx), rows, now = Date.now() }: { on?: () => Promise<boolean>; rows?: readonly Visit[]; now?: number } = {}) {
	const byVisit = new Map<Id<'appointments'>, number>();
	/** Visits another customer's bill takes. */
	const elsewhere = new Set<Id<'appointments'>>();
	const none = { villa: 0, spa: 0, due: 0, booked: 0, apart: 0, byVisit, elsewhere, unmarked: [] as Visit[], payer: undefined, complete: true };
	if (booking.status === 'cancelled' || booking.paymentStatus === 'failed') return none;
	const [found, room] = await Promise.all([rows ?? readStayAppointments(ctx, booking._id), stayMoney(booking).owed > 0 ? openLineCharging(ctx, { bookingId: booking._id }) : null]);
	const villa = villaDue(booking, room);
	const day = resortDayRange(now), leftAt = stayLeftAt(booking);
	const open = await Promise.all(found.slice(0, MAX_STAY_APPOINTMENTS)
		.filter(visit => visit.currency === booking.currency && (visitOwed(visit, day, leftAt) || visitUnmarked(visit, day.end)))
		.map(async visit => ({ visit, onBill: await openLineCharging(ctx, { appointmentId: visit._id }) })));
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
	const member = onStay.length && booking.customerId && await on() ? await stayMember(ctx, booking, onStay.map(({ visit }) => visit)) : null;
	let booked = 0, apart = 0;
	for (const row of owed) {
		const { visit, onBill } = row;
		// A bill with a payer already has their price; nobody's gets the guest when payment is taken from the stay.
		const share = member && onStay.includes(row) && !onBill?.order.customerId ? memberShares([{ _id: visit._id, kind: 'appointment' }], member.memberships).get(visit._id) : undefined;
		const due = visitDue(visit, onBill, share);
		byVisit.set(visit._id, due);
		if (visit.status === 'booked') booked += due;
		if (visit.rangeOffer) apart += due;
	}
	const spa = roundMoney([...byVisit.values()].reduce((sum, amount) => sum + amount, 0));
	return {
		villa, spa, due: roundMoney(villa + spa),
		/** Of `spa`: still booked for today, so asked about at check-out instead of charged. */
		booked,
		/** Of `spa`: taken on the appointment itself, never at Checkout. */
		apart,
		byVisit, elsewhere,
		/** Visits up to today that nobody marked done or no-show. */
		unmarked: mine.filter(({ visit }) => visitUnmarked(visit, day.end)).map(({ visit }) => visit).sort((a, b) => a.start - b.start),
		/** The guest, when Take payment puts them on the bill for their member price. */
		payer: member?.customerId,
		complete: found.length <= MAX_STAY_APPOINTMENTS,
	};
}
