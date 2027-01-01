import type { Doc } from "convex/_generated/dataModel";
import { resortTime24 } from "convex/shared/time";
import { useEffect, useRef, type CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { shareOf, timeAt, type Hours } from "@/lib/admin/in-hand/week";
import { formatDate } from "@/shared/format/dates";
import { showHeld, useHandScene, type HandPiece, type HandSceneStore } from "./scene";

/** How many more fit that day, under its date. */
export function HandWeekHead({ store, date }: { store: HandSceneStore; date: string }) {
  const day = useHandScene(store)?.dates.find((one) => one.date === date);
  const words = !day || day.left === null ? "…" : day.closed ? "off" : day.left ? <>{day.left}<span className="max-sm:sr-only"> free</span></> : "full";
  return <span className={cn("block text-xs tabular-nums", day?.left && !day.closed ? "font-semibold text-emerald-800 dark:text-emerald-300" : "text-muted-foreground")}>{words}</span>;
}

/**
 * One therapist's day while a booking is in the hand. The places are too small to press one by one, so the whole
 * day is pressed and the closest place to the finger is taken.
 */
export function HandWeekCell({ store, person, date, hours }: { store: HandSceneStore; person: Doc<"staff">; date: string; hours: Hours }) {
  const scene = useHandScene(store);
  if (!scene) return null;
  const tiles = scene.tilesOn(date).filter((tile) => tile.staffId === person._id), held = scene.date === date ? scene.held.filter((piece) => piece.staffId === person._id) : [];
  const day = formatDate(date, { style: "short", weekday: true }), starts = tiles.map((tile) => `${resortTime24(tile.start)}${tile.last === undefined ? tile.short ? " (beds full)" : "" : ` to ${resortTime24(tile.until)}`}`);
  return (
    <button
      type="button"
      data-week-places={tiles.length}
      aria-disabled={scene.waiting}
      // With nothing free there is nothing to choose here; a press still says why.
      tabIndex={tiles.length ? 0 : -1}
      aria-label={`${person.name}, ${day}, ${held.length ? `chosen: ${resortTime24(held[0].start)}. ` : ""}${starts.length ? `free at ${starts.join(", ")}` : "nothing free"}`}
      // The mouse leaves the focus where it is, so Enter keeps meaning the button in the bar.
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        if (!scene.waiting) scene.tapDay(person._id, date, event.detail === 0 ? null : timeAt((event.clientY - box.top) / box.height, date, hours));
      }}
      className="absolute inset-0 w-full overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {tiles.map((tile) => (
        <span
          key={tile.start} aria-hidden data-week-place={resortTime24(tile.start)} style={shareOf({ start: tile.start, end: tile.until }, date, hours) ?? { display: "none" }}
          className={cn("absolute inset-x-0.5 block border-y border-transparent! bg-clip-padding [container-type:size] sm:inset-x-1", scene.waiting && "opacity-60")}
        >
          <span className={cn(
            "grid h-full place-items-center rounded-sm border border-dashed bg-card text-[11px] leading-none font-semibold tabular-nums",
            tile.short ? "border-amber-700! text-amber-800 dark:border-amber-400! dark:text-amber-300" : "border-emerald-700! text-emerald-800 dark:border-emerald-500! dark:text-emerald-300",
          )}>
            <span className="hidden [@container(min-height:0.8rem)_and_(min-width:2rem)]:block">{resortTime24(tile.start)}</span>
          </span>
        </span>
      ))}
      {held.map((piece) => <Held key={piece.person} piece={piece} style={shareOf(piece, date, hours) ?? { display: "none" }} />)}
    </button>
  );
}

function Held({ piece, style }: { piece: HandPiece; style: CSSProperties }) {
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => { showHeld(box.current); }, [piece.start, piece.staffId]);
  return (
    <span
      ref={box} aria-hidden data-week-held={resortTime24(piece.start)} style={style}
      className={cn("absolute inset-x-0.5 z-10 grid min-h-2 scroll-mt-20 scroll-mb-3 place-items-center rounded-sm text-[11px] leading-none font-semibold tabular-nums [container-type:size] sm:inset-x-1", piece.stays ? "border-2 border-foreground! bg-card text-foreground" : "bg-primary text-primary-foreground dark:bg-[#f1ede4] dark:text-[#1c2433]")}
    >
      <span className="hidden [@container(min-height:0.7rem)_and_(min-width:2rem)]:block">{resortTime24(piece.start)}</span>
    </span>
  );
}
