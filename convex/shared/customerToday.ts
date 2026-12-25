import { v } from 'convex/values';

/** What counts as "has a visit today" (resort day): the one rule for every place that opens customers by it. */

/** A visit that goes on past midnight counts until it is finished, and no longer than this after its start. */
export const LATE_VISIT_MS = 12 * 3_600_000;

/** An appointment that counts as a visit on this resort day, `now` being a time of that day. */
export function appointmentToday(appointment: { status: string; start: number }, day: { start: number; end: number }, now = Date.now()) {
  if (appointment.start < day.start) return appointment.status === 'in_service' && now < appointment.start + LATE_VISIT_MS;
  return appointment.status !== 'cancelled' && appointment.status !== 'no_show' && appointment.start < day.end;
}

/** When an appointment that counts now (appointmentToday) stops counting: with the resort day, or 12 hours after the start of one still going on from yesterday. */
export const appointmentTodayUntil = ({ start }: { start: number }, day: { start: number; end: number }) => start < day.start ? start + LATE_VISIT_MS : day.end;

/** A stay that counts as a visit on this resort day: the day of arrival up to and including the day of leaving. */
export function stayToday(booking: { status: string; checkIn: string; checkOut: string }, date: string) {
  return booking.status !== 'cancelled' && booking.checkIn <= date && date <= booking.checkOut;
}

type StayLink = { status: string; source?: string; stayStatus?: string; customerLink?: { source: string } };

/**
 * An unpaid stay from the website or a chat: whoever is linked to it is there by the phone or email its guest
 * typed, and anyone can type someone else's. Until it is paid, confirmed or checked in, or staff link the
 * customer, it says nothing about who is here.
 */
export const onlyTyped = (booking: StayLink) => booking.status === 'pending' && booking.stayStatus === undefined
  && booking.source !== undefined && booking.source !== 'admin' && booking.customerLink?.source !== 'staff';

/** A stay that opens the customer linked to it on this resort day. The stay itself can be worked with by stayToday. */
export function stayOpensCustomer(booking: StayLink & Parameters<typeof stayToday>[0], date: string) {
  return stayToday(booking, date) && !onlyTyped(booking);
}

/**
 * Taken by every read that depends on "a visit today", and never read: the server has its own clock. The
 * browser sends the resort day it shows (useForToday), so after midnight the same screen is a new read
 * with a new answer, not yesterday's from a subscription nothing wakes.
 */
export const seenOnArg = { seenOn: v.optional(v.string()) };
