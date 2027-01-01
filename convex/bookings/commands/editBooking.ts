import { v } from 'convex/values';
import { internal } from '../../_generated/api';
import { adminMutation, requireApproval } from '../../auth/model';
import { blockBookingDates, releaseBookingDates } from '../private/availabilityWrites';
import { assertBookingRevision, cleanReason, resolveNotify } from '../../shared/bookingMoney';
import { demoCode } from '../../shared/codes';
import { stayMoney } from '../../shared/stayMoney';
import { requestStripeRows } from '../private/rangeRefunds';
import { cancelStayVisits, visitsInput } from '../private/stayVisits';
import { writeBooking } from '../private/money';
import { recordStayRefunds } from '../private/stayCorrections';
import { assertCapacity, assertStayDates, assertStayFree, cleanGuestDetails, guestLookupFields } from '../private/bookingWrites';
import { applyGuestRule, guestIdentityChanged } from '../private/guestLinks';
import { moveStayingGuests } from '../private/guestRegister';
import { assertNotOnOpenOrder, onlyToday, reachReader, requireMoveWithinReach } from '../../pos/model';
import { repriceCouponBooking } from '../../marketing/model';
import { stayDates } from '../../shared/dates';
import { archivedVillaPolicy, assertBookingEditable, assertReviewedPrice, bookingHasStayingGuests, isShorterStay, loadBooking, planBookingEditPricing, priceOverrideInput, refundInput, shorterStayReason } from '../private/stays';
import { refuse } from '../../shared/refuse';
import { CONTACT_HIDDEN } from '../../shared/customerPermissions';
import { notifyStay } from '../../notifications/model';
import { messageLanguage } from '../../shared/guestProfileOptions';
import { phoneChanged } from '../../shared/notifications/details';
import { holdsMoney, keepsNights } from '../../shared/stayHold';
import { agentNameOf, bookedThroughValidator } from '../../shared/bookedThrough';
import { cancelVisitsForUndo, feedNights, keepStaySave, STAY_UNDO_MS, stayPress } from '../private/staySaves';
import { queueLifecycleGuestEmail } from '../private/deliveryJobs';

/**
 * Changes a booking's villa, dates, guest count, guest details or price in one transaction.
 * The price changes only when the stay does: nights already booked keep their price when it moves or
 * gets longer and only new nights take today's (another villa has its own price), unless a custom price is
 * set (`priceOverride`, with a reason) or removed (`null`, back to the villa rate). A stay with a
 * custom price must say which when its villa or dates change. Paid bookings keep what was paid,
 * so any difference shows as a balance due or a credit. The guest is emailed about stay, guest
 * count or price changes when `notifyGuest` resolves true (default: not for past stays).
 * `undoKey`: a change of the villa, dates, guests or price made on the calendar, that can be taken back with undoStay;
 * the guest then hears of it when the time for that is over. The answer says whether it can: money that went
 * back, a price range and another guest can't be undone.
 */
