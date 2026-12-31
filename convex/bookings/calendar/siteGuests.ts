import { v } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { adminMutation, requireListed } from '../../auth/model';
import { onlyToday, requireMoveWithinReach } from '../../pos/model';
import { assertBookingRevision, attemptKey } from '../../shared/bookingMoney';
import { bookedThroughName, throughSite } from '../../shared/bookedThrough';
import { demoCode } from '../../shared/codes';
import { stayDates } from '../../shared/dates';
import { messageLanguage } from '../../shared/guestProfileOptions';
import { refuse } from '../../shared/refuse';
import { isItsStay, type SiteStayOf } from '../../shared/siteGuest';
import { isReservation } from '../../shared/siteStays';
import { stayMoney } from '../../shared/stayMoney';
import { resortTodayIso } from '../../shared/time';
import { blockBookingDates, releaseBookingDates } from '../private/availabilityWrites';
import { assertStayDates, createBookingRecord } from '../private/bookingWrites';
import { createdBefore, rememberCreated } from '../private/createAttempts';
import { writeBooking } from '../private/money';
import { datesAfterMove, guestsOf } from '../private/siteGuests';
import { acceptedForGuest, liveStays, openNights } from '../private/siteStays';
import { cancelStayRecord } from '../private/stayCorrections';
import { assertBookingEditable, deleteBookingRecord, loadBooking, recordsBlocker } from '../private/stays';

/** The revision "Add guest" leaves a booking at: made, then confirmed. Pressed again it says this one, not the newest, so its Undo never takes a later edit along. */
const ADDED = 1;

/**
 * "Add guest" on a stay of another site: a confirmed booking on those nights, all in one save. The villa is paid on that
 * site, so it owes nothing for it, and nothing is sent to the guest. The stay stays in that site's calendar, which keeps
 * closing the nights and telling them to the other sites as before.
 */
export const addGuest = adminMutation({
	right: 'bookings',
	args: {
		stayId: v.id('icalStays'), idempotencyKey: v.string(),
		/** The dates staff saw; only a range its site may have joined of several guests can be shortened. */
		checkIn: v.string(), checkOut: v.string(),
		guestName: v.string(), guestPhone: v.optional(v.string()), guestEmail: v.optional(v.string()), guests: v.number(), guestLocale: v.optional(messageLanguage)
	},
	handler: async (ctx, { stayId, idempotencyKey, ...args }) => {
		requireListed(ctx.operationsAccess, 'book');
		const actor = ctx.admin.email, key = attemptKey(idempotencyKey);
		const fingerprint = JSON.stringify(['site', stayId, args.checkIn, args.checkOut, args.guestName, args.guestPhone, args.guestEmail, args.guests, args.guestLocale]);
		const before = await createdBefore(ctx, { key, actor, fingerprint });
		if (before) return { bookingId: before, revision: ADDED };

		const today = resortTodayIso(), stay = await ctx.db.get(stayId), site = bookedThroughName(stay?.site ?? '');
		if (!stay || stay.goneAt || stay.left) refuse('refused', 'The other site no longer lists this stay, so no guest can be added to it.');
		const { guests, free } = await guestsOf(ctx, stay, today);
		if (!free) refuse('refused', guests.length ? `${guests[0].guestName} was already added to this stay.` : 'These nights are only closed there. Make a booking of your own for a guest.');
		const whole = args.checkIn === free.start && args.checkOut === free.end;
		if (!whole && (isReservation(stay) || args.checkIn < free.start || args.checkOut > free.end)) refuse('refused', `The dates changed on ${site}. Close this and open the stay again.`);
		const property = await ctx.db.get(stay.propertyId);
		if (!property) refuse('not_found', 'Property not found');

		const { bookingId } = await createBookingRecord(ctx, {
			...args, guestPhone: args.guestPhone ?? '', propertySlug: property.slug, source: 'admin', actor, guestEmailsOff: true, bookedThrough: throughSite(stay.site),
			siteStay: { site: stay.site, sourceId: stay.sourceId, start: args.checkIn, end: args.checkOut, ...(whole ? { uid: stay.uid, link: stay.link } : { link: stay.link }) }
		}, { allowPastCheckIn: true, allowArchivedProperty: true, staffCapacity: true, phoneOptional: true, exactGuestLink: onlyToday(ctx.operationsAccess) });
		const booking = (await ctx.db.get(bookingId))!;
		// This guest has the nights already: a third calendar on one of them is two guests, which Today says, not a reason against the name.
		await blockBookingDates(ctx, booking, bookingId, new Set(stayDates(args.checkIn, args.checkOut)));
		await acceptedForGuest(ctx, stay, booking);
		const saved = await writeBooking(ctx, booking, { status: 'confirmed', paymentStatus: 'paid', confirmationCode: demoCode('CONF', bookingId as string) }, { actor, kind: 'confirmed', reason: `Booked on ${site}`, details: { notifiedGuest: false } });
		// Staff know of the stay now.
		if (stay.news) await ctx.db.patch(stay._id, { news: undefined, newsAt: undefined, was: undefined });
		await rememberCreated(ctx, { key, actor, fingerprint, bookingId });
		return { bookingId, revision: saved.revision ?? 0 };
	}
});

