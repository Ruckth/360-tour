import { v } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import { adminMutation, adminQuery, canAccessResortDesk, requireListed } from '../../auth/model';
import { readOnce } from '../../lib/readBudget';
import { seenOnArg } from '../../shared/customerToday';
import { stayDates } from '../../shared/dates';
import { capacityFor } from '../../shared/guestCapacity';
import { refuse } from '../../shared/refuse';
import { isItsStay } from '../../shared/siteGuest';
import { guestDates, isReservation, onlyTonight, siteLink } from '../../shared/siteStays';
import { holdsMoney } from '../../shared/stayHold';
import { resortTodayIso } from '../../shared/time';
import { createDateBlock } from '../private/dateBlockWrites';
import { askedAbout, datesAfterMove, guestsOf } from '../private/siteGuests';
import { dropSource, markOverlapsOf, MOST_ACCEPTED, NEWS_MS, openNights, overlapping, pairKey, type SiteStay, type Taken } from '../private/siteStays';
import { assertNoBookingOverlap } from '../private/stayOverlap';
import { blockReason } from '../private/stays';

/** Lines of each kind Today reads; it shows a few and says how many more there are. */
const TODAY_ROWS = 50;
/** A calendar not read for this long is on Today: until it is, that site's new bookings are not known here. */
const SILENT_MS = 24 * 60 * 60_000;

const stayShown = (stay: SiteStay, day: string) => ({
	id: stay._id, site: stay.site, ...guestDates(stay, day),
	...(stay.guestName ? { guestName: stay.guestName } : {}), ...(stay.title ? { title: stay.title } : {}),
	...(siteLink(stay.site, stay.link) ? { link: siteLink(stay.site, stay.link) } : {}),
});

function sideShown(side: Taken, day: string) {
	const range = { key: pairKey(side), ...(side.kind === 'site' ? guestDates(side.stay, day) : { start: side.start, end: side.end }) };
	if (side.kind === 'booking') return { kind: side.kind, bookingId: side.booking._id, name: side.booking.guestName, pending: side.booking.status === 'pending', ...range };
	if (side.kind === 'block') return { kind: side.kind, name: side.block.reason, ...range };
	return { kind: side.kind, stayId: side.stay._id, site: side.stay.site, name: side.stay.guestName, ...range };
}

/**
 * What staff must know about other sites' calendars: guests on the same nights, nights a calendar suddenly dropped,
 * calendars that can't be read, and what was booked, moved or cancelled there.
 */
