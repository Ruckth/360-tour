import { X } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { BODY_ZONES, sortSpots, zoneName, type BodyMark, type BodySide, type BodySpot } from "convex/shared/bodyMap";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import BodyFigure from "./BodyFigure";
import { MarkSign, MARKS } from "./MapWords";
import { PICK } from "../../look";

/**
 * The body map being marked. One tap on the picture marks a part with the chosen mark; the same tap
 * again takes it off. Everything also works from the list of body parts.
 */
export default function BodyMap({ spots, onChange, split = false, children }: {
  spots: readonly BodySpot[]; onChange: (spots: BodySpot[]) => void;
  /** The figures and what belongs beside them as two blocks, for a grid with areas `map` and `key`. */
  split?: boolean;
  /** Under the marked parts. */
  children?: ReactNode;
}) {
  const [tool, setTool] = useState<BodyMark>("focus");
  const [listed, setListed] = useState(false);
  const listId = useId();
  /** An avoided part that was tapped with Focus: a safety mark is never turned around by one tap. */
  const [kept, setKept] = useState<{ side: BodySide; zone: string } | null>(null);
  const markOf = (side: BodySide, zone: string) => spots.find((spot) => spot.side === side && spot.zone === zone)?.mark;
  const without = (side: BodySide, zone: string) => spots.filter((spot) => spot.side !== side || spot.zone !== zone);
  const pick = (side: BodySide, zone: string) => {
    const mark = markOf(side, zone);
    const blocked = tool === "focus" && mark === "avoid";
    setKept(blocked ? { side, zone } : null);
    if (!blocked) onChange(mark === tool ? without(side, zone) : sortSpots([...without(side, zone), { side, zone, mark: tool }]));
  };
  const tools = (
    <>
      <ToggleGroup variant="segmented" aria-label="Mark as" value={tool} onValueChange={setTool} className="w-full max-w-sm">
        {MARKS.map(([mark, label]) => <ToggleGroupItem key={mark} value={mark} className="min-h-11 gap-2"><MarkSign mark={mark} />{label}</ToggleGroupItem>)}
      </ToggleGroup>
      {kept && markOf(kept.side, kept.zone) === "avoid" ? (
        <div role="alert" className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium">
          <span>{zoneName(kept.side, kept.zone)} is marked Avoid. Remove it first.</span>
          <Button type="button" size="sm" variant="ghost" className="min-h-11" onClick={() => { onChange(without(kept.side, kept.zone)); setKept(null); }}>Remove</Button>
        </div>
      ) : null}
    </>
  );
  const figures = (
    <div className={cn("grid grid-cols-[repeat(2,minmax(0,1fr))] justify-items-center gap-2", !split && "max-w-md")}>
      <BodyFigure side="back" spots={spots} onPick={pick} className={split ? "h-72 w-auto max-w-full" : undefined} />
      <BodyFigure side="front" spots={spots} onPick={pick} className={split ? "h-72 w-auto max-w-full" : undefined} />
    </div>
  );
  const marked = (
    <>
      <div aria-live="polite" className="grid min-w-0 gap-2">
        {MARKS.map(([mark, label]) => {
          const marked = spots.filter((spot) => spot.mark === mark);
          return marked.length ? (
            <div key={mark} role="group" aria-label={label} className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="flex items-center gap-1.5 text-sm font-semibold"><MarkSign mark={mark} />{label}</span>
              {marked.map(({ side, zone }) => (
                <Button key={`${side}:${zone}`} type="button" size="sm" variant="secondary" className="h-auto min-h-11 whitespace-normal"
                  aria-label={`Remove ${zoneName(side, zone).toLowerCase()} from ${label.toLowerCase()}`} onClick={() => onChange(without(side, zone))}>
                  {zoneName(side, zone)}<X aria-hidden="true" />
                </Button>
              ))}
            </div>
          ) : null;
        })}
        {spots.length ? null : <p className="text-sm text-muted-foreground">Nothing marked</p>}
      </div>
      <Button type="button" variant="ghost" size="sm" className="-ml-3 min-h-11 justify-self-start" aria-expanded={listed} aria-controls={listId} onClick={() => setListed(!listed)}>
        {listed ? "Hide the list" : "Choose from a list"}
      </Button>
      <div id={listId} hidden={!listed} className="grid min-w-0 gap-3">
        {listed ? (["back", "front"] as const).map((side) => (
          <fieldset key={side} className="grid min-w-0 gap-2">
            <legend className="mb-2 text-sm font-semibold">{side === "back" ? "Back" : "Front"}</legend>
            <div className="flex min-w-0 flex-wrap gap-2">
              {BODY_ZONES[side].map(({ zone, name }) => {
                const mark = markOf(side, zone);
                return (
                  <Button key={zone} type="button" size="sm" variant="ghost" className={cn(PICK, "h-auto min-h-11 whitespace-normal")}
                    aria-pressed={mark === tool} aria-label={mark ? `${name}, marked ${mark}` : name} onClick={() => pick(side, zone)}>
                    {mark ? <MarkSign mark={mark} /> : null}{name}
                  </Button>
                );
              })}
            </div>
          </fieldset>
        )) : null}
      </div>
      {children}
    </>
  );
  if (split) return (
    <>
      <div className="min-w-0 [grid-area:map]">{figures}</div>
      <div className="grid min-w-0 content-start gap-3 [grid-area:key]">{tools}{marked}</div>
    </>
  );
  return <div className="grid min-w-0 gap-3">{tools}{figures}{marked}</div>;
}
