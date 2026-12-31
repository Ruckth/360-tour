import { nightsBetween } from "convex/shared/dates";
import { Plus } from "lucide-react";
import { useEffect, useRef, type CSSProperties } from "react";
import { datesWords, nightsText, type StayPlace } from "@/lib/admin/in-hand/villas";
import { cn } from "@/lib/utils";
import { showHeld, useHandScene } from "./scene";
import { spokenPlace, type HeldStay, type StaySceneStore, type VillaLook } from "./stay-scene";

/** What the nights cost, and how many people sleep there, in place of what the villa earned. */
export function VillaAbout({ store, villaId }: { store: StaySceneStore; villaId: string }) {
  const villa = useHandScene(store)?.villas.get(villaId);
  return <span className="text-xs text-muted-foreground tabular-nums">{villa?.about ?? "not for this stay"}</span>;
}

/** The empty places, the gaps that are too short and the held stay in one villa's row. */
export function VillaPlaces({ store, villaId, row, shown, place }: {
  store: StaySceneStore; villaId: string;
  /** Which row it is, for the arrow keys. */
  row: number;
  shown: { from: string; to: string };
  /** Where these nights lie in the row. */
  place: (from: string, to: string) => CSSProperties;
}) {
  const scene = useHandScene(store), villa = scene?.villas.get(villaId);
  if (!scene || !villa) return null;
  const here = <One extends { villaId: string; from: string; to: string }>(ones: readonly One[]) => ones.filter((one) => one.villaId === villaId && one.from < shown.to && one.to > shown.from);
  return (
    <>
      {here(scene.short).map((gap) => (
        <div key={gap.from} role="gridcell" aria-label={`${villa.name}, ${datesWords(gap)}, only ${nightsText(gap.nights)} free`} style={place(gap.from, gap.to)} className="@container pointer-events-none absolute inset-y-1.5 grid place-items-center overflow-hidden rounded-md border border-dashed border-foreground/25! text-xs text-muted-foreground tabular-nums">
          <span aria-hidden className="text-center leading-tight">{gap.nights}<span className="hidden @min-[3.25rem]:inline"> {gap.nights === 1 ? "night" : "nights"}</span></span>
        </div>
      ))}
      {here(scene.tiles).map((tile) => <EmptyPlace key={tile.from} tile={tile} villa={villa} row={row} style={place(tile.from, tile.to)} waiting={scene.waiting} onTake={scene.take} />)}
      {here(scene.own ? [scene.own] : []).map((own) => (
        <div key="own" aria-hidden data-own-place="" style={place(own.from, own.to)} className="pointer-events-none absolute inset-y-1 z-20 rounded-md border border-foreground!" />
      ))}
      {here(scene.held ? [scene.held] : []).map((held) => <HeldPlace key="held" held={held} style={place(held.from, held.to)} waiting={scene.waiting} />)}
    </>
  );
}

function EmptyPlace({ tile, villa, row, style, waiting, onTake }: { tile: StayPlace; villa: VillaLook; row: number; style: CSSProperties; waiting: boolean; onTake: (tile: StayPlace, keyboard: boolean) => void }) {
  return (
    // An unconfirmed stay lies under it, and would show at both edges.
    <div role="gridcell" className={cn("absolute inset-y-1 z-20 px-px", tile.asks && "bg-card")} style={style}>
      <button
        type="button"
        data-empty-place=""
        {...{ "data-stop": `${tile.villaId} place ${tile.from}`, "data-row": row, "data-from": tile.from, "data-to": tile.to }}
        aria-disabled={waiting}
        aria-label={spokenPlace(villa, tile)}
        // The mouse leaves the focus where it is, so Enter keeps meaning the button in the bar.
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          event.stopPropagation();
          if (!waiting) onTake(tile, event.detail === 0);
        }}
        className={cn(
          "@container flex size-full min-h-11 scroll-my-4 items-center justify-center overflow-hidden rounded-md border-[1.5px] border-dashed bg-card text-xs tabular-nums outline-none hover:bg-background focus-visible:ring-2 focus-visible:ring-ring",
          // The calendar's card gives everything in it one border colour.
          tile.asks ? "border-amber-700! text-amber-800 dark:border-amber-400! dark:text-amber-300" : "border-emerald-700! text-emerald-800 dark:border-emerald-500! dark:text-emerald-300",
          waiting && "opacity-60",
        )}
      >
        <span className="flex min-w-0 items-center gap-1 @max-[4rem]:flex-col @max-[4rem]:gap-0">
          <Plus aria-hidden className="size-3.5 shrink-0" />
          <span className="grid min-w-0 text-center leading-tight @max-[2.5rem]:hidden">
            <b className="hidden font-semibold @min-[7rem]:block">{nightsText(nightsBetween(tile.from, tile.to))}{tile.asks ? <span className="font-normal">, ask first</span> : null}</b>
            <span className="@max-[4rem]:text-[0.6875rem] @max-[7rem]:font-semibold">{villa.total}</span>
          </span>
        </span>
      </button>
    </div>
  );
}

/** The only filled block on the calendar; an outline while a stay that moves is still in its old place. The bar says the same in words, so a screen reader skips it here. */
function HeldPlace({ held, style, waiting }: { held: HeldStay; style: CSSProperties; waiting: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { showHeld(box.current); }, [held.villaId, held.from]);
  return (
    <div ref={box} aria-hidden data-held-place="" className="pointer-events-none absolute inset-y-1 z-30 scroll-mt-20 scroll-mb-4 px-px" style={style}>
      <div className={cn("@container grid h-full content-center overflow-hidden rounded-md px-1.5 text-xs leading-tight shadow-md", held.stays ? "border-2 border-foreground! bg-card text-foreground" : "bg-primary text-primary-foreground dark:bg-[#f1ede4] dark:text-[#1c2433]", waiting && "opacity-70")}>
        <span className="truncate font-semibold @max-[4rem]:text-[0.6875rem]">{held.title || nightsText(nightsBetween(held.from, held.to))}</span>
        <span className="truncate tabular-nums @max-[2.5rem]:hidden @max-[4rem]:text-[0.6875rem]"><span className="hidden @min-[9rem]:inline">{datesWords(held)} · </span>{held.what}</span>
      </div>
    </div>
  );
}
