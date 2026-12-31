import { v } from 'convex/values';
import { internal } from '../../_generated/api';
import { adminMutation, requireApproval, requireListed } from '../../auth/model';
import { blockBookingDates } from '../private/availabilityWrites';
import { attemptKey, cleanReason, resolveNotify } from '../../shared/bookingMoney';
import { writeBooking } from '../private/money';
import { createBookingRecord } from '../private/bookingWrites';
import { demoCode } from '../../shared/codes';
import { resortTodayIso } from '../../shared/time';
import { normalizeCouponCode } from '../../shared/offers';
import { assertReviewedPrice, cleanNotes, cleanPriceOverride, priceOverrideInput, queueBookingEmails } from '../private/stays';
import { keepStaySave, STAY_UNDO_MS } from '../private/staySaves';
import { refuse } from '../../shared/refuse';
import { heardFromValidator } from '../../shared/heardFrom';
import { agentNameOf, bookedThroughValidator } from '../../shared/bookedThrough';
import { withFoundContact } from '../private/foundGuest';
import { createdBefore, rememberCreated } from '../private/createAttempts';
import { messageLanguage } from '../../shared/guestProfileOptions';
import { onlyToday, requireReach } from '../../pos/model';
import { linkState, staffLinkGuest } from '../private/guestLinks';

