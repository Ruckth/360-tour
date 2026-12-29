import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readCommerceSettings } from '../../commerce/model';
import { openLineCharging, stayMember } from '../../pos/model';
import { MAX_STAY_APPOINTMENTS, readStayAppointments } from '../../services/model';
import { memberShares, membershipsOn } from '../../shared/membership';
import { lineNet, roundMoney } from '../../shared/orderMath';
import { stayMoney, unpaidStaySpa } from '../../shared/stayMoney';

type Ctx = QueryCtx | MutationCtx;

/** Whether member prices apply, asked once a call and only when a stay has unpaid spa of a member. */
export function memberPrices(ctx: Ctx) {
	let on: Promise<boolean> | undefined;
	return () => on ??= readCommerceSettings(ctx).then(membershipsOn);
}

/**
 * The one reader of what a stay still owes: the villa plus its spa not paid yet. "Balance due" on Today,
 * Hotel, the stay and the customer, and the warning at check-out, all read this. Each visit counts at what
 * Checkout asks for it now: its row on an open bill, less the stay's guest's member discount.
 * A cancelled stay, or one whose payment failed, has nothing to take.
 */
export async function stayDue(ctx: Ctx, booking: Doc<'bookings'>, on: () => Promise<boolean> = memberPrices(ctx), rows?: readonly Doc<'appointments'>[]) {
	const chargeable = booking.status !== 'cancelled' && booking.paymentStatus !== 'failed';
	const owed = chargeable ? stayMoney(booking).owed : 0;
	const byVisit = new Map<Id<'appointments'>, number>();
	if (!chargeable) return { owed, spa: 0, due: 0, byVisit, complete: true };
	const found = rows ?? await readStayAppointments(ctx, booking._id);
	const unpaid = unpaidStaySpa(found.slice(0, MAX_STAY_APPOINTMENTS), booking.currency).unpaid;
	const member = unpaid.length && booking.customerId && await on() ? await stayMember(ctx, booking, unpaid) : null;
	await Promise.all(unpaid.map(async visit => {
		const charging = await openLineCharging(ctx, { appointmentId: visit._id });
		const line = charging?.line ?? { _id: visit._id, kind: 'appointment' as const, unitPrice: visit.price, qty: 1 };
		// A bill with a payer already has their price; nobody's gets the guest when payment is taken from the stay.
		const share = member && !charging?.order.customerId ? memberShares([line], member.memberships).get(line._id) : undefined;
		byVisit.set(visit._id, lineNet(share ? { ...line, memberDiscount: share } : line));
	}));
	const spa = roundMoney([...byVisit.values()].reduce((sum, amount) => sum + amount, 0));
	return { owed, spa, due: roundMoney(owed + spa), byVisit, complete: found.length <= MAX_STAY_APPOINTMENTS };
}
