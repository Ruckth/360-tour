import { addDays, nightsBetween } from "convex/shared/dates";

/* How many nights the hotel calendar asks about, small enough for the page itself: it asks while the bar is still on its way. */

export const nightsText = (nights: number) => `${nights} ${nights === 1 ? "night" : "nights"}`;

/** Nights `openStays` serves at most. */
export const MOST_ASKED = 150;
/** Longer stays are booked in the full form. */
export const MOST_NIGHTS = 90;
/** Before the first day on screen, to step back. */
const BEFORE = 14;
type Days = { from: string; to: string };
/** Rounded up, so one night more or less asks nothing new. */
const roundUp = (nights: number) => [7, 14, 30].find((round) => round >= nights) ?? MOST_NIGHTS;

/**
 * The nights to ask about: the days on screen, some before them, and as many after as the stay is long, so a place that
 * goes on past the screen is known whole. The chosen nights too while the calendar is a few weeks away from them;
 * further off (`reaches` is false) they are let go.
 */
export function nightsToAsk(shown: Days, nights: number, since: string, chosen?: Days): Days & { reaches: boolean } {
  const after = roundUp(nights);
  const span = ({ from, to }: Days): Days => {
    const before = addDays(from, -BEFORE), first = before > since ? before : since;
    return { from: first, to: addDays(to > first ? to : first, after) };
  };
  if (!chosen) return { ...span(shown), reaches: true };
  const both = span({ from: chosen.from < shown.from ? chosen.from : shown.from, to: chosen.to > shown.to ? chosen.to : shown.to });
  return nightsBetween(both.from, both.to) <= MOST_ASKED ? { ...both, reaches: true } : { ...span(shown), reaches: false };
}

/** Where to look when nothing is left: on both sides of a fixed day, else after what was read. */
export function furtherToAsk(asked: Days, nights: number, since: string, arrival?: string): Days {
  if (arrival !== undefined) {
    const before = addDays(arrival, -30);
    return { from: before > since ? before : since, to: addDays(arrival, 30 + roundUp(nights)) };
  }
  const from = addDays(asked.to, 1 - nights);
  return { from, to: addDays(from, MOST_ASKED) };
}

/** Whether the arrival is over or the guest is in the villa, so it can't be another day. */
export const hasArrived = (stay: { stayStatus?: string; checkIn: string }, today: string) => Boolean(stay.stayStatus) || stay.checkIn < today;
/** A stay that can still move or get longer: it isn't cancelled, and its last day isn't over. */
export const isAhead = (stay: { status: string; stayStatus?: string; checkOut: string }, today: string) => stay.status !== "cancelled" && stay.stayStatus !== "checked_out" && stay.checkOut >= today;
