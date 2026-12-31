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
/** After reading our link a site needs a while before its own calendar shows it. */
const CATCH_UP_MS = 60 * 60_000;
/** A slow one needs up to this long; until then a night it still lists, or only now shows, may just be old news. */
const SLOW_SITE_MS = 12 * 60 * 60_000;
/** Longer closed ranges are a season, not a guest, unless the site calls them a reservation. */
export const LONGEST_STAY = 90;

export type Range = { start: string; end: string };
/**
 * Nights a site was told through our link. `until` is set once a later read of the link no longer had them: until then
 * the site may still list them because of us, and a slow one some hours longer. `since`: first told, without a break. `maybe`: told only because another site might have a guest (`again`).
 */
export type Told = Range & { since?: number; until?: number; maybe?: true };
/**
 * Why a site lists a night, decided per night when it first does; sites may join neighbours into one range.
 * - none: it had the night before it could hear of it from us, so it is its own.
 * - `sure`: it was already told this night through its own link. Never passed on, or two sites keep it closed for ever.
 * - `unsure`: only the first link told it, and nobody knows who reads that one. Staff are asked; other sites hear of it
 *   only as of `again`, and it is not kept when it goes.
 * - `again`: it was told this night, but lists it after hearing it is open: it is slow, or sold it since. Others are
 *   told, and after SLOW_SITE_MS it is its own.
 */
export type Echo = 'sure' | 'unsure' | 'again';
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
export const isReservation = (stay: Known) => Boolean(stay.link) || /^reserved\s*[-:]\s*\S/i.test(stay.title ?? '');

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

type Kept = Known & { ours?: Range[]; left?: boolean; keptUntil?: number; open?: boolean };
const within = (ranges: readonly Range[] | undefined, night: string) => Boolean(ranges?.some(range => range.start <= night && night < range.end));

/** A stay its calendar dropped once it began: somebody may be there tonight, the nights after are open. */
export const onlyTonight = (site: string, stay: Kept, today: string, now: number) =>
  Boolean(stay.left && now >= (stay.keptUntil ?? 0) && hasBegun(site, stay, today));

/** The nights a stay keeps closed here, from today on. */
export function heldNights(site: string, stay: Kept, today: string, now: number): string[] {
  if (stay.open) return [];
  const nights = nightsAhead(stay, today);
  return onlyTonight(site, stay, today, now) ? nights.filter(night => night === today) : nights;
}

/** Those a guest of that site may be there for: not ours coming back. */
export const guestNights = (site: string, stay: Kept, today: string, now: number): string[] =>
  mayBeGuest(site, stay) ? heldNights(site, stay, today, now).filter(night => !within(stay.ours, night)) : [];

/** What staff read as the guest's dates when a site joined them with nights of ours. */
export function guestDates(stay: Kept, today: string): Range {
  const nights = stay.ours ? nightsAhead(stay, today).filter(night => !within(stay.ours, night)) : [];
  if (!nights.length) return { start: stay.start, end: stay.end };
  // Began before today: sites cut off what passed, so keep the first day we know.
  return { start: nights[0] === today ? stay.start : nights[0], end: addDays(nights[nights.length - 1]) };
}

/** Not a guest's as far as we know: ours, or a site that may just be late in showing that it is open. */
export const likelyOurs = (echo: Echo | undefined) => echo === 'sure' || echo === 'again';

type Hears = { current: boolean; since: number; maybe: boolean; ending: boolean; /** Ended a few hours ago: a slow site may show it only now. */ ended: boolean };
/** What a site knows of each night from us, at this moment. */
export function hearing(told: readonly Told[], today: string, now: number): (night: string) => Hears {
  const nights = new Map<string, Hears>();
  for (const item of told) {
    const until = item.until ?? Infinity;
    if (until + SLOW_SITE_MS <= now) continue;
    for (const night of nightsAhead(item, today)) nights.set(night, { current: until === Infinity, since: item.since ?? 0, maybe: item.maybe === true, ending: until !== Infinity && until > now, ended: until <= now });
  }
  return night => nights.get(night) ?? { current: false, since: 0, maybe: false, ending: false, ended: false };
}

/** Whose night it is when a site lists it for the first time. `first`: what the first link told, while the site has not read its own. */
export const firstEcho = (hears: Hears, first: boolean): Echo | undefined => hears.current || hears.ending ? 'sure' : hears.ended ? 'again' : first ? 'unsure' : undefined;
/** And at a later read. `waited`: how long it was that already. */
export function nextEcho(was: Echo | undefined, hears: Hears, waited: number): Echo | undefined {
  if (was === 'sure') return hears.current || hears.ending ? 'sure' : 'again';
  // It read its own link, heard that the night is open, and still lists it.
  if (was === 'unsure' && hears.ended) return 'again';
  if (was !== 'again') return was;
  // Somebody else certainly has the night now, and this site was told.
  return hears.current && !hears.maybe ? 'sure' : waited < SLOW_SITE_MS ? 'again' : undefined;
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

/** What we told a site, brought up to date by a new read of our link: night by night, kept as ranges. */
export function toldNow(before: readonly Told[], sent: readonly (Range & { maybe?: true })[], now: number, today: string): Told[] {
  const nights = new Map<string, Omit<Told, keyof Range>>();
  const since = new Map<string, number>();
  for (const { until, maybe, since: first = 0, ...range } of before) {
    if (until === undefined) for (const night of nightsAhead(range, today)) since.set(night, first);
    const ends = until ?? now + (maybe ? SECOND_READ_MS : CATCH_UP_MS);
    if (ends + SLOW_SITE_MS > now) for (const night of nightsAhead(range, today)) nights.set(night, { until: ends, ...(maybe ? { maybe } : {}) });
  }
  for (const sure of [false, true]) for (const range of sent) if (sure === !range.maybe) {
    for (const night of nightsAhead(range, today)) nights.set(night, { since: since.get(night) ?? now, ...(range.maybe ? { maybe: true as const } : {}) });
  }
  const told: Told[] = [];
  for (const night of [...nights.keys()].sort()) {
    const as = nights.get(night)!, last = told[told.length - 1];
    if (last?.end === night && last.until === as.until && last.since === as.since && last.maybe === as.maybe) last.end = addDays(night);
    else told.push({ start: night, end: addDays(night), ...as });
  }
  return told;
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
