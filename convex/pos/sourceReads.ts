import { ConvexError, v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { staffQuery, type StaffActor } from '../auth/model';
import { appointmentMoney } from '../services/model';
import { seenOnArg } from '../shared/customerToday';
import { bookingRevision } from '../shared/bookingMoney';
import { openOrderCharging, type OrderSource } from './private/orderLinks';
import { bookingBalance, bookingChargeTotal, lineNet, orderTitle } from '../shared/orderMath';
import { resortLocalParts, resortTodayIso } from '../shared/time';
import { ATTACH_SCAN, LINK_TARGET, appointmentAttachable, bookedServiceName, bookingCheckoutBlock, bookingClosed, bookingPayable, orderReads, stayAddOnUsedByStay, tripStayView } from './private/orderModel';
import { appointmentLinkProblem, bookingLinkProblem } from './private/paidLinkModel';
import { openSources } from './private/customerScope';
import { attachContacts, contactBookings, findSources } from './private/sourceModel';
import { assertReceiptCorrectionSupported } from './private/orderLifecycle';
import { canAccessCheckoutOrderBranch, canReadCheckoutOrder, requireCashierAction } from './private/checkoutAccess';
import { visitCost } from '../shared/serviceAddOns';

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
	args: { orderId: v.optional(v.id('orders')), query: v.optional(v.string()), ...seenOnArg },
	handler: async (ctx, args) => {
		const order = await attachmentOrder(ctx, ctx.staff, args.orderId);
		const { bookings, appointments } = await openSources(ctx, ctx.staff, order, await findSources(ctx, order, args.query));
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
				price: visitCost(appointment),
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
	args: { orderId: v.id('orders'), lineId: v.id('orderLines'), query: v.optional(v.string()), ...seenOnArg },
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
		const { bookings, appointments } = await openSources(ctx, ctx.staff, order, await findSources(ctx, order, args.query));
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
					guestName: appointment.guestName, price: visitCost(appointment), owed: appointmentMoney(appointment).owed, currency: appointment.currency,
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
 * that never charges the stay. Deduplicates booking reads and prioritizes in-house / upcoming stays when
 * search is empty.
 */
export const listStayReferences = staffQuery({
	capability: 'checkout',
	args: { orderId: v.optional(v.id('orders')), query: v.optional(v.string()), ...seenOnArg },
	handler: async (ctx, args) => {
		const order = await attachmentOrder(ctx, ctx.staff, args.orderId);
		const contacts = await attachContacts(ctx, order, args.query);
		const pinnedIds = new Set<Id<'bookings'>>();
		if (order?.tripBookingId) pinnedIds.add(order.tripBookingId);
		if (order?.bookingId) pinnedIds.add(order.bookingId);

		const { phones, emails, text } = contacts;
		const emptySearch = text.length < 2 && !pinnedIds.size && !phones.size && !emails.size;
		// eslint-disable-next-line convex-queries/no-clock -- which stays are in the house or still to come; asked again each day through `seenOn`
		const today = resortTodayIso();
		const searches: Array<Promise<Array<Doc<'bookings'>>>> = [];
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
		} else if (emptySearch) {
			// Prioritize in-house and upcoming arriving confirmed stays, with recent confirmed stays as fallback.
			searches.push(
				ctx.db.query('bookings').withIndex('by_status_checkOut', (q) => q.eq('status', 'confirmed').gte('checkOut', today)).order('asc').take(ATTACH_SCAN * 2),
				ctx.db.query('bookings').withIndex('by_status_createdAt', (q) => q.eq('status', 'confirmed')).order('desc').take(ATTACH_SCAN),
			);
		}

		const bookingsById = new Map<Id<'bookings'>, Doc<'bookings'>>();
		for (const batch of await Promise.all(searches)) {
			for (const booking of batch) {
				if (booking.status === 'cancelled' || bookingsById.has(booking._id)) continue;
				bookingsById.set(booking._id, booking);
			}
		}

		// Read any pinned order booking that wasn't already returned by a search batch (once per id).
		const missingPinned = [...pinnedIds].filter((id) => !bookingsById.has(id));
		if (missingPinned.length) {
			const fetched = await Promise.all(missingPinned.map((id) => ctx.db.get(id)));
			for (const booking of fetched) {
				if (!booking || booking.status === 'cancelled') continue;
				bookingsById.set(booking._id, booking);
			}
		}

		const candidates = [...(await openSources(ctx, ctx.staff, order, { bookings: bookingsById, appointments: new Map() })).bookings.values()];
		if (emptySearch) {
			const rank = (booking: Doc<'bookings'>) => {
				const inHouse = booking.stayStatus === 'checked_in' || (booking.checkIn <= today && booking.checkOut > today);
				if (inHouse) return 0;
				if (booking.checkIn >= today) return 1;
				return 2;
			};
			candidates.sort((a, b) => {
				const ra = rank(a);
				const rb = rank(b);
				if (ra !== rb) return ra - rb;
				if (ra === 0) return a.checkOut.localeCompare(b.checkOut) || a.checkIn.localeCompare(b.checkIn);
				if (ra === 1) return a.checkIn.localeCompare(b.checkIn) || a.checkOut.localeCompare(b.checkOut);
				return b.checkOut.localeCompare(a.checkOut);
			});
		} else if (pinnedIds.size) {
			candidates.sort((a, b) => Number(pinnedIds.has(b._id)) - Number(pinnedIds.has(a._id)));
		}

		const reads = orderReads(ctx);
		const results: NonNullable<Awaited<ReturnType<typeof tripStayView>>>[] = [];
		for (const booking of candidates.slice(0, ATTACH_SCAN)) {
			const view = await tripStayView(ctx, booking, reads);
			if (view) results.push(view);
		}
		return results;
	}
});

/** Stay add-on quantities already on other active or paid orders for `tripBookingId`. */
export const stayAddOnUsage = staffQuery({
	capability: 'checkout',
	args: { tripBookingId: v.id('bookings'), excludeOrderId: v.optional(v.id('orders')) },
	handler: async (ctx, args) => {
		if (args.excludeOrderId) await attachmentOrder(ctx, ctx.staff, args.excludeOrderId);
		const booking = await ctx.db.get(args.tripBookingId);
		if (!booking || booking.status === 'cancelled') return [];
		const used = await stayAddOnUsedByStay(ctx, args.tripBookingId, {
			excludeOrderId: args.excludeOrderId,
			metered: true,
		});
		return [...used.entries()].map(([stayAddOnId, qty]) => ({ stayAddOnId, qty }));
	},
});
