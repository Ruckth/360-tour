import { paginationOptsValidator } from 'convex/server';
import { v } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { ActionCtx, MutationCtx, QueryCtx } from '../../_generated/server';
import { adminAction, adminMutation, adminQuery, internalAction, internalMutation, internalQuery } from '../../auth/model';
import { maintenancePaused } from '../../lib/maintenance';
import { addDays } from '../../shared/dates';
import { assertSafeIcalUrl, readCalendar } from '../../shared/ical';
import { refuse } from '../../shared/refuse';
import { linkKeyOf, nextLinkKey, NIGHTS_AHEAD, siteValidator, type Site } from '../../shared/siteStays';
import { resortTodayIso } from '../../shared/time';
import { assertValidIsoDate } from '../../shared/validation';
import { applyRead, comingNights, dropOurs, dropSource, isDue, keyFor, liveStays, markOverlaps, MAX_FEED_STAYS, nightsToTell, rangesTold, recordLinkRead, TOO_MANY_STAYS } from '../private/siteStays';

const MAX_FEED_BYTES = 1_000_000;
/** Events that could not be read, named on screen; the count of the rest is not worth a longer row. */
const MAX_SKIPPED = 5;
/** Calendars one villa can have. */
const MAX_SOURCES = 50;

/** Rows handled per transaction when a calendar's closed nights get another site's name. */
const SOURCE_ROW_BATCH = 200;

const sourcesOf = (ctx: Pick<QueryCtx, 'db'>, propertyId: Id<'properties'>) =>
  ctx.db.query('icalSources').withIndex('by_property', q => q.eq('propertyId', propertyId)).take(MAX_SOURCES);

/**
 * Connects a site's calendar. One of the same site that was removed before comes back with its new address: its nights
 * stay closed until the new calendar has been read. `linkKey` is the link of ours that staff already copied for it.
 */
export const addSource = adminMutation({
  args: { propertyId: v.id('properties'), platform: siteValidator, icalUrl: v.string(), linkKey: v.optional(v.string()) },
  handler: async (ctx, { linkKey, ...args }) => {
    if (!await ctx.db.get(args.propertyId)) refuse('not_found', 'Property not found');
    const icalUrl = assertSafeIcalUrl(args.icalUrl), sources = await sourcesOf(ctx, args.propertyId);
    if (sources.length >= MAX_SOURCES) refuse('refused', `A villa can have at most ${MAX_SOURCES} calendars`);
    if (sources.some(source => !source.removedAt && !source.deletingAt && source.icalUrl === icalUrl)) refuse('refused', 'This calendar is already connected.');
    const removed = sources.filter(source => source.removedAt && !source.deletingAt && source.platform === args.platform);
    const back = removed.find(source => source.linkKey === linkKey) ?? removed[0];
    if (back) {
      await ctx.db.patch(back._id, { icalUrl, removedAt: undefined, ...unread(back) });
      return back._id;
    }
    const used = sources.flatMap(source => source.linkKey ?? []);
    return await ctx.db.insert('icalSources', { ...args, icalUrl, linkKey: keyFor(used, linkKey, args.platform, nextLinkKey(args.platform, used)) });
  },
});

/** A calendar with a new address: nothing read from it yet, and whatever is being fetched no longer counts. */
const unread = (source: Doc<'icalSources'>) => ({ lastSyncedAt: undefined, lastSyncError: undefined, feedHash: undefined, skipped: undefined, syncTicket: (source.syncTicket ?? 0) + 1 });

/** A villa's calendars, with how many coming nights a removed one still keeps closed. */
export const listSources = adminQuery({
  args: { propertyId: v.id('properties') },
  handler: async (ctx, args) => {
    const sources = (await sourcesOf(ctx, args.propertyId)).filter(source => !source.deletingAt);
    return await Promise.all(sources.map(async source => source.removedAt ? { ...source, closedNights: (await comingNights(ctx, source._id)).length } : source));
  },
});

/** When each of our links was last read by its site. */
export const linkReads = adminQuery({
  args: { propertyId: v.id('properties') },
  handler: async (ctx, args) => (await ctx.db.query('icalLinkReads').withIndex('by_propertyId_and_key', q => q.eq('propertyId', args.propertyId)).take(MAX_SOURCES))
    .flatMap(({ key, readAt }) => readAt ? [{ key, readAt }] : []),
});

async function liveSource(ctx: MutationCtx, sourceId: Id<'icalSources'>) {
  const source = await ctx.db.get(sourceId);
  return source && !source.deletingAt && !source.removedAt ? source : null;
}

