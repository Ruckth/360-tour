import { useState, type KeyboardEvent, type MouseEvent } from "react";
import { Button } from "@/components/ui/button";
import { tiltWords, type Line, type Spot } from "../compare-rules";

/**
 * Lines staff place on a photo at the shoulders and hips. They are kept only while Compare is open, and say
 * how far from level the line is in the picture, nothing about the body.
 */

export const PARTS = [{ id: "shoulders", label: "Shoulders", line: "shoulder line", y: 0.28 }, { id: "hips", label: "Hips", line: "hip line", y: 0.56 }] as const;
export type Part = (typeof PARTS)[number]["id"];
export type Lines = Partial<Record<Part, Line>>;

const clamp = (value: number) => Math.min(1, Math.max(0, Math.round(value * 1000) / 1000));

/** A dark line on a light one, so it shows on any photo. */
function Stroke({ d }: { d: string }) {
  return (
    <>
      <path d={d} fill="none" stroke="#fff" strokeWidth="5" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
      <path d={d} fill="none" stroke="#111" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
    </>
  );
}

/** Over one photo: two taps make the line of the chosen part; the ends move with the arrow keys. */
export function MeasureLayer({ label, ratio, part, lines, onChange }: { label: string; ratio: number; part: Part; lines: Lines; onChange: (lines: Lines) => void }) {
  const [first, setFirst] = useState<{ part: Part; spot: Spot } | null>(null);
  const width = 100 * ratio;
  const at = (spot: Spot) => `${spot.x * width} ${spot.y * 100}`;
  function tap(event: MouseEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const spot = { x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) };
    if (first?.part !== part) return setFirst({ part, spot });
    setFirst(null);
    onChange({ ...lines, [part]: [first.spot, spot] });
  }
  function move(id: Part, end: 0 | 1, event: KeyboardEvent) {
    const step = event.shiftKey ? 0.02 : 0.005;
    const by = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    if (!by) return;
    event.preventDefault();
    const line = [...lines[id]!] as [Spot, Spot];
    line[end] = { x: clamp(line[end].x + by[0]), y: clamp(line[end].y + by[1]) };
    onChange({ ...lines, [id]: line });
  }
  return (
    <div className="absolute inset-0 cursor-crosshair" data-testid="measure-layer" onClick={tap}>
      <svg viewBox={`0 0 ${width} 100`} preserveAspectRatio="none" aria-hidden className="absolute inset-0 size-full">
        {PARTS.map(({ id }) => lines[id] ? <Stroke key={id} d={`M${at(lines[id]![0])}L${at(lines[id]![1])}`} /> : null)}
        {first?.part === part ? <Stroke d={`M${at(first.spot)}h0.01`} /> : null}
      </svg>
      {PARTS.map(({ id, line }) => lines[id]?.map((spot, end) => (
        <button key={`${id}${end}`} type="button" aria-label={`Move the ${end ? "second" : "first"} end of the ${line}, ${label}`}
          onClick={(event) => event.stopPropagation()} onKeyDown={(event) => move(id, end as 0 | 1, event)}
          className="absolute grid size-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          style={{ left: `${spot.x * 100}%`, top: `${spot.y * 100}%` }}>
          <span aria-hidden className="size-3 rounded-full border-2 border-white bg-black" />
        </button>
      )))}
    </div>
  );
}

/** What one photo's lines measure, and the keyboard's way to add one. */
export function MeasureWords({ label, ratio, part, lines, onChange }: { label: string; ratio: number; part: Part; lines: Lines; onChange: (lines: Lines) => void }) {
  const chosen = PARTS.find((item) => item.id === part)!;
  return (
    <div className="grid justify-items-center gap-1 text-center text-sm">
      <div aria-live="polite">
        {PARTS.map(({ id, label: name }) => lines[id] ? <p key={id}>{name}: {tiltWords(lines[id]!, ratio)}</p> : null)}
      </div>
      <div className="flex flex-wrap justify-center gap-1">
        {lines[part] ? (
          <Button type="button" variant="ghost" size="sm" aria-label={`Remove the ${chosen.line}, ${label}`} onClick={() => onChange({ ...lines, [part]: undefined })}>Remove {chosen.line}</Button>
        ) : (
          <Button type="button" variant="outline" size="sm" aria-label={`Add a ${chosen.line}, ${label}`} onClick={() => onChange({ ...lines, [part]: [{ x: 0.3, y: chosen.y }, { x: 0.7, y: chosen.y }] })}>Add {chosen.line}</Button>
        )}
      </div>
    </div>
  );
}
