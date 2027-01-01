import { SelectField } from "@/components/ui/select-field";
import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc } from "convex/_generated/dataModel";
import { Plus, Trash2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HOTSPOT_RADIUS, SPHERE_RADIUS } from "@/lib/tour-geometry";
import { mergeHotspots, sameHotspots } from "convex/shared/hotspots";
import { ConflictNotice } from "./ConflictNotice";
import { SaveBar, useSaver } from "./property-form";

type Room = Doc<"tourScenes">;
type Draft = { id?: string; label: string; targetRoomSlug: string; position: [string, string, string] };

const AXES = ["x", "y", "z"] as const;

const toDrafts = (hotspots: Room["hotspots"]): Draft[] =>
  hotspots.map(({ id, label, targetRoomSlug, position }) => ({
    id,
    label,
    targetRoomSlug,
    position: [0, 1, 2].map((axis) => String(position[axis] ?? 0)) as Draft["position"],
  }));
const toArrows = (drafts: Draft[]) =>
  drafts.map(({ id, label, targetRoomSlug, position }) => ({ id: id!, label, targetRoomSlug, position: position.map(Number) }));

/** Hotspots as an editable list with exact positions; the visual editor is `HotspotEditorDialog`. */
export function RoomHotspotList({ room, rooms, onTyped }: { room: Room; rooms: Room[]; /** Arrows typed and not saved. */ onTyped?: (typed: boolean) => void }) {
  const setHotspots = useMutation(api.catalog.adminProperties.setHotspots);
  const save = useSaver();
  const targets = rooms.filter((other) => other._id !== room._id);
  // `base` is what these drafts were started from. Once somebody types, the list is theirs until it is saved or reloaded.
  const [{ base, drafts, touched, adopt }, setState] = useState(() => ({ base: room.hotspots, drafts: toDrafts(room.hotspots), touched: false, adopt: false }));
  const setDrafts = (next: (current: Draft[]) => Draft[]) => setState((current) => ({ ...current, drafts: next(current.drafts), touched: true }));
  const moved = !sameHotspots(base, room.hotspots);
  useEffect(() => onTyped?.(touched), [touched, onTyped]);
  // Adjusted while rendering: untouched drafts show the colleague's arrows at once.
  if (moved && !touched) setState({ base: room.hotspots, drafts: toDrafts(room.hotspots), touched: false, adopt: false });
  // Typed during a save: what was just stored is what these drafts now start from.
  else if (adopt) setState((current) => ({ ...current, base: room.hotspots, adopt: false }));

  const change = (index: number, patch: Partial<Draft>) =>
    setDrafts((current) => current.map((draft, i) => (i === index ? { ...draft, ...patch } : draft)));

  function reload() {
    const merged = mergeHotspots(base, toArrows(drafts), room.hotspots);
    setState({ base: room.hotspots, drafts: toDrafts(merged), touched: !sameHotspots(merged, room.hotspots), adopt: false });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void save.run(async () => {
      await setHotspots({ roomId: room._id, hotspots: toArrows(drafts).map((arrow) => ({ ...arrow, id: arrow.id || undefined })), expected: base });
      setState((current) => ({ ...current, touched: current.drafts !== drafts, adopt: current.drafts !== drafts }));
    });
  }

  if (!targets.length) {
    return <p className="text-sm text-muted-foreground">Add another room first; hotspots move guests between rooms.</p>;
  }

  return (
    <form onSubmit={submit} className="grid gap-3 border-t border-border pt-3">
      <p className="text-xs text-muted-foreground">
        Position is x, y, z from the viewer: y points up, and in the first view x grows to the left. Hotspots placed
        visually sit {HOTSPOT_RADIUS} away, inside the panorama sphere (radius {SPHERE_RADIUS}).
      </p>
      {moved && touched && !save.saving ? <ConflictNotice onReload={reload}>Someone else changed these arrows.</ConflictNotice> : null}
      {drafts.map((draft, index) => (
        <div key={index} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_repeat(3,5rem)_auto] sm:items-center">
          <Input aria-label="Hotspot label" placeholder="Label, e.g. Pool" value={draft.label} onChange={(event) => change(index, { label: event.target.value })} required />
          <SelectField
            aria-label="Target room"
            value={draft.targetRoomSlug}
            onValueChange={chosen => change(index, { targetRoomSlug: chosen })}
            required
            options={[{ value: "", label: "Goes to…", disabled: true }, ...targets.map(room => ({ value: room.slug, label: room.name }))]}
          />
          {AXES.map((axis, axisIndex) => (
            <Input
              key={axis}
              aria-label={`Position ${axis}`}
              placeholder={axis}
              type="number"
              step="any"
              min={-1000}
              max={1000}
              value={draft.position[axisIndex]}
              onChange={(event) => {
                const position = [...draft.position] as Draft["position"];
                position[axisIndex] = event.target.value;
                change(index, { position });
              }}
              required
            />
          ))}
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-9"
            onClick={() => setDrafts((current) => current.filter((_, i) => i !== index))}
            aria-label={`Remove hotspot ${draft.label}`}
          >
            <Trash2 aria-hidden className="size-4" />
          </Button>
        </div>
      ))}
      <SaveBar save={save} compact label="Save hotspots">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="mr-auto min-h-11 sm:min-h-10"
          onClick={() => setDrafts((current) => [...current, { label: "", targetRoomSlug: "", position: ["0", "0", String(-HOTSPOT_RADIUS)] }])}
        >
          <Plus aria-hidden className="size-4" />
          Add hotspot
        </Button>
      </SaveBar>
    </form>
  );
}