export const today = adminQuery({
	right: 'bookings',
	args: seenOnArg,
	handler: async (ctx) => {
		if (!(await canAccessResortDesk(ctx, 'bookings'))) return { clashes: [], asked: [], left: [], silent: [], news: [] };
		// eslint-disable-next-line convex-queries/no-clock -- what still counts today; Today asks again each day (seenOn), and every read of a calendar changes the rows
		const now = Date.now();
		const day = resortTodayIso(now);
		const villa = readOnce(async (id: Id<'properties'>) => (await ctx.db.get(id))?.name ?? 'Villa');
		const flagged = await ctx.db.query('icalStays').withIndex('by_clash_and_end', q => q.eq('clash', true).gt('end', day)).take(TODAY_ROWS);
		const clashes = [], pairs = new Set<string>();
		for (const stay of flagged) {
			const others = (await overlapping(ctx, stay))
				// Two calendars each know of the other: one line for both.
				.filter(other => other.kind !== 'site' || !pairs.has(`${other.stay._id} ${stay._id}`));
			if (!others.length) continue;
			for (const other of others) if (other.kind === 'site') pairs.add(`${stay._id} ${other.stay._id}`);
			clashes.push({ ...stayShown(stay, day), villa: await villa(stay.propertyId), others: others.slice(0, 5).map(other => sideShown(other, day)) });
		}
		const guests = await askedAbout(ctx, day, TODAY_ROWS);
		const asked = await Promise.all(guests.map(async booking => {
			const { siteStay } = booking, moved = datesAfterMove(booking);
			return {
				bookingId: booking._id, name: booking.guestName, villa: await villa(booking.propertyId), site: siteStay.site, ask: siteStay.ask!,
				start: booking.checkIn, end: booking.checkOut, revision: booking.revision ?? 0,
				...(siteStay.to ? { to: siteStay.to, /** The booking's dates once it follows. */ becomes: { start: moved.checkIn, end: moved.checkOut } } : {}),
				...(siteLink(siteStay.site, siteStay.link) ? { link: siteLink(siteStay.site, siteStay.link) } : {}),
				/** In the villa, or paid something here: cancelling is not one press. */
				open: booking.stayStatus !== undefined || holdsMoney(booking)
			};
		}));
		const gone = (await ctx.db.query('icalStays').withIndex('by_left_and_end', q => q.eq('left', true).gt('end', day)).take(TODAY_ROWS))
			// Its guest has a booking here, which is asked about above.
			.filter(stay => !guests.some(booking => isItsStay(booking.siteStay, stay)));
		const removed = readOnce(async (id: Id<'icalSources'>) => Boolean((await ctx.db.get(id))?.removedAt));
		const left = await Promise.all(gone.map(async stay => ({
			...stayShown(stay, day), sourceId: stay.sourceId, propertyId: stay.propertyId, villa: await villa(stay.propertyId),
			/** What stays closed until staff say more: every night for now, for good, or only tonight. */
			keeps: await removed(stay.sourceId) ? 'all' as const : onlyTonight(stay.site, stay, day, now) ? 'tonight' as const : 'waits' as const
		})));
		const silent = await Promise.all((await ctx.db.query('icalSources').take(200))
			.filter(source => !source.deletingAt && !source.removedAt && source.lastSyncError && (source.lastSyncedAt ?? source._creationTime) < now - SILENT_MS)
			.map(async source => ({ id: source._id, site: source.platform, propertyId: source.propertyId, villa: await villa(source.propertyId), since: source.lastSyncedAt ?? null })));
		const news = await Promise.all((await ctx.db.query('icalStays').withIndex('by_newsAt', q => q.gt('newsAt', now - NEWS_MS)).order('desc').take(TODAY_ROWS))
			.filter(stay => stay.end > day)
			.map(async stay => ({ ...stayShown(stay, day), villa: await villa(stay.propertyId), what: stay.news ?? 'new', ...(stay.was ? { was: stay.was } : {}) })));
		return { clashes, asked, left, silent, news };
	}
});

/** One imported stay for the hotel calendar's sheet; null once its calendar no longer has it. */
export const get = adminQuery({
	right: 'bookings',
	args: { stayId: v.id('icalStays') },
	handler: async (ctx, args) => {
		if (!(await canAccessResortDesk(ctx, 'bookings'))) return null;
		const stay = await ctx.db.get(args.stayId);
		// eslint-disable-next-line convex-queries/no-clock -- the nights left of a stay whose other nights are ours, as of when the sheet was opened
		const day = resortTodayIso();
		if (!stay || stay.goneAt) return null;
		const { guests, free } = await guestsOf(ctx, stay, day), villa = await ctx.db.get(stay.propertyId);
		return {
			...stayShown(stay, day), left: stay.left ?? false, opened: stay.open ?? false, /** Its site may list it as one range with its neighbours. */ joins: !stay.left && !isReservation(stay),
			/** Nights a guest can still be added for, and who was added already, also one who is in another villa now. */
			free, guests: await Promise.all(guests.map(async booking => ({ bookingId: booking._id, name: booking.guestName, start: booking.checkIn, end: booking.checkOut, ...(booking.propertyId === stay.propertyId ? {} : { villa: (await ctx.db.get(booking.propertyId))?.name ?? 'Villa' }) }))),
			villaId: stay.propertyId, villa: villa?.name ?? 'Villa', maxGuests: villa ? capacityFor(villa, { staff: true }) : 1
		};
	}
});

/** What the guest is called; the other site doesn't tell. Empty takes the name off again. */
export const setName = adminMutation({
	right: 'bookings',
	args: { stayId: v.id('icalStays'), name: v.string() },
	handler: async (ctx, args) => {
		requireListed(ctx.operationsAccess, 'book');
		if (!await ctx.db.get(args.stayId)) refuse('not_found', 'This stay is no longer in the calendar.');
		await ctx.db.patch(args.stayId, { guestName: args.name.trim().slice(0, 80) || undefined });
		return null;
	}
});

