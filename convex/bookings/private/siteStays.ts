import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readBudget } from '../../lib/readBudget';
import { addDays } from '../../shared/dates';
import type { FeedStay, SkippedEvent } from '../../shared/ical';
import { blocksNewBookings, staysOverlap } from '../../shared/overlap';
import { refuse } from '../../shared/refuse';
import { bookingHoldExpiresAt } from '../../shared/siteSettings';
import {
	compareStays, echoes, fromToday, hasBegun, linkKeyOf, mayBeGuest, nightRuns, NIGHTS_AHEAD, nightsAhead, SECOND_READ_MS, toldNow, worthTelling, type Range, type Told
} from '../../shared/siteStays';
import { resortTodayIso } from '../../shared/time';
import { scanOverlappingBookings, scanOverlappingDateBlocks } from './stayOverlap';

/** Ranges one calendar may list from today on; more is not one villa's calendar. */
export const MAX_FEED_STAYS = 500;
/** Rows of one calendar handled in one transaction: at most one per night ahead, with room for older data. */
const MAX_SOURCE_ROWS = 1000;
/** This many guests gone from a calendar in one read is more likely a fault there than so many cancellations. */
const MANY_GONE = 3;
const DAY_MS = 86_400_000;
/** A guest's cancelled stay is listed on Today, and kept, this long. */
export const NEWS_MS = 14 * DAY_MS;
/** A site that has not read our link for this long no longer hears from us: what shows up there later is its own. */
const LINK_IN_USE_MS = 7 * DAY_MS;
/** An online hold is told to other sites only while it still has some time to run: they read us every few hours. */
const HOLD_WORTH_TELLING_MS = 2 * 60 * 60_000;
/** Rows one of our links may be made from; refuses rather than leave nights out. */
const EXPORT_ROW_LIMIT = 5000;

type ReadCtx = Pick<QueryCtx, 'db'>;
type Source = Doc<'icalSources'>;
export type SiteStay = Doc<'icalStays'>;

/** A calendar's stays from today on that were not cancelled. */
export const liveStays = (ctx: ReadCtx, sourceId: Id<'icalSources'>, today: string) => ctx.db.query('icalStays')
	.withIndex('by_sourceId_and_goneAt_and_end', q => q.eq('sourceId', sourceId).eq('goneAt', undefined).gt('end', today)).take(2 * MAX_FEED_STAYS);

/** A calendar's closed nights from today on. Nights that passed are history and are never touched. */
const comingRows = (ctx: ReadCtx, sourceId: Id<'icalSources'>, today: string) => ctx.db.query('availability')
	.withIndex('by_icalSourceId_and_date', q => q.eq('icalSourceId', sourceId).gte('date', today)).take(MAX_SOURCE_ROWS);

/** The nights from today on that a calendar keeps closed and that are not just our own coming back. */
export const comingNights = async (ctx: ReadCtx, sourceId: Id<'icalSources'>) => (await comingRows(ctx, sourceId, resortTodayIso())).filter(row => !row.echo).map(row => row.date);

const linkRead = (ctx: ReadCtx, propertyId: Id<'properties'>, key: string) => ctx.db.query('icalLinkReads')
	.withIndex('by_propertyId_and_key', q => q.eq('propertyId', propertyId).eq('key', key)).unique();

/** Whether a stay not confirmed yet closes the other sites: a desk stay always, an online one while its hold runs. */
function pendingHolds(booking: Doc<'bookings'>, now: number) {
	if (booking.status !== 'pending') return false;
	return (booking.source === 'admin' && !booking.rangeOffer) || Boolean(booking.activeTransferCheckId) || bookingHoldExpiresAt(booking) > now + HOLD_WORTH_TELLING_MS;
}

/**
 * Everything one of our links lists, for a good year ahead: our stays and date blocks, and the nights the other sites sold.
 * `key` names the site it is for, whose own nights are left out. The first link ('') was made for no site in particular,
 * so it lists only ours. Refuses rather than answer in part.
 */
