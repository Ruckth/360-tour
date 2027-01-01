import { appointmentHoldExpiresAt, isPendingServiceHold } from './serviceRange';
import { mergeRanges, type Range } from './schedule';
import { DAY_MS } from './time';

/**
 * A booking needs cover while its therapist is away for any of its time. It is worked out wherever it is shown or
 * counted and never stored, so taking the time off away, giving the booking to somebody else or cancelling it is enough.
 */

export type Away = { start: number; end: number };

type Visit = Parameters<typeof appointmentHoldExpiresAt>[0] & Parameters<typeof isPendingServiceHold>[0] & { start: number; end: number; blockedUntil: number };

/** How far ahead somebody is asked for: time off can be planned that long. */
export const COVER_AHEAD_MS = 366 * DAY_MS;

/** The most one press gives away, and the most one list plans. */
export const MAX_GIVEN = 40;

/** Until when it can need cover: its end, or when an unpaid online hold runs out. */
export const coverUntil = (visit: Visit) => isPendingServiceHold(visit) ? Math.min(visit.end, appointmentHoldExpiresAt(visit)) : visit.end;

/**
 * Booked or arrived, not over, and its therapist is away for some of their time with it, the turnaround too. With a
 * massage that has begun the therapist is there.
 */
export const needsCover = (visit: Visit, away: readonly Away[], now: number) =>
	(visit.status === 'booked' || visit.status === 'arrived') && coverUntil(visit) > now
	&& away.some(off => off.start < visit.blockedUntil && off.end > visit.start);

/** Time off joined, so a booking under two of them is found once. */
export const joinAway = (away: readonly Away[]): Away[] => mergeRanges(away.map(({ start, end }): Range => [start, end])).map(([start, end]) => ({ start, end }));
