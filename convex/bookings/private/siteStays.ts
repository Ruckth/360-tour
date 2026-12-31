import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readBudget } from '../../lib/readBudget';
import { addDays, stayDates } from '../../shared/dates';
import type { FeedStay, SkippedEvent } from '../../shared/ical';
import { blocksNewBookings } from '../../shared/overlap';
import { refuse } from '../../shared/refuse';
import { isItsNight, isItsStay } from '../../shared/siteGuest';
import { holdLapsed } from '../../shared/stayHold';
import {
	compareStays, firstEcho, fromToday, guestNights, hasBegun, hearing, heldNights, isReservation, likelyOurs, linkKeyOf, mayBeGuest, nextEcho, nightRuns, NIGHTS_AHEAD, nightsAhead,
	SECOND_READ_MS, toldNow, worthTelling, type Echo, type Range
} from '../../shared/siteStays';
import { resortTodayIso } from '../../shared/time';
import { adoptGuests, askAboutGuests } from './siteGuests';
import { scanOverlappingBookings, scanOverlappingDateBlocks } from './stayOverlap';

/** Ranges one calendar may list from today on; more is not one villa's calendar. */
export const MAX_FEED_STAYS = 500;
export const TOO_MANY_STAYS = `This calendar lists more than ${MAX_FEED_STAYS} stays, so nothing was changed. Check that it is one villa's calendar.`;
/** Rows of one calendar handled in one transaction: at most one per night ahead, with room for older data. */
const MAX_SOURCE_ROWS = 1000;
/** This many guests gone from a calendar in one read, or two when no more than two stay, is more likely a fault there than cancellations. */
const MANY_GONE = 3;
/** A guest's cancelled stay is listed on Today, and kept, this long. */
export const NEWS_MS = 14 * 86_400_000;
/** A site that has not read our link for this long no longer hears from us: what shows up there later is its own. */
const LINK_IN_USE_MS = 7 * 86_400_000;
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
export const comingNights = async (ctx: ReadCtx, sourceId: Id<'icalSources'>) => (await comingRows(ctx, sourceId, resortTodayIso())).filter(row => row.echo !== 'sure').map(row => row.date);

const linkRead = (ctx: ReadCtx, propertyId: Id<'properties'>, key: string) => ctx.db.query('icalLinkReads')
	.withIndex('by_propertyId_and_key', q => q.eq('propertyId', propertyId).eq('key', key)).unique();

/** Whether a stay not confirmed yet closes the other sites: a desk stay and one with money on it always, an online one while its hold runs. */
const pendingHolds = (booking: Doc<'bookings'>, now: number) => booking.status === 'pending' && !holdLapsed(booking, now + HOLD_WORTH_TELLING_MS);

/**
 * Everything one of our links lists, for a good year ahead: our stays and date blocks, and the nights the other sites
 * sold. `key` names the site it is for, whose own nights are left out. The first link ('') was made for no site in
 * particular, so it lists only ours. Nights that are only ours coming back are told to nobody. A guest staff added to
 * another site's stay (`siteStay`) changes nothing here: that site's calendar tells those nights, and never to itself.
 * What it does not have of them is ours to tell, to everybody. Refuses rather than answer in part.
 */
