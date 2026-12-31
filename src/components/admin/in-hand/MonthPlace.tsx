import { Plus } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { monthMarks, type MonthMark } from "@/lib/admin/in-hand/stay-month";
import { showHeld, useHandScene } from "./scene";
import type { StaySceneStore } from "./stay-scene";

export type MonthMarks = ReturnType<typeof monthMarks>;
/** Gives the month what to draw: its bars are the calendar's own, so they lie between the stays. */
export function MonthPlaces({ store, shown: { from, to }, onMarks }: { store: StaySceneStore; shown: { from: string; to: string }; onMarks: (marks: MonthMarks | null) => void }) {
  const scene = useHandScene(store);
  useLayoutEffect(() => { onMarks(scene && monthMarks(scene, { from, to })); }, [scene, from, to, onMarks]);
  useLayoutEffect(() => () => onMarks(null), [onMarks]);
  return null;
}

/** A free place or the held stay as a bar of the month; its own button, words and colours come from the calendar around it. */
export function MonthPlace({ store, mark, starts }: { store: StaySceneStore; mark: MonthMark; /** The first of its bars: a stay goes on into the next week. */ starts: boolean }) {
  const waiting = useHandScene(store)?.waiting ?? true;
  const box = useRef<HTMLSpanElement>(null), { held, asks, name, what, title } = mark;
  useEffect(() => { if (held && starts) showHeld(box.current); }, [held, starts, mark.from, mark.villaId]);
  if (held) return (
    <span ref={box} data-held-place={mark.stays ? "stays" : ""} className="grid w-full min-w-0 scroll-mt-24 scroll-mb-4 text-xs leading-4">
      <span className="truncate font-semibold">{title || name}</span>
      <span className="truncate font-normal">{title ? name : what}</span>
      {mark.stays ? <span aria-hidden className="absolute inset-0 rounded-[inherit] border-2 border-foreground!" /> : null}
    </span>
  );
  return (
    <span data-empty-place={asks ? "ask" : ""} className={cn("@container flex w-full min-w-0 items-center gap-1.5 text-xs leading-4", asks ? "text-amber-800 dark:text-amber-300" : "text-emerald-800 dark:text-emerald-300", waiting && "opacity-60")}>
      {/* One night on a phone has no room for words: its button says them. */}
      <Plus aria-hidden className="size-3 shrink-0 @max-[4.5rem]:mx-auto" />
      <span className="grid min-w-0 @max-[4.5rem]:hidden"><span className="truncate font-medium">{name}</span><span className="truncate font-normal tabular-nums">{asks ? "ask first · " : ""}{what}</span></span>
      <span aria-hidden className={cn("absolute inset-0 rounded-[inherit] border-[1.5px] border-dashed", asks ? "border-amber-700! dark:border-amber-400!" : "border-emerald-700! dark:border-emerald-500!")} />
    </span>
  );
}
