import { useCallback, useEffect, useState } from "react";
import { isCalendarDate } from "convex/shared/dates";
import { resortTodayIso } from "convex/shared/time";
import { useStaffAccess } from "@/components/admin/staff-access";
import { keep, readKept } from "@/lib/react/kept-for-tab";
import { useAddress } from "@/platform/address-state";

/**
 * The day a calendar shows, in its address (`?date=`, left out for today), so Back, a refresh and a shared link keep
 * it. Coming back through the menu finds it again in this tab, until the day is over.
 */
export function useShownDate(calendar: "hotel" | "spa") {
  const address = useAddress();
  const owner = useStaffAccess().email ?? "";
  const today = resortTodayIso();
  const asked = address.params.get("date");
  const inAddress = asked && isCalendarDate(asked) ? asked : null;
  const [state, setState] = useState(() => ({ seen: inAddress, day: inAddress ?? readKept(`date:${calendar}`, owner, today) ?? today }));
  if (inAddress !== state.seen) setState({ seen: inAddress, day: inAddress ?? state.day });
  const { day } = state;
  useEffect(() => {
    keep(`date:${calendar}`, owner, day === today ? null : day, today);
  }, [calendar, owner, day, today]);
  // Restored from this tab: the address says it too.
  const [restored] = useState(() => (!inAddress && day !== today ? day : null));
  const { write } = address;
  useEffect(() => { if (restored) write({ date: restored }); }, [restored, write]);
  const show = useCallback((next: string) => {
    setState((now) => ({ ...now, day: next }));
    // Another day ends a link's "open ones only".
    write({ date: next === today ? null : next, scope: null });
  }, [write, today]);
  return {
    day,
    /** Whether the address named it, so a link decides over what this tab remembered. */
    linked: inAddress !== null,
    show,
  };
}