/** Relabels one page of a feed's nights; schedules the next page until done. */
async function relabelSourceRows(ctx: MutationCtx, sourceId: Id<'icalSources'>, platform: Site, cursor: string | null) {
  const page = await ctx.db.query('availability').withIndex('by_icalSourceId_and_date', q => q.eq('icalSourceId', sourceId)).paginate({ numItems: SOURCE_ROW_BATCH, cursor });
  for (const row of page.page) if (row.source !== platform) await ctx.db.patch(row._id, { source: platform });
  if (!page.isDone) await ctx.scheduler.runAfter(0, internal.bookings.calendar.ical.continueRelabelSource, { sourceId, platform, cursor: page.continueCursor });
}

export const continueRelabelSource = internalMutation({
  args: { sourceId: v.id('icalSources'), platform: siteValidator, cursor: v.string() },
  handler: async (ctx, args) => {
    // A newer platform change schedules its own relabel.
    if ((await liveSource(ctx, args.sourceId))?.platform !== args.platform) return null;
    await relabelSourceRows(ctx, args.sourceId, args.platform, args.cursor);
    return null;
  },
});

/** The link of ours that this site already has never changes with its name or address here. */
export const updateSource = adminMutation({
  args: { sourceId: v.id('icalSources'), platform: siteValidator, icalUrl: v.string() },
  handler: async (ctx, args) => {
    const source = await liveSource(ctx, args.sourceId);
    if (!source) refuse('not_found', 'Calendar not found');
    const icalUrl = assertSafeIcalUrl(args.icalUrl);
    await ctx.db.patch(args.sourceId, { platform: args.platform, icalUrl, ...(icalUrl !== source.icalUrl ? unread(source) : {}) });
    if (args.platform !== source.platform) {
      for (const stay of await liveStays(ctx, args.sourceId, resortTodayIso())) await ctx.db.patch(stay._id, { site: args.platform });
      await relabelSourceRows(ctx, args.sourceId, args.platform, null);
    }
  },
});

/** Finishes a removal that had begun before nights were kept. */
export const continueRemoveSource = internalMutation({
  args: { sourceId: v.id('icalSources') },
  handler: async (ctx, args) => {
    const source = await ctx.db.get(args.sourceId);
    if (source?.deletingAt) await dropSource(ctx, args.sourceId);
    return null;
  },
});

/**
 * Stops reading a calendar. Its coming nights stay closed, because a guest may have booked them there, until its new link
 * is read or staff open them (`siteStays.openRemoved`). With nothing closed it goes at once.
 */
export const removeSource = adminMutation({
  args: { sourceId: v.id('icalSources') },
  handler: async (ctx, args) => {
    const source = await liveSource(ctx, args.sourceId);
    if (!source) return { closedNights: 0 };
    const nights = await comingNights(ctx, args.sourceId);
    if (!nights.length) {
      await dropSource(ctx, args.sourceId);
      return { closedNights: 0 };
    }
    await dropOurs(ctx, args.sourceId);
    await ctx.db.patch(args.sourceId, { removedAt: Date.now(), syncTicket: (source.syncTicket ?? 0) + 1 });
    return { closedNights: nights.length };
  },
});

export const rotateExportToken = adminMutation({
  args: { propertyId: v.id('properties') },
  handler: async (ctx, args) => {
    const property = await ctx.db.get(args.propertyId);
    if (!property) refuse('not_found', 'Property not found');
    const token = crypto.randomUUID();
    await ctx.db.patch(args.propertyId, { icalExportToken: token });
    // Nobody has read the new links yet; what each site heard before still explains what it lists.
    for (const read of await ctx.db.query('icalLinkReads').withIndex('by_propertyId_and_key', q => q.eq('propertyId', args.propertyId)).take(MAX_SOURCES)) await ctx.db.patch(read._id, { readAt: undefined, changedAt: Date.now() });
    return token;
  },
});

export const getExportToken = adminQuery({
  args: { propertyId: v.id('properties') },
  handler: async (ctx, args) => {
    return (await ctx.db.get(args.propertyId))?.icalExportToken ?? null;
  },
});

/** What the link with this token lists for the site it names (`for`), a year ahead. */
export const getExport = internalQuery({
  /** `from`: the resort's day, which the export sends. Booking sites ask all day long, and one answer can then serve them until a booking changes. */
  args: { token: v.string(), for: v.optional(v.string()), from: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const property = await ctx.db.query('properties').withIndex('by_icalExportToken', q => q.eq('icalExportToken', args.token)).unique();
    if (!property) return null;
    // eslint-disable-next-line convex-queries/no-clock -- an export already running during a deploy sends no day
    const from = args.from ?? resortTodayIso();
    // eslint-disable-next-line convex-queries/no-clock -- an unpaid hold keeps its nights only until it runs out; told a little too long, the site only opens them later
    const now = Date.now();
    const key = linkKeyOf(args.for ?? null), nights = await nightsToTell(ctx, property._id, key, from, now);
    return { propertyId: property._id, key, ...nights, told: rangesTold(nights) };
  },
});

