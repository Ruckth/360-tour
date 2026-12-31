import { v } from 'convex/values';
import { adminMutation, requireApproval, requireListed } from '../../auth/model';
import { blockBookingDates } from '../private/availabilityWrites';
import { attemptKey, cleanReason, resolveNotify } from '../../shared/bookingMoney';
import { writeBooking } from '../private/money';
import { createBookingRecord } from '../private/bookingWrites';
import { demoCode } from '../../shared/codes';
import { resortTodayIso } from '../../shared/time';
import { normalizeCouponCode } from '../../shared/offers';
import { cleanPriceOverride, priceOverrideInput, queueBookingEmails } from '../private/stays';
import { refuse } from '../../shared/refuse';
import { heardFromValidator } from '../../shared/heardFrom';
import { agentNameOf, bookedThroughValidator } from '../../shared/bookedThrough';
import { createdBefore, rememberCreated } from '../private/createAttempts';
import { messageLanguage } from '../../shared/guestProfileOptions';
import { onlyToday, requireReach } from '../../pos/model';
import { linkState, staffLinkGuest } from '../private/guestLinks';

/**
 * Manual / phone booking entered by the host. Pending ones are exempt from the 24h expiry.
 * `notifyGuest` defaults to yes for stays from today on and no for past stays; a booking entered
 * without notification also gets no automatic pre-arrival or review emails.
 */
export const createBooking = adminMutation({
	right: 'bookings',
	args: {
		idempotencyKey: v.optional(v.string()),
		propertySlug: v.string(),
		guestName: v.string(),
		guestPhone: v.string(),
		guestEmail: v.optional(v.string()),
		checkIn: v.string(),
		checkOut: v.string(),
		guests: v.number(),
		/** Confirmed bookings hold the dates straight away (pay later / on arrival). */
		confirmed: v.optional(v.boolean()),
		notifyGuest: v.optional(v.boolean()),
		/** Required to record a past stay in a villa that has since been archived. */
		archivedVillaReason: v.optional(v.string()),
		priceOverride: v.optional(priceOverrideInput),
		/** Release 2: optional coupon, same rules and errors as the public create. */
		couponCode: v.optional(v.string()),
		/** Optional: how the guest said they heard of us (shared/heardFrom). */
		heardFrom: v.optional(heardFromValidator),
		/** Optional: where the booking was made, and which agent made it (shared/bookedThrough). */
		bookedThrough: v.optional(bookedThroughValidator),
		agentName: v.optional(v.string()),
		/** The language to write to the guest in. */
		guestLocale: v.optional(messageLanguage),
		/** The chat staff booked from: the stay shows there as its linked stay. */
		chatSessionId: v.optional(v.id('conversations')),
		/** A saved guest picked in the form: the stay is linked to their profile. */
		customerId: v.optional(v.id('customers'))
	},
	handler: async (ctx, { idempotencyKey, confirmed, notifyGuest, archivedVillaReason, priceOverride, customerId, ...args }) => {
		const admin = ctx.admin;
		requireListed(ctx.operationsAccess, 'book');
		if (priceOverride) requireApproval(ctx.operationsAccess);
		const key = idempotencyKey === undefined ? undefined : attemptKey(idempotencyKey);
		const couponCode = normalizeCouponCode(args.couponCode ?? '');
		const fingerprint = JSON.stringify([args.propertySlug, args.guestName, args.guestPhone, args.guestEmail, args.checkIn, args.checkOut, args.guests, confirmed, notifyGuest, archivedVillaReason, priceOverride?.total, priceOverride?.reason, ...(couponCode ? [couponCode] : []), ...(args.heardFrom ? [`heard:${args.heardFrom}`] : []), ...(args.bookedThrough ? [`through:${args.bookedThrough}:${agentNameOf(args.bookedThrough, args.agentName) ?? ''}`] : []), ...(args.guestLocale ? [`language:${args.guestLocale}`] : []), ...(args.chatSessionId ? [`chat:${args.chatSessionId}`] : []), ...(customerId ? [`guest:${customerId}`] : [])]);
		if (key) {
			const before = await createdBefore(ctx, { key, actor: admin.email, fingerprint });
			if (before) return before;
		}
		if (args.chatSessionId && !(await ctx.db.get(args.chatSessionId))) refuse('refused', 'This chat no longer exists.');
		// As for a massage: only someone who books those too, and only a profile they may open.
		if (customerId) {
			if (!ctx.operationsAccess.capabilities.operations) refuse('not_authorized', 'Not authorized');
			await requireReach(ctx, ctx.operationsAccess, customerId);
		}
		const notify = resolveNotify(notifyGuest, args);
		const archived = archivedVillaReason?.trim() ? archivedVillaReason : undefined;
		if (archived && args.checkIn >= resortTodayIso()) refuse('refused', 'Archived villas can only be used to record stays that started in the past.');
		const custom = priceOverride ? cleanPriceOverride(priceOverride) : null;
		const { bookingId } = await createBookingRecord(
			ctx,
			{ ...args, source: 'admin', actor: admin.email, guestEmailsOff: !notify, archivedVillaReason: archived ? cleanReason(archived, 'Reason') : undefined },
			{ allowPastCheckIn: true, allowArchivedProperty: Boolean(archived), staffCapacity: true, phoneOptional: true, exactGuestLink: onlyToday(ctx.operationsAccess) }
		);
		await ctx.db.patch(bookingId, { confirmationCode: demoCode('CONF', bookingId as string) });
		let booking = (await ctx.db.get(bookingId))!;
		if (customerId) {
			await staffLinkGuest(ctx, booking, await ctx.db.get(customerId), linkState(booking), admin.email);
			booking = (await ctx.db.get(bookingId))!;
		}
		if (booking.rangeOffer && (custom || confirmed)) refuse('refused', 'Create the ranged stay pending and collect its disclosed deposit before confirming.');
		if (custom) {
			booking = await writeBooking(ctx, booking, {
				total: custom.total,
				priceOverride: { total: custom.total, quotedTotal: booking.total, reason: custom.reason, by: admin.email, at: Date.now() }
			}, { actor: admin.email, kind: 'price_set', reason: custom.reason });
		}
		if (confirmed) {
			await blockBookingDates(ctx, booking, bookingId);
			await writeBooking(ctx, booking, { status: 'confirmed' }, { actor: admin.email, kind: 'confirmed', details: { notifiedGuest: notify } });
			if (notify) await queueBookingEmails(ctx, booking);
		}
		if (key) await rememberCreated(ctx, { key, actor: admin.email, fingerprint, bookingId });
		return bookingId;
	}
});