/** Takes "Add guest" back: only the plain stay of the other site is left. Not once anything was done with the booking. */
export const undoGuest = adminMutation({
	right: 'bookings',
	args: { bookingId: v.id('bookings'), expectedRevision: v.number() },
	handler: async (ctx, args) => {
		requireListed(ctx.operationsAccess, 'book');
		const booking = await ctx.db.get(args.bookingId);
		if (!booking) return null;
		const used = 'This booking was used since, so it can’t be undone. Open it to change or cancel it.';
		if (!booking.siteStay || booking.revision !== args.expectedRevision || booking.stayStatus || booking.amountPaid > 0 || booking.status !== 'confirmed') refuse('refused', used);
		if (await ctx.db.query('appointments').withIndex('by_booking', q => q.eq('bookingId', booking._id)).first()) refuse('refused', used);
		const blocker = await recordsBlocker(ctx, booking);
		if (blocker) refuse('refused', blocker);
		await deleteBookingRecord(ctx, booking, ctx.admin.email);
		return null;
	}
});

/** Nights the calendar keeps only because it dropped this guest's stay: staff said what becomes of the guest, so they are not kept for it. */
async function letStayGo(ctx: MutationCtx, asked: SiteStayOf) {
	const source = await ctx.db.get(asked.sourceId);
	if (!source) return;
	const left = (await liveStays(ctx, source._id, resortTodayIso())).filter(stay => stay.left && isItsStay(asked, stay));
	if (left.length) await openNights(ctx, source, left, Date.now());
}

/** What staff say about a guest whose stay the other site dropped or moved. Until then the booking stands as it is. */
export const answer = adminMutation({
	right: 'bookings',
	args: { bookingId: v.id('bookings'), expectedRevision: v.number(), answer: v.union(v.literal('move'), v.literal('keep'), v.literal('cancel')) },
	handler: async (ctx, args) => {
		requireListed(ctx.operationsAccess, 'book');
		const actor = ctx.admin.email, booking: Doc<'bookings'> = await loadBooking(ctx, args.bookingId), asked = booking.siteStay;
		assertBookingRevision(booking, args.expectedRevision);
		if (!asked?.ask || booking.status === 'cancelled') refuse('refused', 'This was answered already.');
		const { ask, to, ...listed } = asked, site = bookedThroughName(asked.site);

		if (args.answer === 'cancel') {
			if (ask !== 'gone') refuse('refused', `${site} still has this guest. Cancel it there first.`);
			if (stayMoney(booking).net > 0) refuse('refused', 'This guest paid something here. Open the booking and cancel it there, so you can say what goes back.');
			await requireMoveWithinReach(ctx, ctx.operationsAccess, booking, { status: 'cancelled' });
			await cancelStayRecord(ctx, booking, { actor, reason: `Cancelled on ${site}`, notifyGuest: false });
			await letStayGo(ctx, asked);
			return null;
		}
		if (ask === 'gone') {
			if (args.answer !== 'keep') refuse('refused', `${site} no longer has this stay.`);
			await writeBooking(ctx, booking, { siteStay: { ...listed, kept: true }, ...(stayMoney(booking).net > 0 ? {} : { paymentStatus: 'pending' }) }, { actor, kind: 'site_answered', reason: `${site} no longer has this stay. The booking was kept.` });
			await letStayGo(ctx, asked);
			return null;
		}
		if (!to) refuse('refused', 'This was answered already.');
		if (args.answer === 'keep') {
			await writeBooking(ctx, booking, { siteStay: { ...listed, ...to } }, { actor, kind: 'site_answered', reason: `${site} moved the stay. The booking kept its dates.` });
			return null;
		}
		const dates = datesAfterMove(booking);
		assertBookingEditable(booking);
		await requireMoveWithinReach(ctx, ctx.operationsAccess, booking, dates);
		if (dates.checkOut <= dates.checkIn) refuse('refused', 'This booking has other dates than the site by now. Open it and change its dates there.');
		const nights = assertStayDates(dates.checkIn, dates.checkOut, { allowPastCheckIn: true });
		await releaseBookingDates(ctx, booking);
		await blockBookingDates(ctx, { propertyId: booking.propertyId, ...dates }, booking._id, new Set(stayDates(booking.checkIn, booking.checkOut)));
		await writeBooking(ctx, booking, { ...dates, nights, siteStay: { ...listed, ...to } }, { actor, kind: 'edited', reason: `Moved on ${site}`, details: { notifiedGuest: false } });
		return null;
	}
});
