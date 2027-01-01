import { addDays, isCalendarDate } from './dates';
import { refuse } from './refuse';
import { resortLocalParts } from './time';

/** One closed range in another site's calendar: nights from `start` up to, not including, `end`. */
export type FeedStay = { start: string; end: string; uid?: string; title?: string; link?: string };
/** An event we could not take over whole: `repeats` counts only its first dates, the others none. */
export type SkippedEvent = { why: 'repeats' | 'no_date' | 'bad_dates'; date?: string; title?: string; uid?: string };

/** The ending of every event id in our own links, so our nights are known when a site sends them back. */
export const OWN_UID = '@spinandstay.com';

/** A timed event that ends this late takes that night too: nobody checks out in the evening. */
const EVENING = '18:00';
const MAX_TITLE = 120, MAX_LINK = 500, MAX_UID = 300;

type Moment = { date: string; time: string | null };

/** A date, or a time as its own clock shows it. A UTC time is read on the resort's clock. */
function moment(value: string | undefined): Moment | null {
  const match = /^(\d{4})-?(\d{2})-?(\d{2})(?:T(\d{2}):?(\d{2})(?::?\d{2})?(Z)?)?$/i.exec(value?.trim() ?? '');
  if (!match) return null;
  const date = `${match[1]}-${match[2]}-${match[3]}`, time = match[4] === undefined ? null : `${match[4]}:${match[5]}`;
  if (!isCalendarDate(date) || (time !== null && (time > '23:59' || match[5] > '59'))) return null;
  return match[6] ? resortLocalParts(Date.parse(`${date}T${time}:00Z`)) : { date, time };
}

/** DURATION in minutes ("P3D", "PT72H"), or null. */
function minutes(value: string): number | null {
  const match = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:\d+S)?)?$/i.exec(value.trim());
  return match ? ((Number(match[1] ?? 0) * 7 + Number(match[2] ?? 0)) * 24 + Number(match[3] ?? 0)) * 60 + Number(match[4] ?? 0) : null;
}

/** The nights an event takes. No end means one night, and a timed event takes the nights it covers. */
function nightsOf(event: Record<string, string>): { start: string; end: string } | 'no_date' | 'bad_dates' {
  const start = moment(event.DTSTART);
  if (!start) return 'no_date';
  let end: Moment | null;
  if (event.DTEND !== undefined) end = moment(event.DTEND);
  else {
    const length = event.DURATION === undefined ? 0 : minutes(event.DURATION);
    const at = length === null ? null : new Date(Date.parse(`${start.date}T${start.time ?? '00:00'}:00Z`) + length * 60_000).toISOString();
    end = at === null ? null : { date: at.slice(0, 10), time: start.time === null ? null : at.slice(11, 16) };
  }
  if (!end || end.date < start.date) return 'bad_dates';
  const until = end.time !== null && end.time >= EVENING ? addDays(end.date) : end.date;
  return { start: start.date, end: until > start.date ? until : addDays(start.date) };
}

const text = (value: string | undefined, max: number) => {
  const plain = value?.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').replace(/\s+/g, ' ').trim().slice(0, max);
  return plain || undefined;
};

/** The first web address about a reservation, from the event's own link or its description. */
function reservationLink(event: Record<string, string>): string | undefined {
  const words = `${event.URL ?? ''} ${(event.DESCRIPTION ?? '').replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1')}`;
  return words.match(/https:\/\/[^\s"'<>\\]+/gi)?.find(url => url.length <= MAX_LINK && /reserv|booking/i.test(url));
}

/**
 * Reads another site's calendar. DTEND is exclusive. One odd event never stops the rest: it is turned into nights where
 * that is clear, else it is listed in `skipped`. Events that are cancelled, or our own coming back, are left out.
 * Throws on structurally incomplete input, so a page, an error or a cut-off file can't release existing nights.
 */
export function readCalendar(input: string): { stays: FeedStay[]; skipped: SkippedEvent[]; /** Ids of events the site itself calls cancelled. */ cancelled: string[] } {
  const lines = input.replace(/^\uFEFF/, '').replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const stays: FeedStay[] = [], skipped: SkippedEvent[] = [], cancelled: string[] = [];
  const open: string[] = [];
  let calendars = 0;
  let event: Record<string, string> | null = null;
  for (const line of lines) {
    const boundary = /^(BEGIN|END):([A-Z0-9-]+)\s*$/i.exec(line);
    if (boundary) {
      const name = boundary[2].toUpperCase();
      if (boundary[1].toUpperCase() === 'BEGIN') {
        const parent = open[open.length - 1];
        if (parent === undefined ? name !== 'VCALENDAR' : name === 'VCALENDAR' || (name === 'VEVENT' && parent !== 'VCALENDAR')) {
          throw new Error('Malformed calendar: unexpected BEGIN:' + name); // invariant-only: provider data
        }
        open.push(name);
        if (name === 'VEVENT') event = {};
        continue;
      }
      if (open.pop() !== name) throw new Error('Malformed calendar: unexpected END:' + name); // invariant-only: provider data
      if (name === 'VCALENDAR') calendars++;
      if (name !== 'VEVENT') continue;
      const uid = text(event?.UID, MAX_UID);
      if (event?.STATUS?.trim().toUpperCase() === 'CANCELLED') {
        if (uid) cancelled.push(uid);
      } else if (event && !uid?.endsWith(OWN_UID)) {
        const nights = nightsOf(event), title = text(event.SUMMARY, MAX_TITLE), link = reservationLink(event);
        const named = { ...(uid ? { uid } : {}), ...(title ? { title } : {}) };
        if (typeof nights === 'string') {
          const date = moment(event.DTSTART)?.date;
          skipped.push({ why: nights, ...(date ? { date } : {}), ...named });
        } else {
          stays.push({ ...nights, ...named, ...(link ? { link } : {}) });
          if (event.RRULE || event.RDATE) skipped.push({ why: 'repeats', date: nights.start, ...named });
        }
      }
      event = null;
      continue;
    }
    // Only the event's own properties count; nested components such as VALARM keep theirs.
    if (event && open[open.length - 1] === 'VEVENT') {
      const colon = valueAt(line);
      if (colon >= 0) event[line.slice(0, colon).split(';')[0].toUpperCase()] = line.slice(colon + 1);
    }
  }
  if (open.length > 0 || calendars === 0) throw new Error('Malformed calendar: incomplete VCALENDAR'); // invariant-only: provider data
  return { stays, skipped, cancelled };
}

/** Where a line's value starts: the first colon outside a quoted parameter (`TZID="GMT+07:00"`). */
function valueAt(line: string): number {
  let quoted = false;
  for (let at = 0; at < line.length; at++) {
    if (line[at] === '"') quoted = !quoted;
    else if (line[at] === ':' && !quoted) return at;
  }
  return line.indexOf(':');
}

export function assertSafeIcalUrl(value: string): string {
  let url: URL;
  try { url = new URL(value.trim().replace(/^webcal:/i, 'https:')); }
  catch { return refuse('refused', 'Paste the whole calendar link, starting with https://'); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || !host.includes('.') ||
      host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
      /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) {
    refuse('refused', 'Paste the calendar link from the other site. It starts with https://');
  }
  if (url.pathname.endsWith('/ical/export') && url.searchParams.has('token')) {
    refuse('refused', 'This is our own link. Paste the one the other site gives you.');
  }
  return url.toString();
}