/**
 * Manual / phone booking entered by the host. Pending ones are exempt from the 24h expiry, unless `holdUntilPaid`.
 * `notifyGuest` defaults to yes for stays from today on and no for past stays; a booking entered
 * without notification also gets no automatic pre-arrival or review emails. With `undo`, as the calendar saves, it can be
 * taken back with undoStay and the messages wait until the time for that is over.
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
		/** Not confirmed yet, but its nights are kept until the time to pay by from Settings has passed. */
		holdUntilPaid: v.optional(v.boolean()),
		/** The price on the screen without a custom one; another one is refused. */
		expectedPrice: v.optional(v.object({ total: v.number(), currency: v.string() })),
		/** Extras of the stay (bookings/stayAddOns), sold with it. */
		extras: v.optional(v.array(v.object({ stayAddOnId: v.id('stayAddOns'), qty: v.number() }))),
		notes: v.optional(v.string()),
		/** A saved guest who was picked: the stay is linked to their profile. */
		customerId: v.optional(v.id('customers')),
		/** The guest was found by name on the calendar, not typed: what is empty comes from their profile, or from this stay of theirs. */
		found: v.optional(v.boolean()),
		sameGuestAs: v.optional(v.id('bookings')),
		/** Needs `idempotencyKey`: that is what undoStay is asked with. */
		undo: v.optional(v.boolean())
	},
	handler: async (ctx, { idempotencyKey, confirmed, notifyGuest, archivedVillaReason, priceOverride, expectedPrice, extras, notes, undo, customerId, found, sameGuestAs, ...typed }) => {
		const admin = ctx.admin;
		requireListed(ctx.operationsAccess, 'book');
		if (priceOverride) requireApproval(ctx.operationsAccess);
		let args = typed;
		const key = idempotencyKey === undefined ? undefined : attemptKey(idempotencyKey);
		const couponCode = normalizeCouponCode(args.couponCode ?? '');
		const fingerprint = JSON.stringify([args.propertySlug, args.guestName, args.guestPhone, args.guestEmail, args.checkIn, args.checkOut, args.guests, confirmed, notifyGuest, archivedVillaReason, priceOverride?.total, priceOverride?.reason, ...(couponCode ? [couponCode] : []), ...(args.heardFrom ? [`heard:${args.heardFrom}`] : []), ...(args.bookedThrough ? [`through:${args.bookedThrough}:${agentNameOf(args.bookedThrough, args.agentName) ?? ''}`] : []), ...(args.guestLocale ? [`language:${args.guestLocale}`] : []), ...(args.chatSessionId ? [`chat:${args.chatSessionId}`] : []),
			...(args.holdUntilPaid ? ['held'] : []), ...(expectedPrice ? [expectedPrice] : []), ...(extras?.length ? [extras] : []), ...(notes ? [`notes:${notes}`] : []), ...(undo ? ['undo'] : []), ...(customerId ? [`customer:${customerId}`] : []), ...(found ? ['found'] : []), ...(sameGuestAs ? [`guest:${sameGuestAs}`] : [])]);
		if (key) {
			const before = await createdBefore(ctx, { key, actor: admin.email, fingerprint });
			if (before) return before;
		}
		if (undo && !key || args.holdUntilPaid && confirmed) refuse('refused', 'Choose again how this booking is saved.');
		if (args.chatSessionId && !(await ctx.db.get(args.chatSessionId))) refuse('refused', 'This chat no longer exists.');
		// As for a massage: only someone who books those too, and only a profile they may open.
		if (customerId || sameGuestAs) {
			if (!ctx.operationsAccess.capabilities.operations) refuse('not_authorized', 'Not authorized');
			if (customerId) await requireReach(ctx, ctx.operationsAccess, customerId);
			if (found) args = { ...args, ...await withFoundContact(ctx, args, { customerId, sameGuestAs }) };
		}
		const notify = resolveNotify(notifyGuest, args);
		const archived = archivedVillaReason?.trim() ? archivedVillaReason : undefined;
		if (archived && args.checkIn >= resortTodayIso()) refuse('refused', 'Archived villas can only be used to record stays that started in the past.');
		const custom = priceOverride ? cleanPriceOverride(priceOverride) : null;
		const { bookingId } = await createBookingRecord(
			ctx,
			{ ...args, source: 'admin', actor: admin.email, adminNotes: cleanNotes(notes ?? ''), guestEmailsOff: !notify, archivedVillaReason: archived ? cleanReason(archived, 'Reason') : undefined },
			{ allowPastCheckIn: true, allowArchivedProperty: Boolean(archived), staffCapacity: true, phoneOptional: true, exactGuestLink: onlyToday(ctx.operationsAccess) }
		);
		await ctx.db.patch(bookingId, { confirmationCode: demoCode('CONF', bookingId as string) });
		let booking = (await ctx.db.get(bookingId))!;
		if (customerId) {
			await staffLinkGuest(ctx, booking, await ctx.db.get(customerId), linkState(booking), admin.email);
			booking = (await ctx.db.get(bookingId))!;
		}
		if (booking.rangeOffer && (custom || confirmed)) refuse('refused', 'Create the ranged stay pending and collect its disclosed deposit before confirming.');
		if (expectedPrice && !custom && !booking.rangeOffer) assertReviewedPrice(expectedPrice, booking);
		if (custom) {
			booking = await writeBooking(ctx, booking, {
				total: custom.total,
				priceOverride: { total: custom.total, quotedTotal: booking.total, reason: custom.reason, by: admin.email, at: Date.now() }
			}, { actor: admin.email, kind: 'price_set', reason: custom.reason });
		}
		if (confirmed) {
			await blockBookingDates(ctx, booking, bookingId);
			await writeBooking(ctx, booking, { status: 'confirmed' }, { actor: admin.email, kind: 'confirmed', details: { notifiedGuest: notify } });
			if (notify) await queueBookingEmails(ctx, booking, false, undo ? STAY_UNDO_MS : 0);
		}
		const bill = extras?.length ? await ctx.runMutation(internal.pos.stayExtraRows.add, { bookingId, extras }) : undefined;
		// Asked again, `rememberCreated` answers: this row is only for Undo.
		if (undo) await keepStaySave(ctx, { key: key!, actor: admin.email, fingerprint: '' }, bookingId, 'new', bill && { extras: bill });
		if (key) await rememberCreated(ctx, { key, actor: admin.email, fingerprint, bookingId });
		return bookingId;
	}
});
