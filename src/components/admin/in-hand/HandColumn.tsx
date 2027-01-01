import type { Id } from "convex/_generated/dataModel";
import { bedsShortText } from "convex/shared/beds";
import { resortMidnight, resortTime24 } from "convex/shared/time";
import { Plus } from "lucide-react";
import { useEffect, useRef, type CSSProperties } from "react";
import { startIn } from "@/lib/admin/in-hand/places";
import { cn } from "@/lib/utils";
import { placeUnder, showHeld, useHandScene, type HandPiece, type HandSceneStore, type HandTile } from "./scene";

/** The empty places and the held booking in one therapist's column of the day. */
export function HandColumn({ store, staffId, name, date, from, block }: {
  store: HandSceneStore;
  staffId: Id<"staff">;
  name: string;
  date: string;
  from: number;
  /** Where these minutes lie in the column. Given, so the calendar's code stays in one piece with the calendar. */
  block: (start: number, end: number, from: number) => CSSProperties;
}) {
  const scene = useHandScene(store);
  if (!scene || scene.date !== date) return null;
  const midnight = resortMidnight(date), style = (start: number, until: number) => block((start - midnight) / 60_000, (until - midnight) / 60_000, from);
  return (
    <>
      {scene.tilesOn(date).filter((tile) => tile.staffId === staffId).map((tile) => (
        <EmptyPlace key={tile.start} tile={tile} name={name} style={style(tile.start, tile.until)} waiting={scene.waiting} onTake={scene.take} />
      ))}
      {scene.held.filter((piece) => piece.staffId === staffId).map((piece) => (
        <HeldPlace key={piece.person} piece={piece} style={style(piece.start, piece.end)} rest={style(piece.end, piece.until)} waiting={scene.waiting} />
      ))}
    </>
  );
}

function EmptyPlace({ tile, name, style, waiting, onTake }: { tile: HandTile; name: string; style: CSSProperties; waiting: boolean; onTake: (tile: HandTile, keyboard: boolean) => void }) {
  const [start, end] = [resortTime24(tile.start), resortTime24(tile.end)];
  return (
    <button
      type="button"
      data-empty-place=""
      aria-disabled={waiting}
      aria-label={`${name}, ${start} to ${end}, free${tile.short ? `. ${bedsShortText(tile.short)}` : ""}`}
      // The mouse leaves the focus where it is, so Enter keeps meaning the button in the bar.
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.stopPropagation();
        const under = tile.last !== undefined && event.detail ? placeUnder(event) : null;
        if (!waiting) onTake(under ? { ...tile, start: startIn(tile, under.start) } : tile, event.detail === 0);
      }}
      style={style}
      className={cn(
        "@container absolute inset-x-0.5 z-20 flex min-h-6 scroll-my-4 scroll-ms-(--ec-gutter-width,4.5rem) items-center justify-center overflow-hidden rounded-md border-[1.5px] border-dashed bg-card text-sm tabular-nums outline-none hover:bg-background focus-visible:ring-2 focus-visible:ring-ring",
        // The day is drawn high enough for a finger; only a stretch for a break can be lower.
        tile.last === undefined && "pointer-coarse:min-h-11",
        // The calendar's card gives everything in it one border colour.
        tile.short ? "border-amber-700! text-amber-800 dark:border-amber-400! dark:text-amber-300" : "border-emerald-700! text-emerald-800 dark:border-emerald-500! dark:text-emerald-300",
        waiting && "opacity-60",
      )}
    >
      <span className="flex items-center gap-1 @min-[7rem]:gap-1.5">
        <Plus aria-hidden className="size-3.5 shrink-0" />
        <span><b className="font-semibold">{start}</b><span className={cn("text-xs @min-[8rem]:inline", tile.last === undefined ? "hidden" : "block text-center")}> to {end}</span></span>
      </span>
    </button>
  );
}

/** The only filled block on the calendar; an outline while a booking that moves is still in its old place. The bar says the same in words, so a screen reader skips it here. */
function HeldPlace({ piece, style, rest, waiting }: { piece: HandPiece; style: CSSProperties; rest: CSSProperties; waiting: boolean }) {
  const box = useRef<HTMLDivElement>(null), low = piece.end - piece.start < 45 * 60_000;
  useEffect(() => {
    showHeld(box.current);
  }, [piece.start, piece.staffId]);
  return (
    <>
      <div
        ref={box}
        aria-hidden
        data-held-place=""
        style={style}
        className={cn("@container pointer-events-none absolute inset-x-0.5 z-30 block min-h-6 scroll-my-8 scroll-ms-(--ec-gutter-width,4.5rem) overflow-hidden leading-tight rounded-md px-2 py-1 shadow-md", piece.stays ? "border-2 border-foreground! bg-card text-foreground" : "bg-primary text-primary-foreground dark:bg-[#f1ede4] dark:text-[#1c2433]", waiting && "opacity-70")}
      >
        <span className={cn("text-sm font-semibold tabular-nums", low ? "me-1.5" : "block")}>{resortTime24(piece.start)}<span className="hidden @min-[7rem]:inline">–{resortTime24(piece.end)}</span></span>
        <span className={cn("text-xs", low ? "whitespace-nowrap" : "block break-words")}>{piece.title}<span className="hidden @min-[7rem]:inline">{piece.title ? " · " : ""}{piece.what}</span></span>
      </div>
      {piece.until > piece.end ? <div aria-hidden style={rest} className={cn("pointer-events-none absolute inset-x-0.5 z-20 rounded-md", piece.stays ? "bg-foreground/10" : "bg-primary/25 dark:bg-[#f1ede4]/30")} /> : null}
    </>
  );
}