export async function nightsToTell(ctx: Pick<QueryCtx, 'db'>, propertyId: Id<'properties'>, key: string, from: string, now: number) {
	const to = addDays(from, NIGHTS_AHEAD), budget = readBudget(ctx);
	let read = 0;
	const count = (doc: unknown) => {
		if (++read > EXPORT_ROW_LIMIT || !budget.document(doc)) refuse('refused', 'Too many records to export this calendar');
	};
	const bookings: ({ id: Id<'bookings'>; /** Not the whole stay. */ part?: true } & Range)[] = [], siteGuests: Doc<'bookings'>[] = [], blocks: { id: Id<'availability'>; date: string; block?: Id<'dateBlocks'> }[] = [];
	for await (const booking of ctx.db.query('bookings').withIndex('by_property_checkOut', q => q.eq('propertyId', propertyId).gte('checkOut', from))) {
		count(booking);
		if (!(blocksNewBookings(booking) || pendingHolds(booking, now)) || booking.checkIn >= to) continue;
		if (booking.siteStay && !booking.siteStay.kept) siteGuests.push(booking);
		else bookings.push({ id: booking._id, start: booking.checkIn, end: booking.checkOut });
	}
	const own = new Set(key ? (await sourcesFor(ctx, propertyId, key)).map(source => source._id) : []);
	const sold = new Map<Id<'icalSources'>, { sure: string[]; perhaps: string[] }>(), ownPerhaps = new Set<string>();
	/** Nights each site has a guest of its own for, as far as we know. */
	const guestsThere: Pick<Doc<'availability'>, 'icalSourceId' | 'date'>[] = [];
	const perhaps = (row: Doc<'availability'>) => row.echo === 'again' || row.echo === 'unsure';
	for await (const row of ctx.db.query('availability').withIndex('by_property_date', q => q.eq('propertyId', propertyId).gte('date', from).lt('date', to))) {
		count(row);
		if (row.status === 'available') continue;
		if (row.source === 'manual') blocks.push({ id: row._id, date: row.date, ...(row.dateBlockId ? { block: row.dateBlockId } : {}) });
		if (row.icalSourceId && row.echo !== 'sure') guestsThere.push(row);
		if (!key || !row.icalSourceId) continue;
		if (own.has(row.icalSourceId)) { if (perhaps(row)) ownPerhaps.add(row.date); continue; }
		if (row.echo === 'sure') continue;
		const nights = sold.get(row.icalSourceId) ?? { sure: [], perhaps: [] };
		nights[perhaps(row) ? 'perhaps' : 'sure'].push(row.date);
		sold.set(row.icalSourceId, nights);
	}
	const known = new Set([...sold.values()].flatMap(({ sure }) => sure));
	for (const booking of siteGuests) {
		const its = new Set(guestsThere.filter(row => isItsNight(booking.siteStay, row) && (!key || own.has(row.icalSourceId!))).map(row => row.date));
		const nights = stayDates(booking.checkIn > from ? booking.checkIn : from, booking.checkOut < to ? booking.checkOut : to), left = nights.filter(night => !known.has(night) && !its.has(night));
		if (left.length === nights.length) bookings.push({ id: booking._id, start: booking.checkIn, end: booking.checkOut });
		else bookings.push(...nightRuns(left).map(range => ({ id: booking._id, part: true as const, ...range })));
	}
	const taken = [...bookings, ...siteGuests.map(booking => ({ start: booking.checkIn, end: booking.checkOut })), ...blocks.map(({ date }) => ({ start: date, end: addDays(date) }))];
	const imports = [...sold].flatMap(([id, { sure, perhaps }]) => [
		...nightRuns(sure).map(range => ({ id, ...range })),
		// Two sites that each may have sold it, or only have it from us: telling them of each other would keep both closed for ever.
		...nightRuns(perhaps.filter(night => !ownPerhaps.has(night) && !taken.some(range => range.start <= night && night < range.end))).map(range => ({ id, ...range, maybe: true as const })),
	]);
	return { bookings, blocks, imports };
}

const sourcesFor = async (ctx: ReadCtx, propertyId: Id<'properties'>, key: string) =>
	(await ctx.db.query('icalSources').withIndex('by_property', q => q.eq('propertyId', propertyId)).take(50)).filter(source => source.linkKey === key);

/** The same, as ranges. */
export function rangesTold({ bookings, blocks, imports }: Awaited<ReturnType<typeof nightsToTell>>): (Range & { maybe?: true })[] {
	const byBlock = new Map<string, string[]>();
	for (const row of blocks) byBlock.set(row.block ?? row.id, [...byBlock.get(row.block ?? row.id) ?? [], row.date]);
	return [
		...bookings.map(({ start, end }) => ({ start, end })), ...[...byBlock.values()].flatMap(nights => nightRuns(nights)),
		...imports.map(({ start, end, ...range }) => ({ start, end, ...('maybe' in range ? { maybe: true as const } : {}) })),
	];
}

/** Remembers what a site was just told, so the same nights coming back from it are known as ours. */
export async function recordLinkRead(ctx: MutationCtx, propertyId: Id<'properties'>, key: string, sent: readonly (Range & { maybe?: true })[], now: number) {
	const record = await linkRead(ctx, propertyId, key), told = toldNow(record?.told ?? [], sent, now, resortTodayIso());
	if (key && !record) await knowFirstLink(ctx, propertyId, key);
	const changed = !record || JSON.stringify(record.told) !== JSON.stringify(told);
	if (record) await ctx.db.patch(record._id, { told, readAt: now, ...(changed ? { changedAt: now } : {}) });
	else await ctx.db.insert('icalLinkReads', { propertyId, key, told, readAt: now, changedAt: now });
}

