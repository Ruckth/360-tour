import { internal } from '../../_generated/api';
import type { ActionCtx } from '../../_generated/server';
import { resortTodayIso } from '../../shared/time';

const compactDate = (date: string) => date.replace(/-/g, '');

/** GET /ical/export?token=… (routed in convex/http.ts): a villa's booked and blocked nights as an iCalendar feed. */
export async function handleIcalExport(ctx: Pick<ActionCtx, 'runQuery'>, request: Request): Promise<Response> {
  const token = new URL(request.url).searchParams.get('token');
  if (!token) return new Response('Not found', { status: 404 });
  const data = await ctx.runQuery(internal.bookings.calendar.ical.getExport, { token, from: resortTodayIso() });
  if (!data) return new Response('Not found', { status: 404 });
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Spin and Stay//Booking Calendar//EN', 'CALSCALE:GREGORIAN'];
  for (const booking of data.bookings) {
    lines.push('BEGIN:VEVENT', `UID:booking-${booking.id}@spinandstay.com`, `DTSTART;VALUE=DATE:${compactDate(booking.start)}`, `DTEND;VALUE=DATE:${compactDate(booking.end)}`, 'SUMMARY:Reserved', 'END:VEVENT');
  }
  for (const block of data.blocks) {
    const next = new Date(Date.parse(`${block.date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    lines.push('BEGIN:VEVENT', `UID:block-${block.id}@spinandstay.com`, `DTSTART;VALUE=DATE:${compactDate(block.date)}`, `DTEND;VALUE=DATE:${compactDate(next)}`, 'SUMMARY:Unavailable', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return new Response(lines.join('\r\n') + '\r\n', { headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'no-store' } });
}