export async function nightsToTell(ctx: QueryCtx, propertyId: Id<'properties'>, key: string) {
	const from = resortTodayIso(), to = addDays(from, NIGHTS_AHEAD), now = Date.now(), budget = readBudget(ctx);
	let read = 0;
	const count = (doc: unknown) => {
		if (++read > EXPORT_ROW_LIMIT || !budget.document(doc)) refuse('refused', 'Too many records to export this calendar');
	};
	const bookings: ({ id: Id<'bookings'> } & Range)[] = [], blocks: { id: Id<'availability'>; date: string; block?: Id<'dateBlocks'> }[] = [];
	for await (const booking of ctx.db.query('bookings').withIndex('by_property_checkOut', q => q.eq('propertyId', propertyId).gte('checkOut', from))) {
		count(booking);
		if ((blocksNewBookings(booking) || pendingHolds(booking, now)) && booking.checkIn < to) bookings.push({ id: booking._id, start: booking.checkIn, end: booking.checkOut });
	}
	for await (const row of ctx.db.query('availability').withIndex('by_property_date', q => q.eq('propertyId', propertyId).gte('date', from).lt('date', to))) {
		count(row);
		if (row.source === 'manual' && row.status !== 'available') blocks.push({ id: row._id, date: row.date, ...(row.dateBlockId ? { block: row.dateBlockId } : {}) });
	}
	const imports: ({ id: Id<'icalSources'> } & Range)[] = [];
	if (key) {
		const own = new Set((await ctx.db.query('icalSources').withIndex('by_property', q => q.eq('propertyId', propertyId)).take(50))
			.filter(source => source.linkKey === key).map(source => source._id));
		for await (const stay of ctx.db.query('icalStays').withIndex('by_propertyId_and_end', q => q.eq('propertyId', propertyId).gt('end', from))) {
			count(stay);
			if (!stay.goneAt && !stay.echo && !own.has(stay.sourceId) && stay.start < to) imports.push({ id: stay.sourceId, start: stay.start, end: stay.end });
		}
	}
	return { bookings, blocks, imports };
}

/** The same, as the ranges a site sees. */
export function rangesTold({ bookings, blocks, imports }: Awaited<ReturnType<typeof nightsToTell>>): Range[] {
	const byBlock = new Map<string, string[]>();
	for (const row of blocks) byBlock.set(row.block ?? row.id, [...byBlock.get(row.block ?? row.id) ?? [], row.date]);
	const ranges = [...bookings, ...imports, ...[...byBlock.values()].flatMap(nights => nightRuns(nights))];
	return [...new Map(ranges.map(({ start, end }) => [`${start} ${end}`, { start, end }])).values()].slice(0, MAX_FEED_STAYS);
}

/** Remembers what a site was just told, so the same nights coming back from it are known as ours. */
export async function recordLinkRead(ctx: MutationCtx, propertyId: Id<'properties'>, key: string, sent: readonly Range[], now: number) {
	const record = await linkRead(ctx, propertyId, key);
	// A site changing from the first link to its own already knew what the first one said.
	const before = record?.told ?? (key ? (await linkRead(ctx, propertyId, ''))?.told ?? [] : []);
	// Nothing was written down before this release, and the first link was in use all along.
	const told = toldNow(before, sent, now, () => key === '' && !record ? 0 : undefined).slice(0, 2 * MAX_FEED_STAYS);
	if (record) await ctx.db.patch(record._id, { told, readAt: now });
	else await ctx.db.insert('icalLinkReads', { propertyId, key, told, readAt: now });
}

