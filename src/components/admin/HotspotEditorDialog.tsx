import { SelectField } from "@/components/ui/select-field";
import { Html } from "@react-three/drei";
import { Canvas, useThree, type ThreeEvent } from "@react-three/fiber";
import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc } from "convex/_generated/dataModel";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Crosshair, Eye, Plus, RotateCw, Trash2, Undo2 } from "lucide-react";
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { Raycaster, SRGBColorSpace, TextureLoader, Vector2, type Mesh, type Texture } from "three";
import { Hotspot } from "@/components/tour/Hotspot";
import { RoomSphere } from "@/components/tour/RoomSphere";
import { TourCamera } from "@/components/tour/TourCanvas";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useIsMobile } from "@/hooks/use-mobile";
import {
  anglesToHotspotPosition,
  arrowInScene,
  HOTSPOT_RADIUS,
  hotspotPositionToAngles,
  nudgeHotspotPosition,
  toHotspotPosition,
  type HotspotPosition,
} from "@/lib/tour-geometry";
import { mergeHotspots, sameHotspots } from "convex/shared/hotspots";
import { useConfirm } from "./ConfirmDialog";
import { ConflictNotice } from "./ConflictNotice";
import { SaveStatus, useSaver } from "./property-form";

type Room = Doc<"tourScenes">;
type Draft = { key: number; id?: string; label: string; targetRoomSlug: string; position: HotspotPosition };
type Marker = { key: number; label: string; targetRoomSlug: string; position: HotspotPosition };
type PanoramaLoadState = "loading" | "ready" | "error";
type EditingMode = "Look" | "Add" | "Move";

/** Pointer travel (px) below which a press counts as a click, not a drag. */
const CLICK_SLOP = 4;
/** Keyboard nudge increment in degrees. */
const NUDGE_STEP_DEG = 5;
/** drei Html stacks by distance within [16777271, 0] by default; the hotspot form goes above every marker. */
const ABOVE_MARKERS: [number, number] = [16777272, 16777272];

const asPosition = (position: number[]): HotspotPosition => [position[0] ?? 0, position[1] ?? 0, position[2] ?? 0];
const isEmpty = (draft: Draft) => !draft.id && !draft.label.trim() && !draft.targetRoomSlug;

/**
 * Visual hotspot editor: the room's panorama as guests see it. Click to add a hotspot,
 * drag one to move it, click it to edit or delete, or use the keyboard-accessible hotspot
 * list and heading/elevation controls; Preview walks between rooms like the tour.
 * Mount it only while open so each opening starts from the saved hotspots.
 */
