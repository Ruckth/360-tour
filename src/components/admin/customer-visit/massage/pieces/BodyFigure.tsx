import { useId } from "react";
import { zoneName, type BodySide, type BodySpot } from "convex/shared/bodyMap";
import { cn } from "@/lib/utils";

/* The figure's shapes, drawn on the viewer's left; the other arm and leg are the same shapes mirrored. */
const HEAD = { cx: 100, cy: 33, rx: 19, ry: 24 };
const MIDDLE = {
  neck: "M90 58Q100 64 110 58L112 74Q100 79 88 74Z",
  top: "M78 81Q100 75 122 81L131 98Q132 120 126 145Q100 151 74 145Q68 120 69 98Z",
  low: "M75 149Q100 155 125 149L123 177Q126 189 130 199Q100 207 70 199Q74 189 77 177Z",
  hip: "M69 203Q100 211 131 203Q137 219 136 234Q118 245 102 237L98 237Q82 245 64 234Q63 219 69 203Z",
};
const PAIRED = {
  sho: "M74 80Q54 82 48 100Q46 108 47 113Q58 114 66 107Q66 94 74 80Z",
  uarm: "M47 117Q57 117 65 111Q66 135 60 159Q52 162 44 159Q42 138 47 117Z",
  farm: "M43 163Q52 166 59 163Q57 189 50 211Q44 213 38 210Q38 186 43 163Z",
  hand: "M37 214Q44 217 50 215Q52 228 46 239Q38 242 34 232Q34 222 37 214Z",
  thigh: "M64 239Q82 249 98 241Q98 280 92 312Q82 316 73 312Q63 280 64 239Z",
  knee: "M73 316Q82 320 92 316Q95 328 91 339Q82 343 74 339Q70 328 73 316Z",
  calf: "M73 343Q82 347 91 343Q95 364 87 398Q82 401 77 398Q68 366 73 343Z",
  foot: "M76 402Q82 404 88 402L91 414Q82 420 69 416Q70 408 76 402Z",
};

/* Unseen, larger places to tap for the small parts, under the shapes so a shape always wins. None reaches over the middle. */
const AREAS = { neck: { x: 78, y: 40, width: 44, height: 39 } };
const PAIRED_AREAS = { hand: { x: 24, y: 210, width: 38, height: 44 }, foot: { x: 56, y: 399, width: 43, height: 40 } };

/**
 * One side of the body, for the eye and the finger only: the list beside it says and does the same
 * with keyboard and screen reader. `onPick` absent = read only.
 */
export default function BodyFigure({ side, spots, onPick, className }: {
  side: BodySide; spots: readonly BodySpot[]; onPick?: (side: BodySide, zone: string) => void; className?: string;
}) {
  const hatch = useId();
  // Seen from behind, the customer's left is on our left; from the front it is on our right.
  const near = side === "back" ? "L" : "R", far = side === "back" ? "R" : "L";
  const part = (zone: string, d: string, mirrored = false) => {
    const mark = spots.find((spot) => spot.side === side && spot.zone === zone)?.mark;
    return (
      <path key={zone} data-zone={`${side}:${zone}`} data-mark={mark} d={d} transform={mirrored ? "translate(200 0) scale(-1 1)" : undefined}
        fill={mark === "avoid" ? `url(#${hatch})` : undefined} onClick={onPick ? () => onPick(side, zone) : undefined}
        className={cn("stroke-card stroke-2", !mark && "fill-muted-foreground/20", mark === "focus" && "fill-teal-700 dark:fill-teal-400", onPick && "cursor-pointer")}>
        <title>{zoneName(side, zone)}</title>
      </path>
    );
  };
  const area = (zone: string, box: { x: number; y: number; width: number; height: number }, mirrored = false) => (
    <rect key={`area:${zone}`} data-zone={`${side}:${zone}`} {...box} x={mirrored ? 200 - box.x - box.width : box.x} fill="transparent" onClick={onPick ? () => onPick(side, zone) : undefined}
      className={onPick ? "cursor-pointer" : undefined} />
  );
  return (
    <figure className="m-0 grid justify-items-center gap-1">
      <svg viewBox="24 4 152 436" aria-hidden="true" focusable="false" className={cn("w-full max-w-44 touch-manipulation", className)}>
        <defs>
          <pattern id={hatch} width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="7" height="7" fill="#f0b6ab" /><rect width="4" height="7" fill="#c2331f" />
          </pattern>
        </defs>
        <ellipse {...HEAD} className="fill-muted-foreground/30" />
        {onPick ? Object.entries(AREAS).map(([zone, box]) => area(zone, box)) : null}
        {onPick ? Object.entries(PAIRED_AREAS).flatMap(([zone, box]) => [area(`${zone}-${near}`, box), area(`${zone}-${far}`, box, true)]) : null}
        {Object.entries(MIDDLE).map(([zone, d]) => part(zone, d))}
        {Object.entries(PAIRED).flatMap(([zone, d]) => [part(`${zone}-${near}`, d), part(`${zone}-${far}`, d, true)])}
        {/* The customer's own left and right. */}
        <text x="36" y="48" textAnchor="middle" className="pointer-events-none fill-muted-foreground text-[20px] font-bold">{near}</text>
        <text x="164" y="48" textAnchor="middle" className="pointer-events-none fill-muted-foreground text-[20px] font-bold">{far}</text>
      </svg>
      <figcaption className="text-xs font-semibold text-muted-foreground">{side === "back" ? "Back" : "Front"}</figcaption>
    </figure>
  );
}
