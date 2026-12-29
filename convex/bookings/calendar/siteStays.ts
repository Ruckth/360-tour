import { v } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import { adminMutation, adminQuery, canAccessResortDesk, requireListed } from '../../auth/model';
import { readOnce } from '../../lib/readBudget';
import { nightsBetween } from '../../shared/dates';
import { refuse } from '../../shared/refuse';
import { fromToday, hasBegun, siteLink } from '../../shared/siteStays';
import { resortTodayIso } from '../../shared/time';
import { dropSource, NEWS_MS, openNights, takenBeside, type SiteStay, type Taken } from '../private/siteStays';

/** Lines of each kind Today reads; it shows a few and says how many more there are. */
const TODAY_ROWS = 50;
/** A calendar not read for this long is on Today: until it is, that site's new bookings are not known here. */
const SILENT_MS = 24 * 60 * 60_000;
/** A guest who is there now and left the calendar is only on Today when it keeps this many nights closed. */
const MANY_NIGHTS = 7;

const stayShown = (stay: SiteStay) => ({
	id: stay._id, site: stay.site, start: stay.start, end: stay.end,
	...(stay.guestName ? { guestName: stay.guestName } : {}), ...(stay.title ? { title: stay.title } : {}),
	...(siteLink(stay.site, stay.link) ? { link: siteLink(stay.site, stay.link) } : {}),
});

function sideShown(side: Taken) {
	const range = { start: side.start, end: side.end };
	if (side.kind === 'booking') return { kind: side.kind, bookingId: side.booking._id, name: side.booking.guestName, pending: side.booking.status === 'pending', ...range };
	if (side.kind === 'block') return { kind: side.kind, name: side.block.reason, ...range };
	return { kind: side.kind, stayId: side.stay._id, site: side.stay.site, name: side.stay.guestName, ...range };
}

/**
 * What staff must know about other sites' calendars: guests on the same nights, nights a calendar suddenly dropped,
 * calendars that can't be read, and what was booked, moved or cancelled there.
 */
export const today = adminQuery({
	args: {},
	handler: async (ctx) => {
		if (!(await canAccessResortDesk(ctx, 'bookings'))) return { clashes: [], left: [], silent: [], news: [] };
		const day = resortTodayIso(), now = Date.now();
		const villa = readOnce(async (id: Id<'properties'>) => (await ctx.db.get(id))?.name ?? 'Villa');
		const flagged = await ctx.db.query('icalStays').withIndex('by_clash_and_end', q => q.eq('clash', true).gt('end', day)).take(TODAY_ROWS);
		const clashes = [], pairs = new Set<string>();
		for (const stay of flagged) {
			const others = (await takenBeside(ctx, stay.propertyId, stay.sourceId, fromToday(stay, day).start, stay.end))
				// Two calendars each know of the other: one line for both.
				.filter(other => other.kind !== 'site' || !pairs.has(`${other.stay._id} ${stay._id}`));
			if (!others.length) continue;
			for (const other of others) if (other.kind === 'site') pairs.add(`${stay._id} ${other.stay._id}`);
			clashes.push({ ...stayShown(stay), villa: await villa(stay.propertyId), others: others.slice(0, 5).map(sideShown) });
		}
		const gone = await ctx.db.query('icalStays').withIndex('by_left_and_end', q => q.eq('left', true).gt('end', day)).take(TODAY_ROWS);
		const left = await Promise.all(gone
			.filter(stay => !hasBegun(stay.site, stay, day) || nightsBetween(day, stay.end) >= MANY_NIGHTS)
			.map(async stay => ({ ...stayShown(stay), sourceId: stay.sourceId, leftAt: stay.leftAt ?? now, villa: await villa(stay.propertyId) })));
		const silent = await Promise.all((await ctx.db.query('icalSources').take(200))
			.filter(source => !source.deletingAt && !source.removedAt && source.lastSyncError && (source.lastSyncedAt ?? source._creationTime) < now - SILENT_MS)
			.map(async source => ({ id: source._id, site: source.platform, propertyId: source.propertyId, villa: await villa(source.propertyId), since: source.lastSyncedAt ?? null })));
		const news = await Promise.all((await ctx.db.query('icalStays').withIndex('by_newsAt', q => q.gt('newsAt', now - NEWS_MS)).order('desc').take(TODAY_ROWS))
			.filter(stay => stay.end > day)
			.map(async stay => ({ ...stayShown(stay), villa: await villa(stay.propertyId), what: stay.news ?? 'new', ...(stay.was ? { was: stay.was } : {}) })));
		return { clashes, left, silent, news };
	}
});

/** One imported stay for the hotel calendar's sheet; null once its calendar no longer has it. */
export const get = adminQuery({
	args: { stayId: v.id('icalStays') },
	handler: async (ctx, args) => {
		if (!(await canAccessResortDesk(ctx, 'bookings'))) return null;
		const stay = await ctx.db.get(args.stayId);
		return stay && !stay.goneAt ? { ...stayShown(stay), left: stay.left ?? false, clash: stay.clash ?? false } : null;
	}
});

/** What the guest is called; the other site doesn't tell. Empty takes the name off again. */
export const setName = adminMutation({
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
	args: { stayIds: v.array(v.id('icalStays')) },
	handler: async (ctx, args) => {
		requireListed(ctx.operationsAccess, 'book');
		for (const id of args.stayIds.slice(0, TODAY_ROWS)) if (await ctx.db.get(id)) await ctx.db.patch(id, { news: undefined, newsAt: undefined, was: undefined });
		return null;
	}
});

/** The overlap is one guest, or fine for another reason: no more warning until the dates change. The nights stay closed. */
export const allowOverlap = adminMutation({
	args: { stayId: v.id('icalStays') },
	handler: async (ctx, args) => {
		requireListed(ctx.operationsAccess, 'book');
		if (await ctx.db.get(args.stayId)) await ctx.db.patch(args.stayId, { sameGuest: true, clash: undefined });
		return null;
	}
});

/** Opens the nights of stays their calendar no longer lists, without waiting for the second read. */
export const openLeft = adminMutation({
	args: { stayIds: v.array(v.id('icalStays')) },
	handler: async (ctx, args) => {
		requireListed(ctx.operationsAccess, 'book');
		const stays = (await Promise.all([...new Set(args.stayIds)].slice(0, TODAY_ROWS).map(id => ctx.db.get(id))))
			// Back in the calendar meanwhile: those nights are sold after all.
			.filter((stay): stay is SiteStay => Boolean(stay?.left && !stay.goneAt));
		for (const sourceId of new Set(stays.map(stay => stay.sourceId))) {
			const source = await ctx.db.get(sourceId);
			if (source) await openNights(ctx, source, stays.filter(stay => stay.sourceId === sourceId), Date.now());
		}
		return { opened: stays.length };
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