/**
 * A site reads its own link for the first time. If it already lists two or more of our stays or blocks whole, it had them
 * from the first link: those are ours coming back. A single one stays a question on Today, it may be a guest there.
 */
async function knowFirstLink(ctx: MutationCtx, propertyId: Id<'properties'>, key: string) {
	const today = resortTodayIso(), ours = rangesTold(await nightsToTell(ctx, propertyId, '', today, Date.now()));
	for (const source of await sourcesFor(ctx, propertyId, key)) {
		const rows = new Map((await comingRows(ctx, source._id, today)).map(row => [row.date, row]));
		const listed = ours.map(range => nightsAhead(range, today)).filter(nights => nights.length && nights.every(night => rows.has(night)));
		if (listed.length < 2) continue;
		for (const night of new Set(listed.flat())) if (rows.get(night)!.echo !== 'sure') await ctx.db.patch(rows.get(night)!._id, { echo: 'sure' });
	}
}

/** What the site of this calendar hears from us, and what the first link says while the site has not read its own. */
async function heardBy(ctx: ReadCtx, source: Source, now: number, today: string) {
	const own = source.linkKey ? await linkRead(ctx, source.propertyId, source.linkKey) : null;
	const first = own ? null : await linkRead(ctx, source.propertyId, '');
	const hears = hearing(own && now - (own.readAt ?? own.changedAt ?? 0) < LINK_IN_USE_MS ? own.told : [], today, now), hearsFirst = hearing(first?.told ?? [], today, now);
	return { hears, echoOf: (night: string) => firstEcho(hears(night), hearsFirst(night).current) };
}

export type Taken = { start: string; end: string } & (
	{ kind: 'booking'; booking: Doc<'bookings'> } | { kind: 'block'; block: Doc<'dateBlocks'> } | { kind: 'site'; stay: SiteStay; nights: ReadonlySet<string> });

/** One side of an overlap with its dates: a yes to one pair says nothing about other guests, or other dates. */
export const pairKey = (side: Taken) => `${side.kind === 'booking' ? side.booking._id : side.kind === 'block' ? side.block._id : side.stay._id} ${side.start} ${side.end}`;
/** Overlaps staff said yes to that are kept with one stay. */
export const MOST_ACCEPTED = 50;
const ownKey = (stay: SiteStay) => `${stay._id} ${stay.start} ${stay.end}`;

/** What else holds nights of [from, to) in a villa: our stays, date blocks and other calendars' guests. */
async function takenBeside(ctx: ReadCtx, propertyId: Id<'properties'>, sourceId: Id<'icalSources'>, from: string, to: string, now: number): Promise<Taken[]> {
	const today = resortTodayIso();
	const { bookings } = await scanOverlappingBookings(ctx, propertyId, from, to);
	const { blocks } = await scanOverlappingDateBlocks(ctx, propertyId, from, to);
	const stays = await ctx.db.query('icalStays').withIndex('by_propertyId_and_end', q => q.eq('propertyId', propertyId).gt('end', from)).take(2 * MAX_FEED_STAYS);
	const holding = bookings.filter(booking => blocksNewBookings(booking) || pendingHolds(booking, now));
	// A guest staff added to a stay is one guest: the nights of both are the booking's.
	const itsOwn = (stay: SiteStay, night: string) => holding.some(booking => isItsStay(booking.siteStay, stay) && booking.checkIn <= night && night < booking.checkOut);
	return [
		...holding.map(booking => ({ kind: 'booking' as const, booking, start: booking.checkIn, end: booking.checkOut })),
		...blocks.map(block => ({ kind: 'block' as const, block, start: block.start, end: block.end })),
		...stays.filter(stay => stay.sourceId !== sourceId && !stay.goneAt && stay.start < to)
			.map(stay => ({ kind: 'site' as const, stay, start: stay.start, end: stay.end, nights: new Set(guestNights(stay.site, stay, today, now).filter(night => !itsOwn(stay, night))) })),
	];
}