/** What the site of this calendar heard from us: through its own link once it reads that, else through the first one. */
async function toldTo(ctx: ReadCtx, source: Source, now: number): Promise<{ told: Told[]; until: number }> {
	const own = source.linkKey ? await linkRead(ctx, source.propertyId, source.linkKey) : null;
	const record = own?.readAt ? own : await linkRead(ctx, source.propertyId, '');
	return {
		told: (record?.told ?? []).filter(item => item.until === undefined || item.until > now),
		until: record?.readAt ? record.readAt + LINK_IN_USE_MS : Infinity
	};
}

export type Taken = { start: string; end: string } & ({ kind: 'booking'; booking: Doc<'bookings'> } | { kind: 'block'; block: Doc<'dateBlocks'> } | { kind: 'site'; stay: SiteStay });

/** What else holds nights of [from, to) in a villa: our stays, date blocks and other calendars' guests. */
export async function takenBeside(ctx: ReadCtx, propertyId: Id<'properties'>, sourceId: Id<'icalSources'>, from: string, to: string): Promise<Taken[]> {
	const now = Date.now();
	const { bookings } = await scanOverlappingBookings(ctx, propertyId, from, to);
	const { blocks } = await scanOverlappingDateBlocks(ctx, propertyId, from, to);
	const stays = await ctx.db.query('icalStays').withIndex('by_propertyId_and_end', q => q.eq('propertyId', propertyId).gt('end', from)).take(2 * MAX_FEED_STAYS);
	return [
		...bookings.filter(booking => blocksNewBookings(booking) || pendingHolds(booking, now)).map(booking => ({ kind: 'booking' as const, booking, start: booking.checkIn, end: booking.checkOut })),
		...blocks.map(block => ({ kind: 'block' as const, block, start: block.start, end: block.end })),
		...stays.filter(stay => stay.sourceId !== sourceId && !stay.goneAt && !stay.echo && !stay.sameGuest && mayBeGuest(stay.site, stay) && stay.start < to)
			.map(stay => ({ kind: 'site' as const, stay, start: stay.start, end: stay.end })),
	];
}

/**
 * Brings a calendar's closed nights in line with its stays: works out which are our own coming back and which overlap
 * something else, closes what is missing and opens what no stay covers any more. Only nights from today on.
 */
export async function settle(ctx: MutationCtx, source: Source, now: number) {
	const today = resortTodayIso(), stays = await liveStays(ctx, source._id, today);
	const { told, until } = await toldTo(ctx, source, now);
	const ours = echoes(source.platform, stays.filter(stay => stay.seenAt <= until), told, today);
	const guests = stays.filter(stay => !ours.has(stay) && !stay.sameGuest && mayBeGuest(source.platform, stay));
	const from = guests.reduce((first, stay) => { const { start } = fromToday(stay, today); return start < first ? start : first; }, '9999');
	const to = guests.reduce((last, stay) => stay.end > last ? stay.end : last, '');
	const beside = guests.length ? await takenBeside(ctx, source.propertyId, source._id, from, to) : [];
	const clashing = new Set<string>();
	for (const stay of stays) {
		const others = guests.includes(stay) ? beside.filter(other => staysOverlap(other, fromToday(stay, today).start, stay.end)) : [];
		for (const other of others) {
			const range = { start: other.start > stay.start ? other.start : stay.start, end: other.end < stay.end ? other.end : stay.end };
			for (const night of nightsAhead(range, today)) clashing.add(night);
		}
		const echo = ours.has(stay) || undefined, clash = others.length > 0 || undefined;
		if (stay.echo !== echo || stay.clash !== clash) {
			await ctx.db.patch(stay._id, { echo, clash, ...(echo ? { news: undefined, newsAt: undefined, was: undefined } : {}) });
		}
	}

	const toldNights = new Set(told.flatMap(range => nightsAhead(range, today)));
	/** Each closed night, and whether nobody but us closed it. */
	const wanted = new Map<string, boolean>();
	for (const stay of stays) {
		const closedOnly = !mayBeGuest(source.platform, stay);
		for (const night of nightsAhead(stay, today)) {
			wanted.set(night, (wanted.get(night) ?? true) && (ours.has(stay) || (closedOnly && toldNights.has(night))));
		}
	}
	const missing = new Map(wanted);
	for (const row of await comingRows(ctx, source._id, today)) {
		if (!missing.has(row.date)) { await ctx.db.delete(row._id); continue; }
		const echo = missing.get(row.date) || undefined;
		missing.delete(row.date);
		if (row.echo !== echo) await ctx.db.patch(row._id, { echo });
	}
	for (const [date, echo] of missing) {
		await ctx.db.insert('availability', {
			propertyId: source.propertyId, date, status: 'blocked', source: source.platform as Doc<'availability'>['source'], icalSourceId: source._id, ...(echo ? { echo: true as const } : {})
		});
	}
	return { blockedNights: wanted.size, conflicts: clashing.size };
}

