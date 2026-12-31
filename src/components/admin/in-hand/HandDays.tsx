import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { useHandScene, type HandSceneStore } from "./scene";

/** The week above the calendar while a booking is in the hand, with how many more of that massage fit each day. */
export function HandDays({ store, before, children }: { store: HandSceneStore; /** Until the bar is there. */ before: ReactNode; children?: ReactNode }) {
  const scene = useHandScene(store), strip = useRef<HTMLDivElement>(null), date = scene?.date;
  // With large text the seven days are wider than a phone: the chosen one is in sight.
  useEffect(() => {
    const box = strip.current?.getBoundingClientRect(), day = strip.current?.querySelector("[aria-pressed=true]")?.getBoundingClientRect();
    if (box && day) strip.current!.scrollLeft += Math.min(0, day.left - box.left) + Math.max(0, day.right - box.right);
  }, [date]);
  if (!scene) return before;
  return (
    <div data-testid="hand-days" className="flex min-w-0 items-center gap-1 border-b border-border px-1 py-1 sm:px-2">
      <Button variant="ghost" size="icon" className="w-9 border-0 max-sm:w-7 pointer-coarse:min-w-0" aria-label="Seven days earlier" onClick={() => scene.week(-1)}><ChevronLeft aria-hidden className="size-4" /></Button>
      <div ref={strip} role="group" aria-label="Day" className="grid min-w-0 flex-1 grid-cols-[repeat(7,minmax(max-content,1fr))] overflow-x-auto [scrollbar-width:none]">
        {scene.dates.map(({ date, left, closed }) => {
          const [weekday, number] = [formatDate(date, { style: "short", weekday: true }).slice(0, 3), Number(date.slice(8))], open = date === scene.date;
          const free = left === null ? "looking" : closed ? "nobody works" : left ? `${left} free` : "full";
          return (
            <button
              key={date}
              type="button"
              aria-pressed={open}
              aria-label={`${formatDate(date, { style: "short", weekday: true })}, ${free}`}
              onClick={() => scene.go(date)}
              className={cn("min-h-11 min-w-0 rounded-lg px-1 py-1 text-center text-[13px] leading-tight whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-3 sm:text-start", open ? "bg-muted" : "hover:bg-muted/60")}
            >
              <span className="block"><span className={cn("max-sm:block", !open && "text-muted-foreground")}>{weekday}</span> <b className="font-semibold tabular-nums">{number}</b></span>
              <span aria-hidden className={cn("block text-xs font-semibold tabular-nums", left && !closed ? "text-emerald-800 dark:text-emerald-300" : "font-normal text-muted-foreground")}>
                {left === null ? "…" : closed ? "off" : left ? <>{left}<span className="hidden sm:inline"> free</span></> : "full"}
              </span>
            </button>
          );
        })}
      </div>
      <Button variant="ghost" size="icon" className="w-9 border-0 max-sm:w-7 pointer-coarse:min-w-0" aria-label="Seven days later" onClick={() => scene.week(1)}><ChevronRight aria-hidden className="size-4" /></Button>
      {children}
    </div>
  );
}
