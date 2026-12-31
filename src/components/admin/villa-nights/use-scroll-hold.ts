import { useEffect, type RefObject } from "react";
import { useEventCalendar } from "@/components/reui/event-calendar/event-calendar";

/** A finger scrolls the list; once it holds a stay (or nights) and drags, the list stays put. */
export function useScrollHold(element: RefObject<HTMLElement | null>) {
  const calendar = useEventCalendar();
  useEffect(() => {
    const el = element.current;
    if (!el) return;
    const hold = (event: TouchEvent) => {
      const { drag, slotDraft } = calendar.getState();
      if ((drag || slotDraft) && event.cancelable) event.preventDefault();
    };
    // React listens passively, where nothing can be held back.
    el.addEventListener("touchmove", hold, { passive: false });
    return () => el.removeEventListener("touchmove", hold);
  }, [calendar, element]);
}