export function HotspotEditorDialog({
  room,
  rooms,
  onClose,
  onCloseAutoFocus,
}: {
  room: Room;
  rooms: Room[];
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const setHotspots = useMutation(api.catalog.adminProperties.setHotspots);
  const confirm = useConfirm();
  const save = useSaver();
  const targets = rooms.filter((other) => other._id !== room._id);
  const toDrafts = (hotspots: Room["hotspots"]) =>
    hotspots.map(({ id, label, targetRoomSlug, position }, key): Draft => ({ key, id, label, targetRoomSlug, position: asPosition(position) }));
  // The arrows this editor started from; a save is refused if someone else has changed them since.
  const [{ base, initial }, setOpened] = useState(() => ({ base: room.hotspots, initial: toDrafts(room.hotspots) }));
  const [drafts, setDrafts] = useState(initial);
  const [previousDrafts, setPreviousDrafts] = useState<Draft[] | null>(null);
  const [mode, setMode] = useState<EditingMode>("Look");
  const [nextKey, setNextKey] = useState(initial.length);
  const [selectedKey, setSelectedKey] = useState<number | null>(null);
  const [preview, setPreview] = useState(false);
  const [viewSlug, setViewSlug] = useState(room.slug);
  const [retryNonce, setRetryNonce] = useState(0);
  const [error, setError] = useState("");
  const listButtonRefs = useRef<Map<number, HTMLButtonElement | null>>(new Map());
  const returnFocusKeyRef = useRef<number | null>(null);
  const panoramaSurfaceRef = useRef<HTMLDivElement>(null);
  const centerPositionRef = useRef<(() => HotspotPosition | undefined) | null>(null);
  const positionPanel = useRef<HTMLDivElement>(null);
  const phone = useIsMobile(640);
  useEffect(() => {
    if (phone && selectedKey !== null) positionPanel.current?.scrollIntoView?.({ block: "nearest" });
  }, [phone, selectedKey]);

  const dirty = JSON.stringify(drafts) !== JSON.stringify(initial);
  const selected = drafts.find((draft) => draft.key === selectedKey);
  const viewRoom = (preview && rooms.find((other) => other.slug === viewSlug)) || room;
  const activeRequestKey = `${viewRoom._id}:${viewRoom.imagePath}:${retryNonce}`;
  const [textureStatus, setTextureStatus] = useState<{ requestKey: string; state: PanoramaLoadState }>({
    requestKey: activeRequestKey,
    state: "loading",
  });
  const panoramaState: PanoramaLoadState =
    textureStatus.requestKey === activeRequestKey ? textureStatus.state : "loading";

  const handleTextureStatus = useCallback((requestKey: string, state: PanoramaLoadState) => {
    setTextureStatus((current) =>
      current.requestKey === requestKey && current.state === state ? current : { requestKey, state },
    );
  }, []);

  function change(key: number, patch: Partial<Draft>, remember = true) {
    if (remember) setPreviousDrafts(drafts);
    setDrafts((current) => current.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft)));
  }

  /** Selects a hotspot (or none), dropping a just-added one that was left blank. */
  function select(key: number | null, options?: { restoreListFocus?: boolean }) {
    const previousKey = selectedKey;
    setDrafts((current) => current.filter((draft) => draft.key === key || !isEmpty(draft)));
    setSelectedKey(key);
    if (key !== null) {
      returnFocusKeyRef.current = key;
    } else if (options?.restoreListFocus && (returnFocusKeyRef.current !== null || previousKey !== null)) {
      const targetKey = returnFocusKeyRef.current ?? previousKey;
      returnFocusKeyRef.current = null;
      if (targetKey !== null) {
        queueMicrotask(() => listButtonRefs.current.get(targetKey)?.focus());
      }
    }
  }

  function add(position: HotspotPosition) {
    setPreviousDrafts(drafts);
    const targetRoomSlug = targets.length === 1 ? targets[0].slug : "";
    const label = targets.length === 1 ? targets[0].name : "";
    setDrafts((current) => [...current.filter((draft) => !isEmpty(draft)), { key: nextKey, label, targetRoomSlug, position }]);
    setSelectedKey(nextKey);
    returnFocusKeyRef.current = nextKey;
    setNextKey(nextKey + 1);
  }

  function remove(key: number) {
    setPreviousDrafts(drafts);
    setDrafts((current) => current.filter((draft) => draft.key !== key));
    setSelectedKey(null);
    returnFocusKeyRef.current = null;
  }

  function undo() {
    if (!previousDrafts) return;
    setDrafts(previousDrafts);
    setPreviousDrafts(null);
    if (!previousDrafts.some((draft) => draft.key === selectedKey)) setSelectedKey(null);
  }

  function togglePreview() {
    select(null);
    setViewSlug(room.slug);
    setPreview(!preview);
  }

  function retryPanorama() {
    panoramaSurfaceRef.current?.focus();
    setRetryNonce((value) => value + 1);
  }

  async function requestClose() {
    if (save.saving) return;
    if (dirty) {
      const discard = await confirm({
        title: "Discard hotspot changes?",
        description: "Your changes to this room's hotspots haven't been saved.",
        confirmLabel: "Discard",
        destructive: true,
      });
      if (!discard) return;
    }
    onClose();
  }

  /** Their saved arrows with my unsaved ones on top. */
  function reload() {
    const mine = drafts.map((draft) => ({ ...draft, id: draft.id ?? "" }));
    const merged = mergeHotspots(base, mine, room.hotspots).map((arrow, key): Draft => ({
      key, id: arrow.id || undefined, label: arrow.label, targetRoomSlug: arrow.targetRoomSlug, position: asPosition([...arrow.position]),
    }));
    setOpened({ base: room.hotspots, initial: toDrafts(room.hotspots) });
    setDrafts(merged);
    setNextKey(merged.length);
    setSelectedKey(null);
    setPreviousDrafts(null);
  }

  async function submit() {
    const invalid = drafts.find((draft) => !draft.label.trim() || !draft.targetRoomSlug);
    if (invalid) {
      setPreview(false);
      setSelectedKey(invalid.key);
      setError("Every hotspot needs a label and a room it leads to.");
      return;
    }
    setError("");
    const saved = await save.run(() =>
      setHotspots({
        roomId: room._id,
        hotspots: drafts.map(({ id, label, targetRoomSlug, position }) => ({ id, label, targetRoomSlug, position })),
        expected: base,
      }),
    );
    if (saved) onClose();
  }

  // In preview, other rooms show their saved hotspots; this room shows the unsaved drafts.
  const markers: Marker[] = viewRoom._id === room._id ? drafts : viewRoom.hotspots.map((hotspot, key) => ({ ...hotspot, key, position: asPosition(hotspot.position) }));
  const hint =
    panoramaState === "loading"
      ? `Loading ${viewRoom.name} panorama…`
      : panoramaState === "error"
        ? `Could not load ${viewRoom.name} panorama. Your hotspot drafts are preserved.`
        : preview
          ? `Preview${viewRoom._id === room._id ? "" : ` · ${viewRoom.name}`}: click a hotspot to walk to its room, like guests do.`
          : phone
            ? mode === "Add" ? "Aim the crosshair, then tap Add here." : mode === "Move" ? "Drag a hotspot to move it, or edit its position below." : "Drag to look around. Choose Add or Move to change a hotspot."
            : "Drag to look around. Click the panorama to add a hotspot, drag or nudge it to move, or choose one from the hotspot list.";
  const selectedAngles = selected ? hotspotPositionToAngles(selected.position) : null;
  const targetNameFor = (slug: string) => targets.find((target) => target.slug === slug)?.name ?? "";

  return (
    <Dialog open onOpenChange={(open) => !open && void requestClose()}>
      <DialogContent
        className="flex h-[90dvh] max-w-6xl flex-col gap-0 overflow-hidden p-0 max-sm:pt-(--strip) max-sm:h-dvh max-sm:max-h-dvh max-sm:rounded-none max-sm:[&>[data-slot=dialog-close]]:hidden"
        onCloseAutoFocus={onCloseAutoFocus}
        onEscapeKeyDown={(event) => {
          if (selectedKey === null) return;
          event.preventDefault(); // Escape closes the hotspot form first
          select(null, { restoreListFocus: true });
        }}
      >
        <div className="flex flex-wrap items-center gap-3 border-b border-border py-3 pl-4 pr-12 max-sm:px-3 max-sm:pt-[max(0.75rem,env(safe-area-inset-top))]">
          <div className="min-w-0 flex-1">
            <DialogTitle className="text-base">Hotspots · {room.name}</DialogTitle>
            <DialogDescription className="text-xs">{hint}</DialogDescription>
          </div>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : <SaveStatus save={save} />}
          <Button size="sm" variant={preview ? "secondary" : "outline"} onClick={togglePreview} aria-pressed={preview}>
            <Eye aria-hidden className="size-4" />
            Preview
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void requestClose()} disabled={save.saving}>
            Cancel
          </Button>
          <Button size="sm" onClick={() => void submit()} disabled={save.saving || !dirty}>
            {save.saving ? <Spinner className="text-current" /> : null}
            Save hotspots
          </Button>
        </div>
        {!save.saving && !sameHotspots(base, room.hotspots) ? <ConflictNotice onReload={reload}>Someone else changed these arrows.</ConflictNotice> : null}
        {phone && !preview ? (
          <div className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-1.5" role="group" aria-label="Hotspot editing mode">
            {(["Look", "Add", "Move"] as const).map((next) => (
            <Button key={next} size="sm" type="button" className="min-h-11" variant={mode === next ? "secondary" : "ghost"} aria-pressed={mode === next} onClick={() => setMode(next)}>
                {next}
              </Button>
            ))}
            <Button type="button" size="sm" variant="ghost" className="ms-auto min-h-11" onClick={undo} disabled={!previousDrafts || save.saving}>
              <Undo2 aria-hidden className="size-4" />
              Undo
            </Button>
          </div>
        ) : null}
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <div ref={panoramaSurfaceRef} tabIndex={-1} aria-label="Panorama preview" className="relative min-h-32 flex-1 touch-none select-none bg-black sm:min-h-56">
            <Canvas resize={{ offsetSize: true }} dpr={[1, 1.5]} gl={{ antialias: false }} style={{ position: "absolute", inset: 0 }}>
              <TourCamera />
              <PanoramaScene
                key={activeRequestKey}
                requestKey={activeRequestKey}
                imagePath={viewRoom.imagePath}
                markers={preview ? markers.filter((marker) => rooms.some((other) => other.slug === marker.targetRoomSlug)) : markers}
                preview={preview}
                selectedKey={selectedKey}
                centerPositionRef={centerPositionRef}
                allowPointAdd={!phone}
                allowMove={!phone || mode === "Move"}
                onAdd={add}
                onMoveStart={() => setPreviousDrafts(drafts)}
                onMove={(key, position) => change(key, { position }, false)}
                onSelect={(key) => select(key)}
                onNavigate={setViewSlug}
                onStatusChange={handleTextureStatus}
              >
                {selected && !phone && !preview && panoramaState === "ready" ? (
                  <Html position={arrowInScene(selected.position)} zIndexRange={ABOVE_MARKERS}>
                    <HotspotForm
                      draft={selected}
                      targets={targets}
                      onChange={(patch) => change(selected.key, patch)}
                      onDone={() => select(null, { restoreListFocus: true })}
                      onDelete={() => remove(selected.key)}
                    />
                  </Html>
                ) : null}
              </PanoramaScene>
            </Canvas>
            {phone && !preview && mode === "Add" && panoramaState === "ready" ? (
              <div className="pointer-events-none absolute inset-0 z-10">
                <Crosshair aria-hidden className="absolute start-1/2 top-1/2 size-7 -translate-x-1/2 -translate-y-1/2 text-white drop-shadow-[0_1px_3px_black]" />
                <Button
                  type="button"
                  size="sm"
                  className="pointer-events-auto absolute inset-x-3 bottom-3 mx-auto min-h-11 w-fit"
                  onClick={() => {
                    const position = centerPositionRef.current?.();
                    if (position) add(position);
                  }}
                >
                  <Plus aria-hidden className="size-4" />
                  Add here
                </Button>
              </div>
            ) : null}
            {panoramaState === "loading" ? (
              <div
                role="status"
                aria-live="polite"
                className="absolute inset-0 z-10 grid place-items-center bg-black/75 p-4 text-center text-sm text-white"
              >
                <div className="flex items-center gap-2 rounded-lg border border-white/15 bg-black/80 px-4 py-3">
                  <Spinner className="text-white" />
                  <span>Loading {viewRoom.name} panorama…</span>
                </div>
              </div>
            ) : null}
            {panoramaState === "error" ? (
              <div
                role="alert"
                className="absolute inset-0 z-10 grid place-items-center bg-black/85 p-4 text-center text-sm text-white"
              >
                <div className="grid max-w-md justify-items-center gap-3 rounded-lg border border-white/15 bg-card p-5 text-card-foreground shadow-xl">
                  <p className="font-semibold">Could not load {viewRoom.name} panorama</p>
                  <p className="text-xs text-muted-foreground">
                    Your hotspot drafts are still here. Retry loading this panorama or return to review the room photo.
                  </p>
                  <p className="max-w-full break-all font-mono text-xs text-muted-foreground">{viewRoom.imagePath}</p>
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button type="button" size="sm" onClick={retryPanorama}>
                      <RotateCw aria-hidden className="size-4" />
                      Retry panorama
                    </Button>
                    {preview && viewRoom._id !== room._id ? (
                      <Button type="button" size="sm" variant="ghost" className="min-h-11 sm:min-h-9" onClick={() => setViewSlug(room.slug)}>
                        Return to {room.name}
                      </Button>
                    ) : (
                      <Button type="button" size="sm" variant="ghost" className="min-h-11 sm:min-h-9" onClick={() => void requestClose()}>
                        Review room photo
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            ) : null}
          </div>
          {!preview ? (
            <aside
              aria-label="Hotspot list"
              className="flex max-h-[44dvh] shrink-0 flex-col gap-3 overflow-y-auto border-t border-border bg-card p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:max-h-none md:w-72 md:border-l md:border-t-0"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Hotspots ({drafts.length})
                </h3>
                {!phone || panoramaState === "error" ? <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="min-h-11 px-2 text-xs sm:min-h-8"
                  onClick={() => add([0, 0, -HOTSPOT_RADIUS])}
                >
                  <Plus aria-hidden className="size-3.5" />
                  Add hotspot
                </Button> : null}
              </div>
              {drafts.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {phone ? "No hotspots yet. Choose Add to place one." : "No hotspots yet. Click the panorama or use Add hotspot to place one."}
                </p>
              ) : (
                <ul className="divide-y divide-border border-y border-border">
                  {drafts.map((draft) => {
                    const angles = hotspotPositionToAngles(draft.position);
                    const isSelected = draft.key === selectedKey;
                    const displayLabel = draft.label.trim() || "New hotspot";
                    const targetLabel = targetNameFor(draft.targetRoomSlug);
                    return (
                      <li key={draft.key}>
                        <button
                          ref={(node) => {
                            if (node) listButtonRefs.current.set(draft.key, node);
                            else listButtonRefs.current.delete(draft.key);
                          }}
                          type="button"
                          aria-pressed={isSelected}
                          onClick={() => select(isSelected ? null : draft.key)}
                          className={`grid w-full gap-0.5 px-2.5 py-2 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                            isSelected ? "bg-muted text-foreground shadow-[inset_2px_0_0_var(--color-foreground)]" : "hover:bg-muted/60"
                          }`}
                        >
                          <span className="break-words font-medium text-foreground [overflow-wrap:anywhere]">Edit {displayLabel}</span>
                          <span className="break-words text-muted-foreground [overflow-wrap:anywhere]">
                            {targetLabel ? `→ ${targetLabel} · ` : ""}
                            {angles.heading}° · {angles.elevation}°
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {selected && selectedAngles ? (
                <div ref={positionPanel} className="grid gap-2.5 border-t border-border pt-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="min-w-0 break-words text-xs font-semibold text-foreground [overflow-wrap:anywhere]">
                      Position · {selected.label.trim() || "New hotspot"}
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs"
                      onClick={() => select(null, { restoreListFocus: true })}
                    >
                      Close
                    </Button>
                  </div>
                  {phone || panoramaState !== "ready" ? (
                    <HotspotForm
                      draft={selected}
                      targets={targets}
                      onChange={(patch) => change(selected.key, patch)}
                      onDone={() => select(null, { restoreListFocus: true })}
                      onDelete={() => remove(selected.key)}
                      inline
                    />
                  ) : null}
                  <div className="grid grid-cols-2 gap-2">
                    <AngleInput
                      key={`heading-${selected.key}`}
                      label="Heading"
                      value={selectedAngles.heading}
                      onCommit={(value) => change(selected.key, {
                        position: anglesToHotspotPosition(value, selectedAngles.elevation),
                      })}
                    />
                    <AngleInput
                      key={`elevation-${selected.key}`}
                      label="Elevation"
                      value={selectedAngles.elevation}
                      onCommit={(value) => change(selected.key, {
                        position: anglesToHotspotPosition(selectedAngles.heading, value),
                      })}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-1" role="group" aria-label="Nudge hotspot position">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="min-h-11 text-xs sm:min-h-8"
                      onClick={() =>
                        change(selected.key, {
                          position: nudgeHotspotPosition(selected.position, -NUDGE_STEP_DEG, 0),
                        })
                      }
                    >
                      <ArrowLeft aria-hidden className="size-3.5" />
                      Left {NUDGE_STEP_DEG}°
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="min-h-11 text-xs sm:min-h-8"
                      onClick={() =>
                        change(selected.key, {
                          position: nudgeHotspotPosition(selected.position, NUDGE_STEP_DEG, 0),
                        })
                      }
                    >
                      <ArrowRight aria-hidden className="size-3.5" />
                      Right {NUDGE_STEP_DEG}°
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="min-h-11 text-xs sm:min-h-8"
                      onClick={() =>
                        change(selected.key, {
                          position: nudgeHotspotPosition(selected.position, 0, NUDGE_STEP_DEG),
                        })
                      }
                    >
                      <ArrowUp aria-hidden className="size-3.5" />
                      Up {NUDGE_STEP_DEG}°
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="min-h-11 text-xs sm:min-h-8"
                      onClick={() =>
                        change(selected.key, {
                          position: nudgeHotspotPosition(selected.position, 0, -NUDGE_STEP_DEG),
                        })
                      }
                    >
                      <ArrowDown aria-hidden className="size-3.5" />
                      Down {NUDGE_STEP_DEG}°
                    </Button>
                  </div>
                </div>
              ) : null}
            </aside>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Panorama photos are sRGB: each texture is tagged as it loads, before anything draws it. */
class PanoramaTextureLoader extends TextureLoader {
  override load(...[url, onLoad, onProgress, onError]: Parameters<TextureLoader["load"]>) {
    return super.load(url, (texture) => {
      texture.colorSpace = SRGBColorSpace;
      onLoad?.(texture);
    }, onProgress, onError);
  }
}

function PanoramaScene({
  requestKey,
  imagePath,
  markers,
  preview,
  selectedKey,
  centerPositionRef,
  allowPointAdd,
  allowMove,
  onAdd,
  onMoveStart,
  onMove,
  onSelect,
  onNavigate,
  onStatusChange,
  children,
}: {
  requestKey: string;
  imagePath: string;
  markers: Marker[];
  preview: boolean;
  selectedKey: number | null;
  centerPositionRef: RefObject<(() => HotspotPosition | undefined) | null>;
  allowPointAdd: boolean;
  allowMove: boolean;
  onAdd: (position: HotspotPosition) => void;
  onMoveStart: () => void;
  onMove: (key: number, position: HotspotPosition) => void;
  onSelect: (key: number | null) => void;
  onNavigate: (roomSlug: string) => void;
  onStatusChange: (requestKey: string, state: PanoramaLoadState) => void;
  children?: ReactNode;
}) {
  const { camera, gl } = useThree();
  const sphere = useRef<Mesh>(null);
  const raycaster = useMemo(() => new Raycaster(), []);
  const [texture, setTexture] = useState<Texture | null>(null);
  // The marker drag in progress, so unmounting mid-drag removes its window listeners.
  const endDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => endDrag.current?.(), []);
  useImperativeHandle(centerPositionRef, () => () => {
    if (!sphere.current) return undefined;
    raycaster.setFromCamera(new Vector2(0, 0), camera);
    const hit = raycaster.intersectObject(sphere.current)[0];
    return hit ? toHotspotPosition(hit.point.toArray()) : undefined;
  }, [camera, raycaster]);

  useEffect(() => {
    let cancelled = false;
    let loadedTexture: Texture | null = null;
    onStatusChange(requestKey, "loading");
    const loader = new PanoramaTextureLoader();
    loader.load(
      imagePath,
      (nextTexture) => {
        if (cancelled) {
          nextTexture.dispose?.();
          return;
        }
        loadedTexture = nextTexture;
        setTexture(nextTexture);
        onStatusChange(requestKey, "ready");
      },
      undefined,
      () => {
        if (cancelled) return;
        onStatusChange(requestKey, "error");
      },
    );
    return () => {
      cancelled = true;
      loadedTexture?.dispose?.();
    };
  }, [imagePath, onStatusChange, requestKey]);

  // Clicks on hotspots and the form bubble here too; only bare-panorama clicks (not drags) count.
  function clickPanorama(event: ThreeEvent<MouseEvent>) {
    if (preview || !allowPointAdd || event.delta > CLICK_SLOP || event.nativeEvent.target !== gl.domElement) return;
    if (selectedKey !== null) onSelect(null);
    else onAdd(toHotspotPosition(event.point.toArray()));
  }

  /** Press on a hotspot: drag moves it along the sphere, a click selects it. */
  function pressMarker(key: number, event: ReactPointerEvent<HTMLButtonElement>) {
    event.stopPropagation(); // keep the view from turning
    const start = { x: event.clientX, y: event.clientY };
    let dragging = false;
    const move = (moveEvent: PointerEvent) => {
      if (!dragging && Math.hypot(moveEvent.clientX - start.x, moveEvent.clientY - start.y) > CLICK_SLOP) {
        dragging = true;
        if (allowMove) onMoveStart();
      }
      if (!dragging || !allowMove || !sphere.current) return;
      const rect = gl.domElement.getBoundingClientRect();
      const pointer = new Vector2(((moveEvent.clientX - rect.left) / rect.width) * 2 - 1, -((moveEvent.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObject(sphere.current)[0];
      if (hit) onMove(key, toHotspotPosition(hit.point.toArray()));
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", stop);
      endDrag.current = null;
    };
    const up = () => {
      stop();
      if (!dragging) onSelect(key);
    };
    endDrag.current?.();
    endDrag.current = stop;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", stop);
  }

  if (!texture) return null;

  return (
    <>
      <RoomSphere texture={texture} meshRef={sphere} onClick={clickPanorama} />
      {markers.map((marker) => (
        <Hotspot
          key={marker.key}
          position={marker.position}
          label={marker.label || "New hotspot"}
          selected={!preview && marker.key === selectedKey}
          onClick={
            preview
              ? () => onNavigate(marker.targetRoomSlug)
              : (event) => {
                  // Pointer selection is handled by pressMarker; keyboard and
                  // assistive technology activate the button without a pointer click.
                  if (event.detail === 0) onSelect(marker.key);
                }
          }
          onPointerDown={preview ? undefined : (event) => pressMarker(marker.key, event)}
        />
      ))}
      {children}
    </>
  );
}

function AngleInput({
  label,
  value,
  onCommit,
}: {
  label: "Heading" | "Elevation";
  value: number;
  onCommit: (value: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  return (
    <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
      <span>{label} (°)</span>
      <Input
        aria-label={label}
        type="text"
        inputMode="decimal"
        value={text ?? String(value)}
        onChange={(event) => setText(event.target.value)}
        onBlur={() => {
          setText(null);
          if (!text?.trim()) return;
          const number = Number(text);
          if (Number.isFinite(number) && number !== value) onCommit(number);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          event.currentTarget.blur();
        }}
      />
    </label>
  );
}

/** The small form next to the selected hotspot. It lives in its own React root (drei Html), so no context. */
function HotspotForm({
  draft,
  targets,
  onChange,
  onDone,
  onDelete,
  inline = false,
}: {
  draft: Draft;
  targets: Room[];
  onChange: (patch: Partial<Draft>) => void;
  onDone: () => void;
  onDelete: () => void;
  inline?: boolean;
}) {
  function submit(event: FormEvent) {
    event.preventDefault();
    onDone();
  }

  return (
    <form
      onSubmit={submit}
      onPointerDown={(event) => event.stopPropagation()} // don't turn the view
      className={
        inline
          ? "grid gap-2"
          : "mt-6 grid w-64 -translate-x-1/2 gap-2 rounded-lg border border-border bg-card p-3 text-card-foreground shadow-xl"
      }
    >
      <Input
        aria-label="Hotspot label"
        placeholder="Label, e.g. Pool"
        value={draft.label}
        onChange={(event) => onChange({ label: event.target.value })}
        autoFocus={!inline}
      />
      <SelectField
        aria-label="Leads to room"
        value={draft.targetRoomSlug}
        onValueChange={chosen => {
          const target = targets.find((room) => room.slug === chosen);
          onChange({ targetRoomSlug: chosen, ...(!draft.label.trim() && target ? { label: target.name } : {}) });
        }}
        options={[{ value: "", label: "Leads to…", disabled: true }, ...targets.map(room => ({ value: room.slug, label: room.name }))]}
      />
      <div className="flex items-center justify-between gap-2">
        <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={onDelete}>
          <Trash2 aria-hidden className="size-4" />
          Delete
        </Button>
        <Button type="submit" size="sm">
          Done
        </Button>
      </div>
    </form>
  );
}
