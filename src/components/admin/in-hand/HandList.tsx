import type { Doc } from "convex/_generated/dataModel";
import { bedsShortText } from "convex/shared/beds";
import { resortTime24 } from "convex/shared/time";
import { useEffect, useRef, type ReactNode } from "react";
import { StaffAvatar } from "@/components/admin/StaffAvatar";
import { cn } from "@/lib/utils";
import { formatDate } from "@/shared/format/dates";
import { showHeld, useHandScene, type HandSceneStore } from "./scene";

/** The empty places of the open day as a list: each start, and who is free then. */
export function HandList({ store, staff, today, views }: { store: HandSceneStore; /** In the order of the columns. */ staff: readonly Doc<"staff">[]; today: string; /** The way to the day and the week, on a phone. */ views: ReactNode }) {
  const scene = useHandScene(store), start = scene?.held[0]?.start, chosen = useRef<HTMLLIElement>(null);
  useEffect(() => { showHeld(chosen.current); }, [start]);
  if (!scene) return null;
  const { date, tiles, held, waiting, take } = scene, day = scene.dates.find((one) => one.date === date);
  const starts = [...new Set([...tiles, ...held].map((one) => one.start))].sort((a, b) => a - b);
  return (
    <div data-slot="hand-list" className="min-h-0 flex-1 overflow-y-auto border-t border-border">
      <div className="sticky top-0 z-10 flex min-h-11 items-center gap-3 border-b border-border bg-[color-mix(in_oklab,var(--color-card),var(--color-muted)_60%)] px-4 text-sm">
        <h3 className="min-w-0 flex-1 font-semibold">{date === today ? "Today, " : ""}{formatDate(date, { style: "short", weekday: true })}</h3>
        <span className={cn("text-xs tabular-nums", day?.left ? "font-semibold text-emerald-800 dark:text-emerald-300" : "text-muted-foreground")}>{!day || day.left === null ? "…" : day.closed ? "nobody works" : day.left ? `${day.left} free` : "full"}</span>
        {views}
      </div>
      <ul>
        {starts.map((start) => (
          <li key={start} ref={held.some((piece) => piece.start === start) ? chosen : undefined} className="flex min-h-14 scroll-mt-12 items-start gap-3 border-b border-border px-4 py-1.5">
            <span className="w-11 shrink-0 pt-3 text-sm font-semibold tabular-nums">{resortTime24(start)}</span>
            <span className="flex min-w-0 flex-1 flex-wrap gap-1.5">
              {staff.map((person) => {
                const piece = held.find((one) => one.start === start && one.staffId === person._id), tile = tiles.find((one) => one.start === start && one.staffId === person._id), one = piece ?? tile;
                if (!one) return null;
                return (
                  <button
                    key={person._id}
                    type="button"
                    {...(piece ? { "data-held-place": "" } : { "data-empty-place": "" })}
                    aria-pressed={piece !== undefined}
                    aria-disabled={waiting}
                    aria-label={`${person.name}, ${resortTime24(start)} to ${resortTime24(one.end)}, ${piece ? "chosen" : "free"}${tile?.short ? `. ${bedsShortText(tile.short)}` : ""}`}
                    // The mouse leaves the focus where it is, so Enter keeps meaning the button in the bar.
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={(event) => { if (!waiting && tile && !piece) take(tile, event.detail === 0); }}
                    className={cn(
                      "flex min-h-11 min-w-0 items-center gap-2 rounded-lg border-[1.5px] px-2.5 text-start text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      piece ? piece.stays ? "border-foreground! bg-card" : "border-transparent! bg-primary text-primary-foreground dark:bg-[#f1ede4] dark:text-[#1c2433]"
                        : tile?.short ? "border-dashed border-amber-700! bg-card text-amber-800 hover:bg-background dark:border-amber-400! dark:text-amber-300"
                        : "border-dashed border-emerald-700! bg-card text-emerald-800 hover:bg-background dark:border-emerald-500! dark:text-emerald-300",
                      waiting && "opacity-60",
                    )}
                  >
                    <StaffAvatar staff={person} className="size-6 text-[11px]" />
                    <span className="min-w-0 break-words">{person.name}</span>
                  </button>
                );
              })}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
