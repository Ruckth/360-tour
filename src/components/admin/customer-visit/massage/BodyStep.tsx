import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "convex/_generated/api";
import type { BodySpot } from "convex/shared/bodyMap";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { formatDate } from "@/shared/format/dates";
import StepActions from "../steps/StepActions";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import useStart from "../steps/use-start";
import type { StepBodyProps } from "../types";
import BodyMap from "./pieces/BodyMap";
import MapWords from "./pieces/MapWords";
import PressureScent, { shownChoices, type Pressure } from "./pieces/PressureScent";
import RuleLine from "./pieces/RuleLine";
import { useAskedChoices } from "./pieces/use-asked";
import { lastOf, useEarlier } from "./pieces/use-last";
import { useVisitWrite } from "./pieces/use-visit-write";

/** The body map step: last time's map is filled in, one tap adds a spot, one confirms. */
function Step(props: StepBodyProps) {
  const { visit, customerId, permissions, onDone } = props;
  const current = useQuery(api.visits.care.current, { visit: visit.key });
  const earlier = useEarlier(visit, customerId, permissions);
  const save = useMutation(api.visits.care.saveMap);
  const { write, busy, error } = useVisitWrite(visit, customerId);
  /** `from`: the saved map the marks were made on. A map saved elsewhere since then is shown instead. */
  const [draft, setDraft] = useState<{ from: string; spots: BodySpot[] } | null>(null);
  /** What was tapped here, on the saved choices it was tapped over: a newer choice saved elsewhere wins. */
  const [picked, setPicked] = useState<{ from: string; tapped: { pressure?: Pressure | null; scent?: string | null } } | null>(null);
  const map = current?.map;
  const phone = useIsMobile();
  const [open, setOpen] = useState(false);
  // Marks and choices not saved yet: closing the panel or leaving asks first.
  useUnsavedGuard(!!map && (draft?.from === JSON.stringify(map.mapped ? map.spots : null) || picked?.from === JSON.stringify([map.pressure, map.scent])));
  /** The treatment that can start as soon as this map is confirmed, with nothing but the step's own questions in the way. */
  const at = visit.steps.findIndex((item) => item.kind === "body");
  const following = visit.steps.slice(at + 1).find((item) => item.state === "open");
  const run = visit.currentStepId === visit.steps[at]?.id && following?.kind === "run" && following.mine
    && !visit.held && !visit.unlinked && visit.missingCount === (visit.ask ? 1 : 0) ? following : null;

  const chosenFrom = JSON.stringify([map?.pressure, map?.scent]);
  const tapped = picked?.from === chosenFrom ? picked.tapped : {};
  const choices = map && { ...map, ...tapped };
  const shown = choices && earlier ? shownChoices(choices, earlier.visits) : null;
  const starting = useStart(props, run?.label ?? "", run ? shown : null);
  const asked = useAskedChoices(visit, !!run);

  if (!customerId) return <p className="text-sm text-muted-foreground">Link a customer to this visit first.</p>;
  if (!current || !earlier) return <SkeletonRows label="Loading body map" rows={4} />;
  const saved = current.map;
  if (!saved || !choices || !shown) return <p className="text-sm text-muted-foreground">You can’t see this.</p>;

  const last = lastOf(earlier.visits);
  const from = JSON.stringify(saved.mapped ? saved.spots : null);
  const base = saved.mapped ? saved.spots : last.map?.map?.spots ?? [];
  const spots = draft?.from === from ? draft.spots : base;
  const change = (next: BodySpot[]) => setDraft({ from, spots: next });
  const avoided = base.filter((spot) => spot.mark === "avoid");

  /** Saves the map; answers the visit's new revision, or null when it wasn't saved. */
  const saveChoices = async (from: number) => {
    // A finished visit records what was done: nothing filled in is written over it.
    // Nothing chosen here is left out, so it doesn't wipe what the answers just before it chose.
    const sent = visit.status === "completed" ? tapped : { ...(shown.pressure ? { pressure: shown.pressure } : {}), ...(shown.scent ? { scent: shown.scent } : {}) };
    const chosen = { spots, ...Object.fromEntries(Object.entries(sent).filter(([key]) => !asked.has(key))) };
    let revision: number | null = null;
    await write(chosen, async (head) => {
      const result = await save({ ...head, seen: { ...head.seen, revision: from }, ...chosen });
      revision = result.revision;
      return result;
    });
    if (revision !== null) { setDraft(null); setPicked(null); }
    return revision;
  };
  /** The tap: the map, and with the treatment next also the answers before it and the start after it. */
  async function confirm({ anyway = false, saveOnly = false } = {}) {
    let mapped = false;
    const between = async (from: number) => {
      const revision = await saveChoices(from);
      mapped = revision !== null;
      return revision;
    };
    // The answers go first: a refusal there leaves everything on screen and nothing half saved.
    if (run) await starting.go({ anyway, saveOnly, between });
    else await between(visit.revision);
    if (mapped) onDone();
  }
  const working = busy || starting.busy;
  const askBlocks = visit.missing.some((form) => form.key === visit.ask && form.mustAnswer);

  const unsaved = draft?.from === from;
  // On a phone, a map that is already there is read in a line; marking it is one tap away.
  const folded = phone && !open && !unsaved && spots.length > 0;
  const filled = !saved.mapped && last.map ? last.map : null;
  const note = last.note?.note;

  return (
    <div className="@container grid min-w-0 gap-3">
      <RuleLine customerId={customerId} permissions={permissions} />
      <div className='grid min-w-0 content-start gap-4 [grid-template-areas:"map"_"key"_"ask"] @xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] @xl:grid-rows-[auto_1fr] @xl:[grid-template-areas:"map_ask"_"key_ask"] @[52rem]:grid-cols-[15rem_minmax(0,1fr)_minmax(0,1.3fr)] @[52rem]:grid-rows-[auto] @[52rem]:[grid-template-areas:"map_key_ask"]'>
        {folded ? (
          <div className="relative flex min-w-0 items-center gap-3 rounded-lg border border-border p-3 [grid-area:map]">
            <div className="grid min-w-0 flex-1 gap-1">
              <MapWords spots={spots} />
              {filled ? <p className="text-xs text-muted-foreground">From {formatDate(filled.date)}</p> : null}
            </div>
            <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <button type="button" aria-label="Open the body map" aria-expanded={false} onClick={() => setOpen(true)} className="absolute inset-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
          </div>
        ) : (
          <BodyMap split spots={spots} onChange={change}>
            {filled ? (
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
                <span>Filled in from {formatDate(filled.date)}{filled.withName ? `, ${filled.withName}` : ""}.</span>
                {unsaved
                  ? <Button type="button" size="sm" variant="ghost" className="min-h-11" onClick={() => setDraft(null)}>Use last time again</Button>
                  : <Button type="button" size="sm" variant="ghost" className="min-h-11" onClick={() => change(avoided)}>{avoided.length ? "Clear focus" : "Clear"}</Button>}
              </div>
            ) : null}
            {note ? (
              <div className="grid min-w-0 gap-0.5 border-t border-border pt-3 text-sm">
                <p className="text-xs font-semibold text-muted-foreground">Last time, {formatDate(last.note!.date)}</p>
                {note.quick.length ? <p>{note.quick.join(", ")}</p> : null}
                {note.text ? <p className="whitespace-pre-wrap break-words">{note.text}</p> : null}
              </div>
            ) : null}
          </BodyMap>
        )}
        <div className="grid min-w-0 content-start gap-4 [grid-area:ask] @xl:border-l @xl:border-border @xl:pl-4">
          {run ? <div className="peer grid min-w-0 gap-4 empty:hidden">{starting.questions}</div> : null}
          <div className="min-w-0 peer-[:not(:empty)]:border-t peer-[:not(:empty)]:border-border peer-[:not(:empty)]:pt-4">
            <PressureScent choices={choices} earlier={earlier.visits} busy={working} hide={asked} onPick={(_, next) => setPicked({ from: chosenFrom, tapped: { ...tapped, ...next } })} />
          </div>
        </div>
      </div>
      <StepActions error={error || (run ? starting.error : "")} secondary={run ? (
        <Button type="button" variant="ghost" disabled={working} onClick={() => void confirm({ saveOnly: true })}>Save map only</Button>
      ) : null}>
        {run && starting.short && !askBlocks && !starting.reading ? (
          <Button type="button" variant="outline" disabled={working || starting.unanswered > 0} onClick={() => void confirm({ anyway: true })}>Start anyway</Button>
        ) : null}
        <Button type="button" disabled={working || !!run && starting.unanswered > 0} onClick={() => void (run && visit.ask && !starting.check() ? undefined : confirm())}>
          {working ? "Saving…" : run ? starting.reading ? "Start with this warning" : run.button : visit.steps[at]?.button ?? "Save map"}
        </Button>
      </StepActions>
    </div>
  );
}

export default function BodyStep(props: StepBodyProps) {
  // Marks made for one person are never carried to another.
  return <Step key={`${props.visit.key}:${props.customerId ?? ""}`} {...props} />;
}