/** A stay whose nights open again: a line on Today when it was a guest, else it just goes. */
async function letGo(ctx: MutationCtx, site: string, stay: SiteStay, today: string, now: number) {
	if (stay.echo || !worthTelling(site, stay, today)) await ctx.db.delete(stay._id);
	else await ctx.db.patch(stay._id, { goneAt: now, news: 'cancelled', newsAt: now, was: undefined, left: undefined, leftAt: undefined, clash: undefined });
}

/**
 * Applies one whole read of a calendar. Nights are closed at once, and opened only when that is certain: a calendar that
 * suddenly lists nothing or far less, has an event we can't read, or is a new address with nothing in common keeps its nights until a
 * read at least SECOND_READ_MS later says the same, or staff open them. A guest who may be there now stays closed.
 */
export async function applyRead(ctx: MutationCtx, source: Source, read: { stays: FeedStay[]; skipped: SkippedEvent[]; cancelled: string[] }, now: number) {
	const today = resortTodayIso(), site = source.platform;
	const feed = read.stays.filter(stay => stay.end > today);
	if (feed.length > MAX_FEED_STAYS) refuse('refused', `This calendar lists more than ${MAX_FEED_STAYS} stays. Check that it is one villa's calendar.`);
	const baseline = source.appliedAt === undefined, known = await liveStays(ctx, source._id, today);
	if (baseline) await rememberFirstLink(ctx, source, now);

	const { same, moved, gone, added } = compareStays(known, feed, today);
	const listed = new Set(feed.flatMap(stay => nightsAhead(stay, today)));
	const unread = read.skipped.filter(event => event.why !== 'repeats');
	const unreadIds = new Set(unread.map(event => event.uid).filter(Boolean)), cancelled = new Set(read.cancelled);
	const newAddress = source.lastSyncedAt === undefined && !same.length && !moved.length;
	const guestsGone = gone.filter(stay => !stay.echo && mayBeGuest(site, stay) && !(stay.uid && cancelled.has(stay.uid)));
	const doubtful = !listed.size || unread.length > 0 || newAddress || guestsGone.length >= MANY_GONE;

	for (const { was, now: seen } of same) {
		// Sites cut off the nights that passed; the stay still began when it did.
		const next = { uid: seen.uid, title: seen.title, link: seen.link, left: undefined, leftAt: undefined };
		if (was.uid !== seen.uid || was.title !== seen.title || was.link !== seen.link || was.left) await ctx.db.patch(was._id, next);
	}
	for (const { was, now: seen } of moved) {
		const tell = !was.echo && worthTelling(site, seen, today);
		await ctx.db.patch(was._id, {
			start: seen.start, end: seen.end, title: seen.title, link: seen.link, seenAt: now, sameGuest: undefined, left: undefined, leftAt: undefined,
			...(tell ? { news: 'moved' as const, newsAt: now, was: { start: was.start, end: was.end } } : {})
		});
	}
	for (const stay of gone) {
		const covered = nightsAhead(stay, today).every(night => listed.has(night));
		if (covered) { await ctx.db.delete(stay._id); continue; }
		const waited = stay.leftAt !== undefined && now - stay.leftAt >= SECOND_READ_MS;
		const keep = !(stay.uid && cancelled.has(stay.uid)) && (
			(stay.uid !== undefined && unreadIds.has(stay.uid)) || (!stay.echo && hasBegun(site, stay, today)) || (stay.leftAt === undefined ? doubtful : !waited));
		if (!keep) await letGo(ctx, site, stay, today, now);
		else if (!stay.left) await ctx.db.patch(stay._id, { left: true, leftAt: now });
	}
	// Nights closed before stays were kept: the ones this calendar no longer lists, in case the read is doubtful.
	if (baseline && !known.length) {
		const older = nightRuns((await comingRows(ctx, source._id, today)).map(row => row.date).filter(night => !listed.has(night)));
		for (const range of older) {
			if (doubtful || hasBegun(site, range, today)) await ctx.db.insert('icalStays', { propertyId: source.propertyId, sourceId: source._id, site, ...range, seenAt: now, left: true, leftAt: now });
		}
	}
	const quiet = baseline || source.lastSyncedAt === undefined;
	for (const stay of added) {
		await ctx.db.insert('icalStays', {
			propertyId: source.propertyId, sourceId: source._id, site, start: stay.start, end: stay.end, uid: stay.uid, title: stay.title, link: stay.link, seenAt: now,
			...(!quiet && worthTelling(site, stay, today) ? { news: 'new' as const, newsAt: now } : {})
		});
	}
	for (const old of await ctx.db.query('icalStays').withIndex('by_sourceId_and_goneAt_and_end', q => q.eq('sourceId', source._id).gt('goneAt', 0).lt('goneAt', now - NEWS_MS)).take(50)) {
		await ctx.db.delete(old._id);
	}
	return await settle(ctx, source, now);
}

