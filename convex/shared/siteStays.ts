import { v } from 'convex/values';
import { addDays, nightsBetween, stayDates } from './dates';
import type { FeedStay } from './ical';

/** Sites whose calendars can be linked. */
export const SITES = ['airbnb', 'booking_com', 'agoda', 'expedia', 'trip_com', 'google'] as const;
export type Site = (typeof SITES)[number];
export const siteValidator = v.union(v.literal('airbnb'), v.literal('booking_com'), v.literal('agoda'), v.literal('expedia'), v.literal('trip_com'), v.literal('google'));

/** Calendars are read and told this many nights ahead: a stay on our website may begin in a year and still end within it. */
export const NIGHTS_AHEAD = 400;
/** Nights that suddenly left a calendar open again only when a later read, at least this long after, still lacks them. */
export const SECOND_READ_MS = 6 * 60 * 60_000;
/** Longer closed ranges are a season, not a guest, unless the site calls them a reservation. */
const LONGEST_STAY = 90;

export type Range = { start: string; end: string };
/**
 * What a site was told through our link, and since when. `until` is set once a later read of the link no longer had it:
 * the site needs a while to open those nights again.
 */
export type Told = Range & { since: number; until?: number };
type Known = Range & Pick<FeedStay, 'uid' | 'title' | 'link'>;

const later = (a: string, b: string) => a > b ? a : b;
/** The part of a range from today on; sites drop the days that passed, each in its own way. */
export const fromToday = (range: Range, today: string): Range => ({ start: later(range.start, today), end: range.end });

/** Nights of a range from today on, within the time calendars are read for. */
export function nightsAhead(range: Range, today: string): string[] {
  const last = addDays(today, NIGHTS_AHEAD), { start } = fromToday(range, today), end = range.end < last ? range.end : last;
  return end > start ? stayDates(start, end) : [];
}

/** The site itself says this is a reservation: with a link to it, or with the guest's name ("Reserved - Dana"). */
const isReservation = (stay: Known) => Boolean(stay.link) || /^reserved\s*[-:]\s*\S/i.test(stay.title ?? '');

/** Airbnb and Expedia name what is only closed; there it is never a guest. Elsewhere a closed range may be one, unless it is a whole season. */
export function mayBeGuest(site: string, stay: Known): boolean {
  if (isReservation(stay)) return true;
  return nightsBetween(stay.start, stay.end) <= LONGEST_STAY
    && !((site === 'airbnb' || site === 'expedia') && /not available|unavailable|blocked|closed/i.test(stay.title ?? ''));
}

/** Whether a change of this stay is worth a line on Today. */
export const worthTelling = (site: string, stay: Known, today: string) =>
  mayBeGuest(site, stay) && stay.end > today && stay.start < addDays(today, NIGHTS_AHEAD - 60);

/** Somebody may be in the villa now. A calendar that drops this stay does not open tonight. */
export const hasBegun = (site: string, stay: Known, today: string) =>
  stay.start <= today && mayBeGuest(site, stay);

/** Whether these nights are exactly one or more ranges the site was told before they showed up in its calendar. */
function wasTold(range: Range, seenAt: number, told: readonly Told[], today: string): boolean {
  const { start, end } = fromToday(range, today);
  const known = told.filter(item => item.since <= seenAt).map(item => fromToday(item, today)).filter(item => item.end > item.start);
  if (!known.some(item => item.start === start) || !known.some(item => item.end === end)) return false;
  let reached = start;
  for (const item of known.sort((a, b) => a.start.localeCompare(b.start))) if (item.start <= reached) reached = later(reached, item.end);
  return reached >= end;
}

/**
 * Which stays are our own nights, sent back by a site that read our link. Only what lines up with what we told that
 * site, and showed up after it could know: a guest it booked inside, across or before our nights is never one of these.
 * A site may cut one range into pieces, so neighbours are looked at together too.
 */
export function echoes<T extends Known & { seenAt: number }>(site: string, stays: readonly T[], told: readonly Told[], today: string): Set<T> {
  const found = new Set<T>();
  let run: T[] = [];
  const close = () => {
    if (run.length > 1 && wasTold({ start: run[0].start, end: run[run.length - 1].end }, Math.min(...run.map(stay => stay.seenAt)), told, today)) for (const stay of run) found.add(stay);
    run = [];
  };
  for (const stay of stays.filter(item => !isReservation(item)).sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end))) {
    if (wasTold(stay, stay.seenAt, told, today)) found.add(stay);
    if (run.length && run[run.length - 1].end !== stay.start) close();
    run.push(stay);
  }
  close();
  return found;
}

