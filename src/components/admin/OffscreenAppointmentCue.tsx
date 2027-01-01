import type { Doc } from "convex/_generated/dataModel";
import { useEffect, useRef, useState } from "react";
import { useEventCalendar } from "@/components/reui/event-calendar/event-calendar";
import { Button } from "@/components/ui/button";
import { staffTime } from "@/shared/format/dates";

type Appointment = Doc<"appointments">;

/** A column's next off-screen booking remains reachable without guessing a scroll. */
export function OffscreenAppointmentCue({ resourceId, appointments }: { resourceId: string; appointments: Appointment[] }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [cue, setCue] = useState<{ start: number; direction: string } | null>(null);
  useEffect(() => {
    const root = anchor.current?.closest('[data-slot="event-calendar-resource-view"]');
    const viewport = root?.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]');
    const column = Array.from(root?.querySelectorAll<HTMLElement>('[data-ec-resource]') ?? []).find(el => el.dataset.ecResource === resourceId && el.dataset.slot === 'event-calendar-day-column');
    if (!viewport || !column) return;
    const update = () => {
      const windowRect = viewport.getBoundingClientRect();
      const columnRect = column.getBoundingClientRect();
      const start = Number(column.dataset.ecBoundsStart);
      const minutes = Number(column.dataset.ecBoundsEnd) - start;
      const offscreen = appointments.map(a => {
        const [h, m] = staffTime(a.start).split(':').map(Number);
        const top = columnRect.top + (h * 60 + m - start) / minutes * columnRect.height;
        return { start: a.start, top };
      }).sort((a, b) => a.start - b.start).find(a => a.top > windowRect.bottom - 24 || a.top < windowRect.top);
      setCue(offscreen ? { start: offscreen.start, direction: offscreen.top < windowRect.top ? '↑' : '↓' } : null);
    };
    viewport.addEventListener('scroll', update, { passive: true });
    // The column grows and shrinks with the zoom while the viewport keeps its size.
    // Reports once by itself after the first layout, so no column asks for one of its own while the day is drawn.
    const observer = new ResizeObserver(update); observer.observe(viewport); observer.observe(column);
    return () => { viewport.removeEventListener('scroll', update); observer.disconnect(); };
  }, [resourceId, appointments]);
  const calendar = useEventCalendar();
  return <span ref={anchor} className="absolute right-0 top-1/2 -translate-y-1/2">{cue ? <Button size="sm" variant="ghost" className="min-h-11 px-2 text-[13px] pointer-coarse:text-sm" aria-label={`Show appointment at ${staffTime(cue.start)}`} onClick={() => calendar.api.scrollToTime(new Date(cue.start))}>{cue.direction === "↓" ? "Next" : "Earlier"} {staffTime(cue.start)} {cue.direction}</Button> : null}</span>;
}