const shares = (other: Taken, night: string) => other.kind === 'site' ? other.nights.has(night) : other.start <= night && night < other.end;
const accepted = (stay: SiteStay, other: Taken) => Boolean(stay.accepted?.includes(pairKey(other)) || (other.kind === 'site' && other.stay.accepted?.includes(ownKey(stay))));

/** Which of these stays may be a second guest on somebody's nights, and whose. */
async function overlapsOf(ctx: ReadCtx, source: { _id: Id<'icalSources'>; propertyId: Id<'properties'> }, stays: readonly SiteStay[], now: number) {
	const today = resortTodayIso(), nights = new Map(stays.map(stay => [stay, guestNights(stay.site, stay, today, now)]));
	const all = [...nights.values()].flat().sort(), found = new Map<SiteStay, Taken[]>();
	if (!all.length) return found;
	const beside = await takenBeside(ctx, source.propertyId, source._id, all[0], addDays(all[all.length - 1]), now);
	for (const [stay, own] of nights) {
		const others = beside.filter(other => own.some(night => shares(other, night)) && !(other.kind === 'booking' && isItsStay(other.booking.siteStay, stay)) && !accepted(stay, other));
		if (others.length) found.set(stay, others);
	}
	return found;
}

/** A guest was added to a stay: what staff said was fine beside that stay is fine beside the booking too. */
export async function acceptedForGuest(ctx: MutationCtx, stay: SiteStay, booking: Doc<'bookings'>) {
	const side = { kind: 'site' as const, stay, start: stay.start, end: stay.end, nights: new Set<string>() };
	for (const other of await takenBeside(ctx, stay.propertyId, stay.sourceId, booking.checkIn, booking.checkOut, Date.now())) {
		if (other.kind === 'site' && accepted(other.stay, side)) await ctx.db.patch(other.stay._id, { accepted: [...other.stay.accepted ?? [], pairKey({ kind: 'booking', booking, start: booking.checkIn, end: booking.checkOut })].slice(-MOST_ACCEPTED) });
	}
}

/** The other sides of one stay's overlap, as Today shows them. */
export const overlapping = async (ctx: ReadCtx, stay: SiteStay) =>
	(await overlapsOf(ctx, { _id: stay.sourceId, propertyId: stay.propertyId }, [stay], Date.now())).get(stay) ?? [];

/** Looks again which stays overlap something, also when the calendar itself says nothing new. Returns how many nights do. */
export async function markOverlaps(ctx: MutationCtx, source: Source, stays: readonly SiteStay[], now: number) {
	const found = await overlapsOf(ctx, source, stays, now), today = resortTodayIso(), nights = new Set<string>();
	for (const stay of stays) {
		const others = found.get(stay), clash = others ? true as const : undefined;
		if (others) for (const night of guestNights(stay.site, stay, today, now)) if (others.some(other => shares(other, night))) nights.add(night);
		if (stay.clash !== clash) await ctx.db.patch(stay._id, { clash });
	}
	return nights.size;
}

/** A stay of ours is confirmed: guests of other sites on its nights are on Today at once. */
export async function markOverlapsOf(ctx: MutationCtx, booking: Pick<Doc<'bookings'>, 'propertyId' | 'checkIn' | 'checkOut' | 'siteStay'>) {
	const today = resortTodayIso(), now = Date.now(), from = fromToday({ start: booking.checkIn, end: booking.checkOut }, today).start;
	const stays = await ctx.db.query('icalStays').withIndex('by_propertyId_and_end', q => q.eq('propertyId', booking.propertyId).gt('end', from)).take(2 * MAX_FEED_STAYS);
	for (const stay of stays) {
		if (stay.goneAt || stay.clash || stay.start >= booking.checkOut || isItsStay(booking.siteStay, stay)) continue;
		// Today works out who is on the other side, and leaves out what staff accepted.
		if (guestNights(stay.site, stay, today, now).some(night => from <= night && night < booking.checkOut)) await ctx.db.patch(stay._id, { clash: true });
	}
}

/**
 * Brings a calendar's closed nights in line with its stays: decides per night whose it is, closes what is missing and
 * opens what no stay covers any more. Only nights from today on.
 */