/** "Done" on lines about what was booked, moved or cancelled elsewhere. */
export const seen = adminMutation({
	right: 'bookings',
	args: { stayIds: v.array(v.id('icalStays')) },
	handler: async (ctx, args) => {
		requireListed(ctx.operationsAccess, 'book');
		for (const id of args.stayIds.slice(0, TODAY_ROWS)) if (await ctx.db.get(id)) await ctx.db.patch(id, { news: undefined, newsAt: undefined, was: undefined });
		return null;
	}
});

/** These overlaps are one guest, or fine for another reason: no more warning about these two until dates change. The nights stay closed. */
export const allowOverlap = adminMutation({
	right: 'bookings',
	args: { stayId: v.id('icalStays'), others: v.array(v.string()) },
	handler: async (ctx, args) => {
		requireListed(ctx.operationsAccess, 'book');
		const stay = await ctx.db.get(args.stayId);
		if (!stay) return null;
		for (const other of args.others.slice(0, TODAY_ROWS)) {
			const bookingId = ctx.db.normalizeId('bookings', other.split(' ')[0]), booking = bookingId && await ctx.db.get(bookingId), its = booking?.siteStay;
			// "One guest", of the one its site had dropped: the site has the stay again.
			if (booking && its?.ask === 'gone' && its.sourceId === stay.sourceId) await ctx.db.patch(booking._id, { siteStay: { site: its.site, sourceId: its.sourceId, ...guestDates(stay, resortTodayIso()), uid: stay.uid, link: stay.link } });
		}
		await ctx.db.patch(stay._id, { accepted: [...new Set([...stay.accepted ?? [], ...args.others.slice(0, TODAY_ROWS)])].slice(-MOST_ACCEPTED) });
		return null;
	}
});

/** Opens the nights of these stays by hand. One its calendar still lists stays open until that calendar lists other dates. */
export const openStays = adminMutation({
	right: 'bookings',
	args: { stayIds: v.array(v.id('icalStays')), /** Only stays their calendar dropped. */ onlyLeft: v.boolean() },
	handler: async (ctx, args) => {
		requireListed(ctx.operationsAccess, 'book');
		const stays = (await Promise.all([...new Set(args.stayIds)].slice(0, TODAY_ROWS).map(id => ctx.db.get(id))))
			// Back in the calendar meanwhile: those nights are sold after all.
			.filter((stay): stay is SiteStay => Boolean(stay && !stay.goneAt && (stay.left || !args.onlyLeft)));
		for (const stay of stays) if (!stay.left && (await guestsOf(ctx, stay, resortTodayIso())).guests.length) refuse('refused', 'A guest was added to this stay. Open the booking to change or cancel it.');
		for (const sourceId of new Set(stays.map(stay => stay.sourceId))) {
			const source = await ctx.db.get(sourceId);
			if (source) await openNights(ctx, source, stays.filter(stay => stay.sourceId === sourceId), Date.now());
		}
		return { opened: stays.length };
	}
});

/** The guest is there although the calendar dropped the stay: a date block of ours until check-out, so every site hears it. */
export const guestStays = adminMutation({
	right: 'bookings',
	args: { stayId: v.id('icalStays'), reason: v.string() },
	handler: async (ctx, args) => {
		requireListed(ctx.operationsAccess, 'book');
		const stay = await ctx.db.get(args.stayId), source = stay && await ctx.db.get(stay.sourceId);
		if (!stay?.left || !source) return null;
		const { propertyId, end } = stay, start = resortTodayIso();
		await assertNoBookingOverlap(ctx, propertyId, start, end);
		await openNights(ctx, source, [stay], Date.now());
		await createDateBlock(ctx, ctx.admin.email, { propertyId, start, end, reason: blockReason(args.reason) }, new Set(stayDates(start, end)));
		await markOverlapsOf(ctx, { propertyId, checkIn: start, checkOut: end });
		return null;
	}
});

/** Opens everything a removed calendar still keeps closed, and forgets it. */
export const openRemoved = adminMutation({
	args: { sourceId: v.id('icalSources') },
	handler: async (ctx, args) => {
		requireListed(ctx.operationsAccess, 'book');
		const source = await ctx.db.get(args.sourceId);
		if (!source) return null;
		if (!source.removedAt) refuse('refused', 'This calendar is connected again.');
		await dropSource(ctx, args.sourceId);
		return null;
	}
});
