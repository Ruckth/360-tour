import { v, ConvexError } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { requireCustomerFeature, staffMutation, type StaffActor } from '../../auth/model';
import { readCommerceSettings } from '../../commerce/model';
import { membershipsOn } from '../../shared/membership';
import { unpaidStaySpa } from '../../shared/stayMoney';
import { readStayAppointments, MAX_STAY_APPOINTMENTS } from '../../services/model';
import { paymentGet } from '../private/paymentAttempt';
import { openShopOrder } from '../private/stayPaymentRouting';
import { openOrderCharging } from '../private/orderLinks';
import { reachReader, requireReach } from '../private/customerScope';
import { stayMember } from '../private/stayMember';
import { putPayer } from '../private/putPayer';
import { openSourceOrder } from '../private/sourceModel';
import { editableOrder, attachTo, appointmentAttachable } from '../private/orderModel';
import { paymentLocked } from '../private/orderPaymentClaim';

/**
 * Opens the stay and attaches its appointments atomically, using the ordinary checkout guards.
 * `customerId`: collected from that customer's visit page; the bill gets them as Money's "Take payment" would.
 */
export const openStayCheckout = staffMutation({
  capability: 'checkout',
	args: { bookingId: v.id('bookings'), customerId: v.optional(v.id('customers')) },
	handler: async (ctx, { bookingId, customerId }) => {
		if (customerId) {
			requireCustomerFeature('visit');
			// Refused before anything is opened, for someone who isn't theirs to open as for nobody at all.
			await requireReach(ctx, ctx.staff, customerId, { created: true });
		}
		const opened = await openStay(ctx, bookingId, ctx.staff);
		const payer = customerId ?? await memberOnStay(ctx, bookingId, ctx.staff);
		if (payer) await putPayer(ctx, opened.orderId, payer, ctx.staff);
		return opened;
	}
});

/** The stay's own guest when that gives them their member price, so the bill asks what "Balance due" says. */
async function memberOnStay(ctx: MutationCtx, bookingId: Id<'bookings'>, actor: StaffActor) {
	const booking = await ctx.db.get(bookingId);
	if (!booking?.customerId || !membershipsOn(await readCommerceSettings(ctx))) return undefined;
	const { unpaid } = unpaidStaySpa(await readStayAppointments(ctx, bookingId), booking.currency);
	const member = await stayMember(ctx, booking, unpaid);
	return member && await reachReader(ctx, actor).customer(member.customerId) ? member.customerId : undefined;
}

async function openStay(ctx: MutationCtx, bookingId: Id<'bookings'>, actor: StaffActor) {
		const appointments = await readStayAppointments(ctx, bookingId);
		if (appointments.length > MAX_STAY_APPOINTMENTS) {
			throw new ConvexError(`This stay has more than ${MAX_STAY_APPOINTMENTS} appointments. Review them in checkout individually.`);
		}
		const opened = await openSourceOrder(ctx, { bookingId }, actor);
		const added: Id<'appointments'>[] = [];
		const skipped: Array<{ appointmentId: Id<'appointments'>; reason: string }> = [];
    if ('roomOrderId' in opened) {
      const route = { roomOrderId: opened.roomOrderId, shopOrderId: opened.shopOrderId };
      let shop = await openShopOrder(ctx, bookingId, route, actor.email, false);
      for (const appointment of appointments) {
        const source = { appointmentId: appointment._id };
        if (await openOrderCharging(ctx, source)) continue;
        if (!appointmentAttachable(appointment)) {
          skipped.push({ ...source, reason: 'This appointment has nothing left to pay' });
          continue;
        }
        shop ??= await openShopOrder(ctx, bookingId, route, actor.email, true);
        if (!shop || paymentLocked(shop)) {
          skipped.push({ ...source, reason: 'Resolve the payment in progress before attaching this visit.' });
          continue;
        }
        const reason = await attachTo(ctx, shop, source, actor, true);
        if (reason) skipped.push({ ...source, reason });
        else added.push(appointment._id);
      }
      const room = opened.orderId === route.roomOrderId ? await paymentGet(ctx, route.roomOrderId) : null;
      return { ...opened, orderId: room?.status === 'draft' ? room._id : shop?._id ?? opened.orderId,
        shopOrderId: shop?._id ?? route.shopOrderId, added, skipped };
    }
    const current = await paymentGet(ctx, opened.orderId);
    if (current && paymentLocked(current)) return { orderId: opened.orderId, added, skipped };
    const order = await editableOrder(ctx, opened.orderId, actor);
		for (const appointment of appointments) {
			const reason = await attachTo(ctx, order, { appointmentId: appointment._id }, actor, true);
			if (reason) skipped.push({ appointmentId: appointment._id, reason });
			else added.push(appointment._id);
		}
		return { orderId: opened.orderId, added, skipped };
}