export async function settle(ctx: MutationCtx, source: Source, now: number) {
	const today = resortTodayIso(), site = source.platform, stays = await liveStays(ctx, source._id, today), rows = await comingRows(ctx, source._id, today);
	const { hears, echoOf } = await heardBy(ctx, source, now, today);
	const before = new Map(rows.map(row => [row.date, row.echo])), since = new Map(rows.map(row => [row.date, row.echoAt ?? 0]));
	const doubted = new Set(rows.filter(row => row.doubt).map(row => row.date));
	/** Certainly a guest's: a reservation the site names, or a stay it listed as its own before it was gone. */
	const reserved = new Set(stays.filter(stay => stay.left || isReservation(stay)).flatMap(stay => heldNights(site, stay, today, now)));
	const listed = new Set(stays.flatMap(stay => heldNights(site, stay, today, now)));
	const wanted = new Map<string, Echo | undefined>();
	for (const night of listed) {
		wanted.set(night, reserved.has(night) ? undefined : before.has(night) ? nextEcho(before.get(night), hears(night), now - since.get(night)!) : echoOf(night));
	}

	const looked: SiteStay[] = [];
	for (const stay of stays) {
		const nights = heldNights(site, stay, today, now), likely = stay.left || isReservation(stay) ? [] : nights.filter(night => likelyOurs(wanted.get(night)));
		// Ours come whole, and not together with nights nobody told: then it may be a guest who booked before the site knew.
		// A neighbour the site heard of later than this night may just not be shown yet.
		const fresh = nights.filter(night => !before.has(night)), freshOurs = fresh.filter(night => likely.includes(night));
		const cut = (night: string, beside: string) => hears(night).current && !listed.has(night) && hears(night).since <= hears(beside).since;
		if (freshOurs.length && (freshOurs.length < fresh.length || (stay.start > today && cut(addDays(stay.start, -1), stay.start)) || cut(stay.end, addDays(stay.end, -1)))) {
			for (const night of freshOurs) doubted.add(night);
		}
		const sure = likely.filter(night => !doubted.has(night)), ours = sure.length ? nightRuns(sure) : undefined;
		// We took it for ours, and it stayed: a guest booked there since.
		const sold = !stay.left && stay.ours?.some(range => nightsAhead(range, today).some(night => nights.includes(night) && !sure.includes(night))) && worthTelling(site, stay, today);
		if (JSON.stringify(stay.ours) !== JSON.stringify(ours)) await ctx.db.patch(stay._id, { ours, ...(sold && !stay.news ? { news: 'new' as const, newsAt: now } : {}) });
		looked.push({ ...stay, ours });
	}
	await askAboutGuests(ctx, source, looked, now);
	const conflicts = await markOverlaps(ctx, source, looked, now);

	for (const row of rows) {
		if (!wanted.has(row.date)) { await ctx.db.delete(row._id); continue; }
		const echo = wanted.get(row.date), doubt = echo && doubted.has(row.date) ? true as const : undefined;
		if (row.echo !== echo || row.doubt !== doubt) await ctx.db.patch(row._id, { echo, echoAt: !echo ? undefined : row.echo === echo ? row.echoAt : now, doubt });
		wanted.delete(row.date);
	}
	for (const [date, echo] of wanted) {
		await ctx.db.insert('availability', {
			propertyId: source.propertyId, date, status: 'blocked', source: site as Doc<'availability'>['source'], icalSourceId: source._id, ...(echo ? { echo, echoAt: now, ...(doubted.has(date) ? { doubt: true as const } : {}) } : {})
		});
	}
	return { blockedNights: listed.size, conflicts };
}

/** A stay whose nights open again: a line on Today when it was a guest, else it just goes. */
async function letGo(ctx: MutationCtx, site: string, stay: SiteStay, range: Range, today: string, now: number, quiet: boolean) {
	if (quiet || !worthTelling(site, { ...stay, ...range }, today)) await ctx.db.delete(stay._id);
	else await ctx.db.patch(stay._id, { ...range, goneAt: now, news: 'cancelled', newsAt: now, was: undefined, left: undefined, leftAt: undefined, keptUntil: undefined, clash: undefined });
}

const BACK = { left: undefined, leftAt: undefined, keptUntil: undefined };
/** Everything known of a guest that no longer holds once another one has the nights. */
const OTHER_GUEST = { ...BACK, guestName: undefined, accepted: undefined, open: undefined };

