import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { resortTodayIso } from "convex/shared/time";
import { useMemo } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import { useNow } from "@/lib/staff-bookings";
import { useResortBusinessDate } from "@/shared/format/dates";

/** "2 need cover". */
export const coverWords = (count: number, more = false) => `${count}${more ? "+" : ""} ${count === 1 ? "needs" : "need"} cover`;
/** Said once the one press gave them away. */
export const givenWords = (count: number) => `${count} ${count === 1 ? "booking is" : "bookings are"} with somebody else now, same time`;
/** Whether somebody may see the bookings it is about. */
const useSeesCover = () => useStaffAccess().capabilities.services;

/** The bookings whose therapist is away, as they are at `now`: what is over by then needs nobody. */
export function stillOpen<Row extends { start: number; until: number }>(rows: readonly Row[], now: number) {
  const open = rows.filter((row) => row.until > now), first = open[0] && resortTodayIso(open[0].start);
  return { rows: open, count: open.length, first };
}

/**
 * Every booking from today on whose therapist is away: the one answer behind "2 need cover" on the calendar, the roster
 * and Today. `ready`: the page is there; it is asked after it, and never for somebody who can't see the calendar.
 */
export function useNeedsCover(ready: boolean) {
  const sees = useSeesCover(), today = useResortBusinessDate(), now = useNow();
  const answer = useQuery(api.services.cover.needsCover, ready && sees ? { today } : "skip");
  return useMemo(() => ({ ...stillOpen(answer?.rows ?? [], now), more: answer?.more ?? false }), [answer, now]);
}