export const editBooking = adminMutation({
	right: 'bookings',
	args: {
		bookingId: v.id('bookings'),
		propertyId: v.id('properties'),
		checkIn: v.string(),
		checkOut: v.string(),
		guests: v.number(),
		guestName: v.string(),
		guestPhone: v.string(),
		guestEmail: v.optional(v.string()),
		expectedRevision: v.optional(v.number()),
		priceOverride: v.optional(v.union(v.null(), priceOverrideInput)),
		/** The total staff reviewed (quoteBookingEdit, or their custom price); a different saved price is refused. */
		expectedRangeVersion: v.optional(v.string()),
		expectedPrice: v.optional(v.object({ total: v.number(), currency: v.string() })),
		notifyGuest: v.optional(v.boolean()),
		/** To another villa: the guests on the register go along with the stay. Left out, a stay with registered guests keeps its villa. */
		moveGuests: v.optional(v.boolean()),
		archivedVillaReason: v.optional(v.string()),
		/** The language to write to the guest in; left out, the stored one stays. */
		guestLocale: v.optional(messageLanguage),
		/** Where the booking was made (shared/bookedThrough), null for "Not noted"; left out, what is stored stays. */
		bookedThrough: v.optional(v.union(bookedThroughValidator, v.null())),
		agentName: v.optional(v.string()),
		/** A guest leaving early: what was paid over the new price and goes back now, one row for each payment. */
		refunds: v.optional(v.array(v.object(refundInput))),
		/** A guest in the villa who leaves before the booked day. The reason is kept in the history, and for an archived villa. */
		leavingEarly: v.optional(v.object({
			reason: v.string(),
			/** Only a price-range stay: what it costs now, which is what is kept (planRangeEnd). */
			total: v.optional(v.number()),
			/** Spa visits after the new check-out that are cancelled with it. */
			visits: v.optional(visitsInput)
		})),
		undoKey: v.optional(v.string())
	},
	returns: v.union(v.null(), v.object({ undo: v.boolean() })),
	handler: async (ctx, { undoKey, ...args }) => {
		const admin = ctx.admin;
		const { save: press, done } = await stayPress(ctx, undoKey, admin.email, args);
		if (done) return { undo: true };
		const booking = await loadBooking(ctx, args.bookingId);
		// Setting a custom price, and dropping one somebody agreed with the guest.
		if (args.priceOverride || args.priceOverride === null && booking.priceOverride || args.refunds?.length) requireApproval(ctx.operationsAccess);
		// A price correction always names the revision it was reviewed against.
		assertBookingRevision(booking, args.expectedRevision, args.priceOverride !== undefined);
		assertBookingEditable(booking);
		await requireMoveWithinReach(ctx, ctx.operationsAccess, booking, { checkIn: args.checkIn, checkOut: args.checkOut });

		// Someone who can't see how to reach the guest leaves it empty, and what is stored stays.
		const contact = await reachReader(ctx, ctx.operationsAccess).guestContact(booking);
		if (!contact && (args.guestPhone.trim() || args.guestEmail?.trim())) refuse('refused', CONTACT_HIDDEN);
		const guest = cleanGuestDetails(contact ? args : { ...args, guestPhone: booking.guestPhone, guestEmail: booking.guestEmail }, { phoneOptional: true });
		const property = await ctx.db.get(args.propertyId);
		if (!property) refuse('not_found', 'Property not found');
		if (args.propertyId !== booking.propertyId && !args.moveGuests && await bookingHasStayingGuests(ctx, booking)) {
			refuse('refused', 'Remove the staying guests before moving this booking to another villa.');
		}
		const stayChanged =
			args.propertyId !== booking.propertyId || args.checkIn !== booking.checkIn || args.checkOut !== booking.checkOut;

		const shorter = isShorterStay(booking, args), leaving = args.leavingEarly, leftWhy = leaving && `Left early: ${cleanReason(leaving.reason, 'Reason')}`;
		if (leaving && (booking.status !== 'confirmed' || booking.stayStatus !== 'checked_in')) refuse('refused', 'Leaving early is for a guest who is checked in.');
		if (leaving && (!shorter || args.checkIn !== booking.checkIn)) refuse('refused', 'Choose a check-out day sooner than the booked one.');
		if (leaving && booking.rangeOffer && leaving.total === undefined) refuse('refused', 'Say what is kept for the nights slept.');

		const archivedReason = !stayChanged ? undefined : shorter ? shorterStayReason(property, args.archivedVillaReason ?? leaving?.reason) : archivedVillaPolicy(property, args.checkIn, args.archivedVillaReason);
		if (!shorter || args.guests !== booking.guests) assertCapacity(property, args.guests, { staff: true });
		// Authenticated hosts can correct historical dates and ongoing stays.
		const nights = assertStayDates(args.checkIn, args.checkOut, { allowPastCheckIn: true });

		const { pricing, priceReason, couponQuote } = await planBookingEditPricing(ctx, booking, property, { checkIn: args.checkIn, checkOut: args.checkOut, nights }, args.priceOverride, admin.email, leaving);
		if (pricing.rangeOffer) {
			if (!leaving && args.expectedRangeVersion !== pricing.rangeOffer.version) refuse('refused', 'Review the latest amended offer before saving.');
			await assertNotOnOpenOrder(ctx, { bookingId: booking._id }, 'This stay');
			const payments = await ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(201);
			if (payments.length > 200 || payments.some(payment => payment.rangeRefund?.status === 'pending')) {
				refuse('refused', 'Review pending refunds before revising the stay.');
			}
		}
		// Nights given up by a guest in the villa make the stay cheaper, through "Leaving early" or the plain edit.
		if (shorter && booking.stayStatus === 'checked_in' && (leaving?.total ?? pricing.total ?? booking.total) < booking.total) requireApproval(ctx.operationsAccess);
		if (args.expectedPrice) assertReviewedPrice(args.expectedPrice, { total: pricing.total ?? booking.total, currency: pricing.currency ?? booking.currency });
		if (leaving && booking.rangeOffer && args.refunds?.length && args.refunds.reduce((sum, row) => sum + row.amount, 0) > stayMoney(booking).net - leaving.total!) {
			refuse('refused', 'The refund and what is kept are more than was paid.');
		}
		const otherGuest = guest.guestName !== booking.guestName || guest.guestPhone !== booking.guestPhone || guest.guestEmail !== booking.guestEmail;
		const save = booking.rangeOffer || args.refunds?.length || otherGuest ? null : press, known = save ? await feedNights(ctx, booking) : [];
		if (couponQuote) await repriceCouponBooking(ctx, couponQuote);

		const holdsDates = keepsNights(booking);
		const heldNights = new Set(holdsDates && args.propertyId === booking.propertyId ? stayDates(booking.checkIn, booking.checkOut) : []);
		await releaseBookingDates(ctx, booking);
		// Holding validates too (overlaps and blocks), so it replaces the separate check.
		if (holdsDates) await blockBookingDates(ctx, args, booking._id, heldNights);
		else if (stayChanged) await assertStayFree(ctx, args.propertyId, args.checkIn, args.checkOut, booking._id);

		const nextTotal = pricing.total ?? booking.total;
		const covered = booking.status === 'confirmed' && booking.paymentStatus === 'pending' && !booking.rangeOffer && holdsMoney(booking)
			&& (pricing.currency ?? booking.currency) === booking.currency && nextTotal <= stayMoney(booking).net;
		const notify = resolveNotify(args.notifyGuest, { checkIn: args.checkIn, guestEmailsOff: booking.guestEmailsOff });
		const guestFacingChange = stayChanged || args.guests !== booking.guests || nextTotal !== booking.total;
		const edited = await writeBooking(ctx, booking, {
			propertyId: args.propertyId,
			checkIn: args.checkIn,
			checkOut: args.checkOut,
			guests: args.guests,
			nights,
			...guest,
			...guestLookupFields(guest),
			...(args.guestLocale ? { guestLocale: args.guestLocale } : {}),
			...(args.bookedThrough !== undefined ? { bookedThrough: args.bookedThrough ?? undefined, agentName: agentNameOf(args.bookedThrough, args.agentName) } : {}),
			// A WhatsApp yes is for one number.
			...(booking.whatsappUpdates && phoneChanged(booking.guestPhone, guest.guestPhone) ? { whatsappUpdates: undefined } : {}),
			...pricing,
			...(booking.paymentStatus === 'paid' ? { amountPaid: booking.amountPaid ?? booking.total } : {}),
			// What came in covers the new price: paid, as when the last part comes in.
			...(covered ? { paymentStatus: 'paid' as const, paidAt: Date.now(), receiptNumber: booking.receiptNumber ?? demoCode('REC', booking._id) } : {}),
			// All prior checkout requests describe the pre-edit stay. Settled money remains in the payment ledger.
			stripeCheckoutSessionId: undefined, stripeCheckoutUrl: undefined, stripeCheckoutExpiresAt: undefined,
			stripeCheckoutAmount: undefined, checkoutRequest: undefined
		}, {
			actor: admin.email, kind: 'edited',
			reason: [leftWhy !== priceReason && leftWhy, priceReason, archivedReason && archivedReason !== leaving?.reason.trim() && `Archived villa: ${archivedReason}`].filter(Boolean).join(' · ') || undefined,
			details: { notifiedGuest: Boolean(guest.guestEmail && notify && guestFacingChange) }
		});

		if (args.propertyId !== booking.propertyId) await moveStayingGuests(ctx, booking, args.propertyId, ctx.operationsAccess);
		if (args.refunds?.length) await recordStayRefunds(ctx, edited, await requestStripeRows(ctx, edited, args.refunds, notify), admin.email, notify);
		if (leaving?.visits?.length) {
			if (save) await cancelVisitsForUndo(ctx, save, booking, leaving.visits, { reason: leftWhy, told: notify });
			else await cancelStayVisits(ctx, booking, leaving.visits, { actor: admin.email, reason: leftWhy, tellGuest: notify });
		}

		// A different guest (canonical phone or email, not a reformat) re-runs the customer rule; staff links are kept (guestLinks.ts).
		if (guestIdentityChanged(booking, { guestPhone: guest.guestPhone, ...guestLookupFields(guest) })) {
			await applyGuestRule(ctx, (await ctx.db.get(booking._id))!, admin.email, { exact: onlyToday(ctx.operationsAccess) });
		}

		const wait = save ? STAY_UNDO_MS : 0;
		if (notify && guestFacingChange && !await notifyStay(ctx, booking._id, 'changed', { before: booking, wait }) && guest.guestEmail) {
			if (wait) await queueLifecycleGuestEmail(ctx, booking._id, 'updated', wait);
			else await ctx.scheduler.runAfter(0, internal.bookings.emails.sendBookingUpdated, { bookingId: booking._id });
		}
		if (save) await keepStaySave(ctx, save, booking._id, 'changed', {
			nightPrices: booking.nightPrices, feedNights: known,
			...(args.propertyId !== booking.propertyId ? { movedFrom: booking.propertyId } : {}), ...(leaving?.visits?.length ? { visits: true as const } : {}),
		});
		return press && { undo: save !== null };
	}
});
