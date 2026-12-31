import { internal } from '../../_generated/api';
import type { ActionCtx } from '../../_generated/server';
import { addDays } from '../../shared/dates';
import { OWN_UID } from '../../shared/ical';
import { resortTodayIso } from '../../shared/time';

const compactDate = (date: string) => date.replace(/-/g, '');
const event = (id: string, start: string, end: string, summary: string) => [
  'BEGIN:VEVENT', `UID:${id}${OWN_UID}`, `DTSTART;VALUE=DATE:${compactDate(start)}`, `DTEND;VALUE=DATE:${compactDate(end)}`, `SUMMARY:${summary}`, 'END:VEVENT',
];

/**
 * GET /ical/export?token=…&for=airbnb (routed in convex/http.ts): the nights a villa is taken, as an iCalendar feed. With
 * `for`, also those other sites sold, never that site's own. Links from before `for` keep working and list ours only.
 */
export async function handleIcalExport(ctx: Pick<ActionCtx, 'runQuery' | 'runMutation'>, request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams, token = params.get('token');
  if (!token) return new Response('Not found', { status: 404 });
  const data = await ctx.runQuery(internal.bookings.calendar.ical.getExport, { token, ...(params.has('for') ? { for: params.get('for')! } : {}), from: resortTodayIso() });
  if (!data) return new Response('Not found', { status: 404 });
  // The closed nights matter more than our note of them: without it, staff only get a warning too many.
  try { await ctx.runMutation(internal.bookings.calendar.ical.recordRead, { propertyId: data.propertyId, key: data.key, told: data.told }); }
  catch (error) { console.error('Calendar link read was not recorded', error); }
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Spin and Stay//Booking Calendar//EN', 'CALSCALE:GREGORIAN',
    ...data.bookings.flatMap(booking => event(`booking-${booking.id}${booking.part ? `-${booking.start}` : ''}`, booking.start, booking.end, 'Reserved')),
    ...data.blocks.flatMap(block => event(`block-${block.id}`, block.date, addDays(block.date), 'Unavailable')),
    ...data.imports.flatMap(stay => event(`import-${stay.id}-${stay.start}`, stay.start, stay.end, 'Unavailable')),
    'END:VCALENDAR',
  ];
  return new Response(lines.join('\r\n') + '\r\n', { headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'no-store' } });
}