/**
 * Applies one whole read of a calendar. Nights are closed at once, and opened only when that is certain: a calendar that
 * suddenly lists nothing or far less, has an event we can't read, or is a new address with nothing in common keeps its
 * nights until a read at least SECOND_READ_MS later says the same, or staff open them. Once a stay has begun, tonight
 * stays closed until staff say so. Nights that are only ours coming back are never kept.
 */
export async function applyRead(ctx: MutationCtx, source: Source, read: { stays: FeedStay[]; skipped: SkippedEvent[]; cancelled: string[] }, now: number) {
	const today = resortTodayIso(), site = source.platform;
	const feed = read.stays.filter(stay => stay.end > today);
	if (feed.length > MAX_FEED_STAYS) refuse('refused', TOO_MANY_STAYS);
	const baseline = source.appliedAt === undefined, quiet = baseline || source.lastSyncedAt === undefined;
	if (baseline) await adoptGuests(ctx, source, today);
	const rows = new Map((await comingRows(ctx, source._id, today)).map(row => [row.date, row]));
	if (baseline && rows.size && (await ctx.db.get(source.propertyId))?.icalExportToken) {
		// Closed before we kept whose night it is, on nights of ours: the site may have them from our first link.
		for (const night of rangesTold(await nightsToTell(ctx, source.propertyId, '', today, now)).flatMap(range => nightsAhead(range, today))) {
			const row = rows.get(night);
			if (!row || row.echo) continue;
			await ctx.db.patch(row._id, { echo: 'unsure', echoAt: now });
			rows.set(night, { ...row, echo: 'unsure' });
		}
	}
	const { echoOf } = await heardBy(ctx, source, now, today);
	/** Nights that are a guest's there, before and after this read. */
	const guestBefore = (stay: Range) => nightsAhead(stay, today).filter(night => rows.has(night) && !likelyOurs(rows.get(night)!.echo) && rows.get(night)!.echo !== 'unsure');
	const guestAfter = (stay: FeedStay) => nightsAhead(stay, today).filter(night => isReservation(stay) || (rows.has(night) ? rows.get(night)!.echo === undefined : echoOf(night) === undefined));

	let known = await liveStays(ctx, source._id, today);
	if (baseline && !known.length && rows.size) {
		// Nights closed before stays were kept count as stays from here on.
		for (const range of nightRuns([...rows.keys()])) await ctx.db.insert('icalStays', { propertyId: source.propertyId, sourceId: source._id, site, ...range, seenAt: now });
		known = await liveStays(ctx, source._id, today);
	}
	const { same, moved, gone, added } = compareStays(known, feed, today);
	const listed = new Set(feed.flatMap(stay => nightsAhead(stay, today)));
	const unread = read.skipped.filter(event => event.why !== 'repeats');
	const unreadIds = new Set(unread.map(event => event.uid).filter(Boolean)), cancelled = new Set(read.cancelled);
	/** What a stay that is gone really leaves open: not what the calendar still lists, nor ours. */
	const missing = new Map(gone.map(stay => [stay, (stay.left ? nightsAhead(stay, today) : guestBefore(stay)).filter(night => !listed.has(night))]));
	const guests = known.filter(stay => mayBeGuest(site, stay) && guestBefore(stay).length);
	const guestsGone = guests.filter(stay => !stay.left && missing.get(stay)?.length && !(stay.uid && cancelled.has(stay.uid))).length;
	const guestsLeft = guests.filter(stay => !missing.get(stay)?.length).length;
	const newAddress = source.lastSyncedAt === undefined && !same.length && !moved.length;
	const doubtful = !listed.size || unread.length > 0 || newAddress || guestsGone >= MANY_GONE || (guestsGone >= 2 && guestsGone > guestsLeft);

	for (const { was, now: seen } of same) {
		const next = { uid: seen.uid, title: seen.title, link: seen.link };
		// The same nights under another reservation: somebody else booked them since.
		if (was.link && seen.link && was.link !== seen.link) {
			await ctx.db.patch(was._id, { ...next, ...OTHER_GUEST, seenAt: now, ...(!quiet && worthTelling(site, seen, today) ? { news: 'new' as const, newsAt: now, was: undefined } : {}) });
		} else if (was.uid !== seen.uid || was.title !== seen.title || was.link !== seen.link || was.left) await ctx.db.patch(was._id, { ...next, ...BACK });
	}
	for (const { was, now: seen } of moved) {
		const other = was.link && seen.link && was.link !== seen.link;
		const tell = !quiet && worthTelling(site, seen, today) && guestBefore(was).join() !== guestAfter(seen).join();
		await ctx.db.patch(was._id, {
			...(other ? OTHER_GUEST : BACK), start: seen.start, end: seen.end, title: seen.title, link: seen.link, seenAt: now, accepted: undefined, open: undefined,
			...(tell ? { news: 'moved' as const, newsAt: now, was: { start: was.start, end: was.end } } : {})
		});
	}
	const names = new Map<string, string>();
	for (const stay of gone) {
		const nights = missing.get(stay)!;
		// Joined with its neighbour, or cut in two: the name goes with the nights.
		if (stay.guestName) for (const night of guestBefore(stay)) if (listed.has(night)) names.set(night, stay.guestName);
		const [first, ...rest] = nightRuns(nights);
		if (!first || stay.open) { await ctx.db.delete(stay._id); continue; }
		const range = { ...first, start: first.start === today ? stay.start : first.start };
		const keptUntil = stay.uid !== undefined && unreadIds.has(stay.uid) ? now + SECOND_READ_MS : stay.leftAt === undefined ? (doubtful ? now + SECOND_READ_MS : now) : stay.keptUntil ?? now;
		const keep = !(stay.uid && cancelled.has(stay.uid)) && (now < keptUntil || hasBegun(site, { ...stay, ...range }, today));
		if (!keep) { await letGo(ctx, site, stay, range, today, now, quiet); continue; }
		const kept = { ...range, left: true as const, leftAt: stay.leftAt ?? now, keptUntil };
		await ctx.db.patch(stay._id, kept);
		for (const part of rest) await ctx.db.insert('icalStays', { propertyId: stay.propertyId, sourceId: stay.sourceId, site, title: stay.title, link: stay.link, guestName: stay.guestName, seenAt: stay.seenAt, ...kept, ...part });
	}
	for (const stay of added) {
		const isNew = guestAfter(stay).some(night => !rows.has(night)), name = isReservation(stay) ? undefined : nightsAhead(stay, today).map(night => names.get(night)).find(Boolean);
		await ctx.db.insert('icalStays', {
			propertyId: source.propertyId, sourceId: source._id, site, start: stay.start, end: stay.end, uid: stay.uid, title: stay.title, link: stay.link, seenAt: now, ...(name ? { guestName: name } : {}),
			...(!quiet && isNew && worthTelling(site, stay, today) ? { news: 'new' as const, newsAt: now } : {})
		});
	}
	for (const old of await ctx.db.query('icalStays').withIndex('by_sourceId_and_goneAt_and_end', q => q.eq('sourceId', source._id).gt('goneAt', 0).lt('goneAt', now - NEWS_MS)).take(50)) {
		await ctx.db.delete(old._id);
	}
	return await settle(ctx, source, now);
}