/** Written down before a site gets its answer, so nights it sends back are known as ours. */
export const recordRead = internalMutation({
  args: { propertyId: v.id('properties'), key: v.string(), told: v.array(v.object({ start: v.string(), end: v.string(), maybe: v.optional(v.literal(true)) })) },
  handler: async (ctx, args) => {
    await recordLinkRead(ctx, args.propertyId, args.key, args.told, Date.now());
    return null;
  },
});

export const pageSources = internalQuery({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => await ctx.db.query('icalSources').paginate(args.paginationOpts),
});

/**
 * Starts one sync: allocates a ticket before the feed is fetched. Only the newest ticket may
 * apply its result or record its error; a newer sync, a URL change or a removal invalidates it,
 * so a slow fetch of an old URL (even one changed back since) can never write.
 */
export const beginSync = internalMutation({
  args: { sourceId: v.id('icalSources') },
  handler: async (ctx, args) => {
    const source = await liveSource(ctx, args.sourceId);
    if (!source) return null;
    const ticket = (source.syncTicket ?? 0) + 1;
    await ctx.db.patch(args.sourceId, { syncTicket: ticket });
    return { ticket, icalUrl: source.icalUrl };
  },
});

async function sourceForTicket(ctx: MutationCtx, sourceId: Id<'icalSources'>, ticket: number) {
  const source = await liveSource(ctx, sourceId);
  return source && source.syncTicket === ticket ? source : null;
}

const skippedValidator = v.object({
  why: v.union(v.literal('repeats'), v.literal('no_date'), v.literal('bad_dates')), date: v.optional(v.string()), title: v.optional(v.string()), uid: v.optional(v.string())
});

/**
 * Applies a fetched calendar. A read that says the same as the last one only notes the time and looks for new overlaps:
 * everything is applied again a few times a day, on "Read now", and once kept nights may open.
 */
export const applySource = internalMutation({
  args: {
    sourceId: v.id('icalSources'), ticket: v.number(),
    stays: v.array(v.object({ start: v.string(), end: v.string(), uid: v.optional(v.string()), title: v.optional(v.string()), link: v.optional(v.string()) })),
    skipped: v.optional(v.array(skippedValidator)), cancelled: v.optional(v.array(v.string())), hash: v.optional(v.string()), manual: v.optional(v.boolean()),
  },
  handler: async (ctx, { stays, skipped = [], cancelled = [], ...args }) => {
    const source = await sourceForTicket(ctx, args.sourceId, args.ticket);
    if (!source) return null;
    const now = Date.now(), seen = { lastSyncedAt: now, lastSyncError: undefined };
    if (!args.manual && args.hash && args.hash === source.feedHash && source.lastSyncedAt !== undefined) {
      const known = await liveStays(ctx, source._id, resortTodayIso());
      if (!await isDue(ctx, source, known, now)) {
        await ctx.db.patch(source._id, seen);
        return { unchanged: true, blockedNights: 0, conflicts: await markOverlaps(ctx, source, known, now) };
      }
    }
    for (const { start, end } of stays) {
      assertValidIsoDate(start, 'Feed date');
      assertValidIsoDate(end, 'Feed date');
    }
    const result = await applyRead(ctx, source, { stays, skipped, cancelled }, now);
    const used = source.linkKey ? [] : (await sourcesOf(ctx, source.propertyId)).flatMap(other => other.linkKey ?? []);
    await ctx.db.patch(source._id, {
      ...seen, appliedAt: now, feedHash: args.hash, linkKey: source.linkKey ?? nextLinkKey(source.platform as Site, used),
      skipped: skipped.length ? skipped.slice(0, MAX_SKIPPED).map(({ why, date, title }) => ({ why, date, title })) : undefined,
    });
    return { unchanged: false, ...result };
  },
});

/** Records a failed sync, unless a newer sync, URL change or removal has superseded it. */
export const recordSyncError = internalMutation({
  args: { sourceId: v.id('icalSources'), ticket: v.number(), message: v.string() },
  handler: async (ctx, args) => {
    if (await sourceForTicket(ctx, args.sourceId, args.ticket)) {
      await ctx.db.patch(args.sourceId, { lastSyncError: args.message.slice(0, 200) });
    }
  },
});

