import type { Doc } from '../../_generated/dataModel';
import { appointmentMoney } from '../../shared/appointmentMoney';
import { bookingBalance, bookingChargeTotal, lineBalance, roundMoney, type PricedLine } from '../../shared/orderMath';
import { stayMoney } from '../../shared/stayMoney';

/**
 * What a stay's nights or a visit still cost: the one answer behind every "due" (Today, Hotel, the stay, the
 * customer, To chase), so each says what the bill asks. On an open bill it is that row's net, with its discounts
 * and coupon, at the price the stay or visit has now; on none, what is owed after its own deposit. A leaf: no
 * commerce, booking or service import, so pos/model can export it.
 */
type OnBill = { line: Doc<'orderLines'>; addOns?: readonly Doc<'orderLines'>[] } | null;

export function villaDue(booking: Doc<'bookings'>, onBill: OnBill) {
	const { owed } = stayMoney(booking);
	return onBill && owed > 0 ? lineBalance({ ...onBill.line, unitPrice: bookingChargeTotal(booking), deposit: bookingBalance(booking).paid }) : owed;
}

/**
 * The visit and each add-on with it, as rows of a bill. An add-on not on its bill yet (added since) counts at its
 * price. `member`: the member discount the bill would give, for a visit on none, or on one nobody pays yet.
 */
export function visitDue(visit: Doc<'appointments'>, onBill: OnBill, member?: PricedLine['memberDiscount']) {
	const { owed } = appointmentMoney(visit);
	// One with a price range is paid on the appointment, never on a bill.
	if (owed <= 0 || visit.rangeOffer) return owed;
	const priced = (line: PricedLine) => lineBalance({ ...line, ...(member ? { memberDiscount: member } : {}) });
	const line: PricedLine = onBill?.line ?? { unitPrice: visit.price, qty: 1 };
	return (visit.addOns ?? []).reduce((sum, addOn) => {
		const row: PricedLine = onBill?.addOns?.find(row => row.serviceAddOnId === addOn.addOnId) ?? { unitPrice: addOn.price, qty: 1, memberDiscount: onBill?.line.memberDiscount };
		return roundMoney(sum + priced({ ...row, unitPrice: addOn.price }));
	}, priced({ ...line, ...(onBill?.line.coverage ? {} : { unitPrice: visit.price }) }));
}
