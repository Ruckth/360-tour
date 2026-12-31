import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { isItsStay, listingOf, type SiteStayOf } from '../../shared/siteGuest';
import { guestDates, isReservation, mayBeGuest, nightRuns, nightsAhead, type Range } from '../../shared/siteStays';
import { resortTodayIso } from '../../shared/time';
import { bookedThroughName } from '../../shared/bookedThrough';
import { refuse } from '../../shared/refuse';

/**
 * Bookings staff made for guests of other sites (shared/siteGuest). They are kept in step with the calendar they came
 * from: what the site changes is asked on Today, and nothing is cancelled or moved by itself.
 */
export type SiteBooking = Doc<'bookings'> & { siteStay: SiteStayOf };
type Stay = Doc<'icalStays'>;
type ReadCtx = Pick<QueryCtx, 'db'>;

/** More coming guests than one calendar's year has (MAX_FEED_STAYS). */
const MOST = 500;
const isSiteBooking = (booking: Doc<'bookings'>): booking is SiteBooking => booking.siteStay !== undefined && booking.status !== 'cancelled';

/** The guests staff added to stays of one calendar, from today on, in whichever villa they are now. */
export const siteBookings = async (ctx: ReadCtx, sourceId: Id<'icalSources'>, today: string): Promise<SiteBooking[]> =>
	(await ctx.db.query('bookings').withIndex('by_siteStay_and_checkOut', q => q.eq('siteStay.sourceId', sourceId).gt('checkOut', today)).take(MOST)).filter(isSiteBooking);

/**
 * The guests a stay of another site already has here, and the nights nobody was added for yet: a site without
 * reservations in its calendar may list two guests in a row as one range.
 */
export async function guestsOf(ctx: ReadCtx, stay: Stay, today: string): Promise<{ guests: SiteBooking[]; free: Range | null }> {
	const guests = (await siteBookings(ctx, stay.sourceId, today)).filter(booking => isItsStay(booking.siteStay, stay));
	// Somebody else may use what its site only closed, what it dropped, or what staff opened here.
	if (stay.goneAt || stay.left || stay.open || !mayBeGuest(stay.site, stay)) return { guests, free: null };
	const dates = guestDates(stay, today);
	if (!guests.length) return { guests, free: dates.end > today ? dates : null };
	if (isReservation(stay)) return { guests, free: null };
	const theirs = guests.map(booking => booking.siteStay.to ?? booking.siteStay);
	const [free] = nightRuns(nightsAhead(dates, today).filter(night => !theirs.some(range => range.start <= night && night < range.end)));
	return { guests, free: free ?? null };
}

/** The calendar was read: which of its guests with a booking here it lists differently now. `stays`: all it has from today on. */
export async function askAboutGuests(ctx: MutationCtx, source: Doc<'icalSources'>, stays: readonly Stay[], now: number) {
	const today = resortTodayIso(now);
	for (const booking of await siteBookings(ctx, source._id, today)) {
		const known = booking.siteStay, said = listingOf(known, stays, today, now);
		if (known.kept && said.is !== 'same') continue;
		const { ask, to, kept, ...listed } = known;
		void ask; void to; void kept;
		const next: SiteStayOf = said.is === 'same' ? { ...listed, uid: said.uid ?? known.uid, link: said.link }
			: said.is === 'gone' ? { ...listed, ask: 'gone' } : { ...listed, ask: 'moved', to: said.to };
		// Not a change of the booking itself, so a form open on it still saves.
		if (plain(next) !== plain(known)) await ctx.db.patch(booking._id, { siteStay: next });
		if (!next.ask) continue;
		// One question, not a line of news beside it.
		for (const stay of stays) if (stay.news && isItsStay(next, stay)) await ctx.db.patch(stay._id, { news: undefined, newsAt: undefined, was: undefined });
		if (next.ask === known.ask) continue;
		const gone = await ctx.db.query('icalStays').withIndex('by_sourceId_and_goneAt_and_end', q => q.eq('sourceId', source._id).gt('goneAt', 0)).take(100);
		for (const stay of gone) if (isItsStay({ ...listed, ask: undefined }, stay)) await ctx.db.delete(stay._id);
	}
}
const plain = (stay: SiteStayOf) => JSON.stringify(Object.entries(stay).filter(([, value]) => value !== undefined).sort(([a], [b]) => a.localeCompare(b)));

/** A calendar that was removed and is linked again: the guests staff had added to its stays belong to it again. */
export async function adoptGuests(ctx: MutationCtx, source: Doc<'icalSources'>, today: string) {
	const coming = await ctx.db.query('bookings').withIndex('by_property_checkOut', q => q.eq('propertyId', source.propertyId).gt('checkOut', today)).take(MOST);
	for (const booking of coming) {
		if (!isSiteBooking(booking) || booking.siteStay.site !== source.platform || booking.siteStay.sourceId === source._id) continue;
		if (await ctx.db.get(booking.siteStay.sourceId)) continue;
		await ctx.db.patch(booking._id, { siteStay: { ...booking.siteStay, sourceId: source._id } });
	}
}

/** The booking's dates once it follows its site: only the end it still shares with the site moves, one staff changed themselves stays. */
export function datesAfterMove({ checkIn, checkOut, siteStay }: Pick<Doc<'bookings'>, 'checkIn' | 'checkOut' | 'siteStay'>) {
	const to = siteStay?.to;
	return to ? { checkIn: checkIn === siteStay.start ? to.start : checkIn, checkOut: checkOut === siteStay.end ? to.end : checkOut } : { checkIn, checkOut };
}

/** What staff are asked about their guests on other sites, for Today. */
export async function askedAbout(ctx: ReadCtx, today: string, most: number) {
	const asked = (ask: 'gone' | 'moved') => ctx.db.query('bookings').withIndex('by_siteAsk_and_checkOut', q => q.eq('siteStay.ask', ask).gt('checkOut', today)).take(most);
	return [...await asked('gone'), ...await asked('moved')].filter(isSiteBooking).sort((a, b) => a.checkIn.localeCompare(b.checkIn));
}

/**
 * A cancelled guest of another site is opened again. The site may have sold the nights to somebody else since, which its
 * calendar can't always tell apart: only a stay it had before the booking was cancelled is still this guest's.
 */
export async function assertSiteStillHas(ctx: ReadCtx, booking: Doc<'bookings'>) {
	const its = booking.siteStay!, stays = await ctx.db.query('icalStays').withIndex('by_sourceId_and_goneAt_and_end', q => q.eq('sourceId', its.sourceId).eq('goneAt', undefined).gt('end', booking.checkIn)).take(2 * MOST);
	const other = stays.some(stay => stay.propertyId === booking.propertyId && stay.start < booking.checkOut && !stay.open && guestDates(stay, resortTodayIso()).end > booking.checkIn
		&& !(isItsStay(its, stay) && (Boolean(its.link && its.link === stay.link) || stay.seenAt <= (booking.cancelledAt ?? 0))));
	if (other) refuse('refused', `${bookedThroughName(its.site)} has another guest on these nights by now.`);
}