type SyncResult = { ok: true; blockedNights: number; conflicts: number } | { ok: false; error: string };

const SUPERSEDED_ERROR = 'This calendar changed while we read it. Press Read now again.';
const NO_ANSWER = 'The other site did not answer. We try again every 30 minutes.';
const NOT_A_CALENDAR = 'This link does not open a calendar. Copy it again from the other site.';
const INCOMPLETE = 'The calendar arrived incomplete, so nothing was changed. We try again every 30 minutes.';

/** What staff can do about a read that failed; the nights stay as they were. */
class ReadFailed extends Error {}

async function fetchCalendar(icalUrl: string): Promise<string> {
  let response: Response, text: string;
  try {
    response = await fetch(icalUrl, { redirect: 'error', headers: { Accept: 'text/calendar' }, signal: AbortSignal.timeout(10_000) });
    text = response.ok && !(Number(response.headers.get('content-length')) > MAX_FEED_BYTES) ? await response.text() : '';
  } catch { throw new ReadFailed(NO_ANSWER); }
  if (!response.ok) throw new ReadFailed(response.status === 429 || response.status >= 500 ? NO_ANSWER : NOT_A_CALENDAR);
  if (text.length > MAX_FEED_BYTES || !text.includes('BEGIN:VCALENDAR')) throw new ReadFailed(NOT_A_CALENDAR);
  return text;
}

function parse(text: string) {
  try { return readCalendar(text); } catch { throw new ReadFailed(INCOMPLETE); }
}

/** What a calendar says, without the ids and times some sites make new for every read. */
async function hashOf(stays: ReturnType<typeof readCalendar>['stays'], skipped: unknown): Promise<string> {
  const says = JSON.stringify([stays.map(({ start, end, title, link }) => [start, end, title, link]).sort(), skipped]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(says));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function syncSourceFeed(ctx: ActionCtx, sourceId: Id<'icalSources'>, manual: boolean): Promise<SyncResult> {
  const started: { ticket: number; icalUrl: string } | null = await ctx.runMutation(internal.bookings.calendar.ical.beginSync, { sourceId });
  if (!started) return { ok: false, error: 'Calendar not found' };
  try {
    const read = parse(await fetchCalendar(assertSafeIcalUrl(started.icalUrl)));
    const today = resortTodayIso(), last = addDays(today, NIGHTS_AHEAD);
    const stays = read.stays.filter(stay => stay.end > today && stay.start < last);
    if (stays.length > MAX_FEED_STAYS) throw new ReadFailed(TOO_MANY_STAYS);
    // An odd event about nights that passed is nobody's business any more.
    const skipped = read.skipped.filter(event => !event.date || event.date >= today).slice(0, 50);
    const applied: { blockedNights: number; conflicts: number } | null = await ctx.runMutation(internal.bookings.calendar.ical.applySource, {
      sourceId, ticket: started.ticket, stays, skipped, cancelled: read.cancelled.slice(0, 1000), hash: await hashOf(stays, [skipped, read.cancelled.length]), manual,
    });
    if (!applied) return { ok: false, error: SUPERSEDED_ERROR };
    return { ok: true, blockedNights: applied.blockedNights, conflicts: applied.conflicts };
  } catch (error) {
    if (!(error instanceof ReadFailed)) console.error('Calendar read failed', error);
    const message = error instanceof ReadFailed ? error.message : 'We could not take over this calendar, so nothing was changed.';
    await ctx.runMutation(internal.bookings.calendar.ical.recordSyncError, { sourceId, ticket: started.ticket, message });
    return { ok: false, error: message };
  }
}

/** "Read now" for one calendar, and its first read right after it was added. */
export const syncSource = adminAction({
  args: { sourceId: v.id('icalSources') },
  handler: async (ctx, args): Promise<SyncResult> => {
    const result = await syncSourceFeed(ctx, args.sourceId, true);
    if (!result.ok && result.error === 'Calendar not found') refuse('not_found', 'Calendar not found');
    return result;
  },
});

export const syncAll = internalAction({
  args: {},
  handler: async (ctx) => {
    if (maintenancePaused()) return;
    let cursor: string | null = null;
    do {
      const page: { page: Doc<'icalSources'>[]; isDone: boolean; continueCursor: string } = await ctx.runQuery(internal.bookings.calendar.ical.pageSources, { paginationOpts: { numItems: 20, cursor } });
      for (const source of page.page) if (!source.deletingAt && !source.removedAt) await syncSourceFeed(ctx, source._id, false);
      cursor = page.isDone ? null : page.continueCursor;
    } while (cursor);
  },
});