/** What changed between the stays we have and the ones a calendar lists now. */
export function compareStays<K extends Known, F extends FeedStay>(known: readonly K[], feed: readonly F[], today: string) {
  const same: { was: K; now: F }[] = [], moved: { was: K; now: F }[] = [];
  const left = new Set(known), fresh = new Set(feed);
  const pair = (list: typeof same, was: K, now: F) => { list.push({ was, now }); left.delete(was); fresh.delete(now); };
  const at = (range: Range) => { const { start, end } = fromToday(range, today); return `${start} ${end}`; };
  // The same nights: with the same id first, then under a new one, for sites that write new ids each time.
  for (const byId of [true, false]) {
    const waiting = new Map<string, K[]>();
    const key = (stay: Known) => byId ? `${at(stay)} ${stay.uid ?? ''}` : at(stay);
    for (const was of left) waiting.set(key(was), [...waiting.get(key(was)) ?? [], was]);
    for (const now of [...fresh]) { const was = waiting.get(key(now))?.shift(); if (was) pair(same, was, now); }
  }
  // Other nights under one id: moved. An id several events share says nothing.
  const once = <T extends Known>(all: readonly T[]) => {
    const count = new Map<string, number>();
    for (const stay of all) if (stay.uid) count.set(stay.uid, (count.get(stay.uid) ?? 0) + 1);
    return (stay: T) => stay.uid !== undefined && count.get(stay.uid) === 1;
  };
  const [knownOnce, feedOnce] = [once(known), once(feed)];
  const byUid = new Map([...left].filter(knownOnce).map(was => [was.uid, was]));
  for (const now of [...fresh]) { const was = feedOnce(now) ? byUid.get(now.uid) : undefined; if (was) pair(moved, was, now); }
  return { same, moved, gone: [...left], added: [...fresh] };
}

/** Nights in a row as ranges. */
export function nightRuns(nights: readonly string[]): Range[] {
  const runs: Range[] = [];
  for (const night of [...new Set(nights)].sort()) {
    const last = runs[runs.length - 1];
    if (last?.end === night) last.end = addDays(night);
    else runs.push({ start: night, end: addDays(night) });
  }
  return runs;
}

/** What we told a site, brought up to date by a new read of our link. A range it no longer has stays for a while. */
export function toldNow(before: readonly Told[], sent: readonly Range[], now: number, since: (range: Range) => number | undefined): Told[] {
  const key = ({ start, end }: Range) => `${start} ${end}`;
  const old = new Map(before.map(item => [key(item), item])), current = new Set(sent.map(key));
  return [
    ...sent.map(({ start, end }) => ({ start, end, since: old.get(key({ start, end }))?.since ?? since({ start, end }) ?? now })),
    ...before.filter(item => !current.has(key(item)) && (item.until ?? now + SECOND_READ_MS) > now).map(item => ({ ...item, until: item.until ?? now + SECOND_READ_MS })),
  ];
}

const HOSTS: Record<Site, RegExp | null> = {
  airbnb: /(^|\.)airbnb\.(com|(com?\.)?[a-z]{2})$/, booking_com: /(^|\.)booking\.com$/, agoda: /(^|\.)agoda\.com$/,
  expedia: /(^|\.)(expedia\.(com|(com?\.)?[a-z]{2})|expediapartnercentral\.com)$/, trip_com: /(^|\.)(trip|ctrip)\.com$/, google: null,
};
/** The reservation's address, only when it is on the site's own domain: a calendar is somebody else's text. */
export function siteLink(site: string, link: string | undefined): string | undefined {
  if (!link) return undefined;
  try { return HOSTS[site as Site]?.test(new URL(link).hostname.toLowerCase()) ? link : undefined; } catch { return undefined; }
}

/** The name of a site's place in our links: `airbnb`, then `airbnb-2` for a second listing. */
export function nextLinkKey(site: Site, used: readonly string[]): string {
  if (!used.includes(site)) return site;
  let number = 2;
  while (used.includes(`${site}-${number}`)) number++;
  return `${site}-${number}`;
}
/** The site a link was made for; anything else is the old link, which leaves out all other sites' nights. */
export const linkKeyOf = (value: string | null): string => value && new RegExp(`^(${SITES.join('|')})(-[2-9])?$`).test(value) ? value : '';
