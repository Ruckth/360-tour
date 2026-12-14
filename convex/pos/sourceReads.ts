import { ConvexError, v } from 'convex/values';
import type { Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { staffQuery, type StaffActor } from '../auth/model';
import { appointmentMoney } from '../services/model';
import { bookingRevision } from '../shared/bookingMoney';
import { openOrderCharging, type OrderSource } from './private/orderLinks';
import { bookingBalance, bookingChargeTotal, lineNet, orderTitle } from '../shared/orderMath';
import { resortLocalParts } from '../shared/time';
import { ATTACH_SCAN, LINK_TARGET, appointmentAttachable, bookedServiceName, bookingCheckoutBlock, bookingClosed, bookingPayable, tripStayView } from './private/orderModel';
import { appointmentLinkProblem, bookingLinkProblem } from './private/paidLinkModel';
import { attachContacts, contactBookings, findSources } from './private/sourceModel';
import { assertReceiptCorrectionSupported } from './private/orderLifecycle';
import { canAccessCheckoutOrderBranch, canReadCheckoutOrder, requireCashierAction } from './private/checkoutAccess';

async function attachmentOrder(ctx: QueryCtx, actor: StaffActor, orderId?: Id<'orders'>) {
	if (!orderId) return null;
	const order = await ctx.db.get(orderId);
	if (!canReadCheckoutOrder(actor, order)) throw new ConvexError('Order not found');
	return order;
}

/** Whether this contact lookup reached its result limit/exhausted its bounded scans. */
export const attachLookupStatus = staffQuery({
  capability: 'checkout',
	args: { orderId: v.optional(v.id('orders')), query: v.optional(v.string()) },
	handler: async (ctx, args) => {
		const order = await attachmentOrder(ctx, ctx.staff, args.orderId);
		const bookings = await contactBookings(ctx, await attachContacts(ctx, order, args.query));
		return { complete: bookings.complete, ...(!bookings.complete ? { bookingsIncomplete: true } : {}) };
	}
});

/**
 * Unpaid stays and appointments staff can add to an order: the order's own booking (and its
 * appointments), the linked customer's bookings and appointments by exact phone digits or email,
 * and anything matching `query` (booking or appointment reference, phone digits in any
 * formatting, email in any case, or guest name). Nothing is added automatically.
 */
export const listAttachable = staffQuery({
  capability: 'checkout',
	args: { orderId: v.optional(v.id('orders')), query: v.optional(v.string()) },
	handler: async (ctx, args) => {
		const order = await attachmentOrder(ctx, ctx.staff, args.orderId);
		const { bookings, appointments } = await findSources(ctx, order, args.query);
		const charging = async (source: OrderSource, unavailableReason: string | null) => {
			const other = await openOrderCharging(ctx, source);
			if (other && !canAccessCheckoutOrderBranch(ctx.staff, other)) {
				return { onOrder: null, unavailableReason: 'Already on another order.' };
			}
			return { onOrder: other ? { _id: other._id, title: orderTitle(other.orderNumber) } : null, unavailableReason };
		};
		const rows = [];
		for (const booking of bookings.values()) {
			if (!bookingPayable(booking)) continue;
			const property = await ctx.db.get(booking.propertyId);
			rows.push({
				kind: 'booking' as const,
				id: booking._id as string,
				name: `Stay · ${property?.name ?? 'Villa'}`,
				detail: `${booking.checkIn} → ${booking.checkOut}${booking.confirmationCode ? ` · ${booking.confirmationCode}` : ''}`,
				guestName: booking.guestName,
				price: bookingChargeTotal(booking),
				currency: booking.currency,
				deposit: bookingBalance(booking).paid,
				...await charging({ bookingId: booking._id }, bookingCheckoutBlock(booking)),
			});
		}
		for (const appointment of appointments.values()) {
			if (!appointmentAttachable(appointment)) continue;
			const { date, time } = resortLocalParts(appointment.start);
			rows.push({
				kind: 'appointment' as const,
				id: appointment._id as string,
				name: await bookedServiceName(ctx, appointment),
				detail: `${date} ${time} · ${appointment.confirmationCode}`,
				guestName: appointment.guestName,
				price: appointment.price,
				currency: appointment.currency,
				deposit: 0,
				...await charging({ appointmentId: appointment._id }, null),
			});
		}
		return rows;
	}
});

/**
 * Appointments (for a service row) or stays (for a room row) a paid row can be linked to, found as
 * Add booking finds them (the order's customer, its own booking, `query`), each with the reason it
 * can't take this row, or null. Read-only; linkPaidLine checks everything again.
 */
export const linkCandidates = staffQuery({
  capability: 'checkout',
	args: { orderId: v.id('orders'), lineId: v.id('orderLines'), query: v.optional(v.string()) },
	handler: async (ctx, args) => {
		const actor = ctx.staff;
		await requireCashierAction(ctx, actor, 'paymentFix');
		const order = await ctx.db.get(args.orderId);
		if (!canReadCheckoutOrder(actor, order)) throw new ConvexError('Order not found');
		const line = await ctx.db.get(args.lineId);
		if (!order || order.status !== 'paid' || !line || line.orderId !== order._id) return null;
		await assertReceiptCorrectionSupported(ctx, order);
		if (!LINK_TARGET[line.kind] || line.fee) return null;
		const amount = lineNet(line);
		const { bookings, appointments } = await findSources(ctx, order, args.query);
		const rows: Array<{
			kind: 'appointment' | 'booking'; id: string; name: string; detail: string; reference?: string; guestName: string; price: number; owed: number;
			currency: string; date: string | null; revision: number; problem: string | null;
		}> = [];
		if (LINK_TARGET[line.kind] === 'appointment') {
			for (const appointment of appointments.values()) {
				if (appointment.paymentStatus === 'refunded') continue;
				const { date, time } = resortLocalParts(appointment.start);
				rows.push({
					kind: 'appointment', id: appointment._id, name: await bookedServiceName(ctx, appointment), detail: `${date} ${time} · ${appointment.confirmationCode}`, reference: appointment.confirmationCode,
					guestName: appointment.guestName, price: appointment.price, owed: appointmentMoney(appointment).owed, currency: appointment.currency,
					date, revision: appointment.revision ?? 0, problem: await appointmentLinkProblem(ctx, line, appointment)
				});
			}
		} else {
			for (const booking of bookings.values()) {
				if (bookingClosed(booking)) continue;
				const property = await ctx.db.get(booking.propertyId);
				rows.push({
					kind: 'booking', id: booking._id, name: `Stay · ${property?.name ?? 'Villa'}`,
					detail: `${booking.checkIn} → ${booking.checkOut}${booking.confirmationCode ? ` · ${booking.confirmationCode}` : ''}`, reference: booking.confirmationCode,
					guestName: booking.guestName, price: bookingChargeTotal(booking), owed: Math.max(bookingBalance(booking).owed, 0), currency: booking.currency,
					date: booking.checkIn, revision: bookingRevision(booking), problem: await bookingLinkProblem(ctx, order, line, booking, amount)
				});
			}
		}
		// Linkable ones first; the rest show why not.
		return rows.sort((a, b) => Number(a.problem !== null) - Number(b.problem !== null)).slice(0, ATTACH_SCAN);
	}
});

/**
 * Live (non-cancelled) stays that a desk stay add-on order can reference (`orders.tripBookingId`, D2).
 * Includes already-paid stays as well as stays with a balance, because stay add-ons are a separate sale
 * that never charges the stay.
 */
export const listStayReferences = staffQuery({
	capability: 'checkout',
	args: { orderId: v.optional(v.id('orders')), query: v.optional(v.string()) },
	handler: async (ctx, args) => {
		const order = await attachmentOrder(ctx, ctx.staff, args.orderId);
		const contacts = await attachContacts(ctx, order, args.query);
		const found = new Map<Id<'bookings'>, NonNullable<Awaited<ReturnType<typeof tripStayView>>>>();
		const bookingIds = new Set<Id<'bookings'>>();
		if (order?.tripBookingId) bookingIds.add(order.tripBookingId);
		if (order?.bookingId) bookingIds.add(order.bookingId);

		const searches: Array<Promise<Array<{ _id: Id<'bookings'>; status: string }>>> = [];
		const { phones, emails, text } = contacts;
		for (const digits of phones) {
			searches.push(ctx.db.query('bookings').withIndex('by_guestPhoneDigits', (q) => q.eq('guestPhoneDigits', digits)).order('desc').take(ATTACH_SCAN));
		}
		for (const email of emails) {
			searches.push(ctx.db.query('bookings').withIndex('by_guestEmailNormalized', (q) => q.eq('guestEmailNormalized', email)).order('desc').take(ATTACH_SCAN));
		}
		if (text.length >= 2) {
			const code = text.toUpperCase();
			searches.push(
				ctx.db.query('bookings').withIndex('by_confirmationCode', (q) => q.eq('confirmationCode', code)).take(5),
				ctx.db.query('bookings').withSearchIndex('search_guestName', (q) => q.search('guestName', text)).take(ATTACH_SCAN),
			);
		} else if (!bookingIds.size && !phones.size && !emails.size) {
			searches.push(
				ctx.db.query('bookings').withIndex('by_status_createdAt', (q) => q.eq('status', 'confirmed')).order('desc').take(ATTACH_SCAN),
			);
		}

		for (const batch of await Promise.all(searches)) {
			for (const booking of batch) {
				if (booking.status === 'cancelled') continue;
				bookingIds.add(booking._id);
			}
		}

		for (const bookingId of [...bookingIds].slice(0, ATTACH_SCAN)) {
			const booking = await ctx.db.get(bookingId);
			if (!booking || booking.status === 'cancelled') continue;
			const view = await tripStayView(ctx, booking._id);
			if (view) found.set(booking._id, view);
		}
		return [...found.values()];
	}
});