/**
 * The first read after this release: our first link has been out there, but nobody wrote down who reads it. For a day its
 * nights coming back count as ours, so staff get no false warning; by then a site that uses it has read it again.
 */
async function rememberFirstLink(ctx: MutationCtx, source: Source, now: number) {
	if (source.lastSyncedAt === undefined || await linkRead(ctx, source.propertyId, '')) return;
	if (!(await ctx.db.get(source.propertyId))?.icalExportToken) return;
	const told = rangesTold(await nightsToTell(ctx, source.propertyId, '')).map(range => ({ ...range, since: 0, until: now + DAY_MS }));
	await ctx.db.insert('icalLinkReads', { propertyId: source.propertyId, key: '', told });
}

/** Staff open nights a calendar no longer lists: of these stays, or of all of a removed calendar. */
export async function openNights(ctx: MutationCtx, source: Source, stays: readonly SiteStay[], now: number) {
	const today = resortTodayIso();
	for (const stay of stays) await letGo(ctx, source.platform, stay, today, now);
	// Staff just did this themselves: nothing to tell them.
	for (const stay of stays) if (await ctx.db.get(stay._id)) await ctx.db.patch(stay._id, { news: undefined, newsAt: undefined });
	return await settle(ctx, source, now);
}

/** Removes a calendar with everything it still closes. Nights and stays that passed stay as history. */
export async function dropSource(ctx: MutationCtx, sourceId: Id<'icalSources'>) {
	const today = resortTodayIso();
	const rows = await comingRows(ctx, sourceId, today), stays = await liveStays(ctx, sourceId, today);
	for (const row of [...rows, ...stays]) await ctx.db.delete(row._id);
	await ctx.db.delete(sourceId);
}

/** The place in our links a calendar gets for good; one that staff already copied for it, when it is still free. */
export function keyFor(used: readonly string[], wanted: string | undefined, site: string, next: string) {
	const key = linkKeyOf(wanted ?? null);
	return key && key.replace(/-\d$/, '') === site && !used.includes(key) ? key : next;
}