/** Whether a calendar that says the same as last time must be applied all the same: a wait is over, or our link said something new. */
export async function isDue(ctx: ReadCtx, source: Source, stays: readonly SiteStay[], now: number) {
	const last = source.appliedAt ?? 0, passed = (at: number | undefined) => at !== undefined && at > last && at <= now;
	const link = source.linkKey ? await linkRead(ctx, source.propertyId, source.linkKey) : null;
	return now - last >= SECOND_READ_MS || resortTodayIso(last) !== resortTodayIso(now) || stays.some(stay => stay.left && passed(stay.keptUntil))
		|| Boolean(link && ((link.changedAt ?? 0) >= last || link.told.some(item => passed(item.until))));
}

/** Staff open nights by hand: of stays a calendar dropped for good, of others until the site lists other dates. */
export async function openNights(ctx: MutationCtx, source: Source, stays: readonly SiteStay[], now: number) {
	for (const stay of stays) {
		if (stay.left) await ctx.db.delete(stay._id);
		else await ctx.db.patch(stay._id, { open: true, clash: undefined, news: undefined, newsAt: undefined, was: undefined });
	}
	return await settle(ctx, source, now);
}

/** A calendar that is no longer read keeps its guests' nights, not ours that it had from us. */
export async function dropOurs(ctx: MutationCtx, sourceId: Id<'icalSources'>) {
	for (const row of await comingRows(ctx, sourceId, resortTodayIso())) if (row.echo === 'sure') await ctx.db.delete(row._id);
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
