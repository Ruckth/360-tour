import { usePropertyMediaUpload } from "./use-property-media-upload";

import { Disclosure } from "@/components/ui/disclosure";
import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { slugify } from "convex/shared/slug";
import { ArrowDown, ArrowUp, ChevronRight, Trash2, Upload } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { ExpandableContent } from "@/components/ui/expandable";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/shared/format/errors";
import { cn } from "@/lib/utils";
import { useConfirm } from "./ConfirmDialog";
import { HotspotEditorButton } from "./HotspotEditorButton";
import { ConfigurationHistoryRecords, HistoryDisclosure, RecordHistoryPanel } from "./RecordHistoryPanel";
import { RoomHotspotList } from "./RoomHotspotList";
import { TourStrip } from "./TourStrip";
import { TONES } from "./status-tones";
import { isUploadedPicture, LighterCopiesBar, useLighterCopies, type LighterCopies } from "./lighter-copies";
import { Field, IMAGE_ACCEPT, panoramaWarning, SaveBar, SaveStatus, Section, Thumb, useSaver } from "./property-form";

type Room = Doc<"tourScenes">;

/** 360° tour rooms in tour order: add, rename, replace panorama, reorder, delete, edit hotspots. */
export function PropertyRoomsEditor({ propertyId, rooms, r2Uploads = false }: { propertyId: Id<"properties">; rooms: Room[]; r2Uploads?: boolean }) {
  const upload = usePropertyMediaUpload(propertyId, r2Uploads);
  const copies = useLighterCopies(upload);
  const heavy = rooms.filter((room) => isUploadedPicture(room.imagePath) && room.lighter?.of !== room.imagePath);
  const reorderRooms = useMutation(api.catalog.adminProperties.reorderRooms);
  const reorder = useSaver();
  const [openedId, setOpenedId] = useState<Id<"tourScenes"> | null>(null);
  const [openSignal, setOpenSignal] = useState(0);

  function focusRoom(roomId: Id<"tourScenes">) {
    setOpenedId(roomId);
    setOpenSignal((n) => n + 1);
    requestAnimationFrame(() => {
      document.getElementById(`room-trigger-${roomId}`)?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    });
  }

  function move(index: number, by: -1 | 1) {
    const slugs = rooms.map((room) => room.slug);
    [slugs[index], slugs[index + by]] = [slugs[index + by], slugs[index]];
    void reorder.run(() => reorderRooms({ propertyId, roomSlugs: slugs }));
  }

  return (
    <>
      <Section
        title="360° rooms"
        description="Panoramas are 2:1 equirectangular JPEG, PNG or WebP up to 12 MB."
        actions={<SaveStatus save={reorder} />}
      >
        <TourStrip rooms={rooms} onSelect={focusRoom} />
        <LighterCopiesBar copies={copies} waiting={heavy.map((room) => ({ roomId: room._id, name: room.name, of: room.imagePath }))} />
        {rooms.length ? (
          <ol className="divide-y divide-border">
            {rooms.map((room, index) => (
              <RoomCard
                key={room._id}
                upload={upload}
                copies={copies}
                room={room}
                rooms={rooms}
                position={index + 1}
                forceOpen={openedId === room._id ? openSignal : 0}
                onMoveUp={index > 0 ? () => move(index, -1) : undefined}
                onMoveDown={index < rooms.length - 1 ? () => move(index, 1) : undefined}
                reordering={reorder.saving}
              />
            ))}
          </ol>
        ) : (
          <p className="text-sm text-muted-foreground">No rooms yet. Add the first panorama under “Add a room” below.</p>
        )}
      </Section>
      <AddRoomForm upload={upload} copies={copies} propertyId={propertyId} />
      <ConfigurationHistoryRecords propertyId={propertyId} />
    </>
  );
}

function RoomCard({
  upload,
  copies,
  room,
  rooms,
  position,
  forceOpen = 0,
  onMoveUp,
  onMoveDown,
  reordering,
}: {
  upload: ReturnType<typeof usePropertyMediaUpload>;
  copies: LighterCopies;
  room: Room;
  rooms: Room[];
  position: number;
  forceOpen?: number;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  reordering: boolean;
}) {
  const updateRoom = useMutation(api.catalog.properties.updateRoom);
  const deleteRoom = useMutation(api.catalog.adminProperties.deleteRoom);
  const confirm = useConfirm();
  const save = useSaver();
  const fileInput = useRef<HTMLInputElement>(null);
  // An uploaded picture whose room save failed: Save tries it again instead of uploading again.
  const [unsavedPath, setUnsavedPath] = useState<string>();
  const [open, setOpen] = useState(false);
  const [lastSignal, setLastSignal] = useState(0);
  if (forceOpen > 0 && forceOpen !== lastSignal) {
    setLastSignal(forceOpen);
    setOpen(true);
  }
  const [typedName, setTypedName] = useState<string>();
  const [arrowsTyped, setArrowsTyped] = useState(false);
  const [retryFile, setRetryFile] = useState<File>();
  const [warning, setWarning] = useState<string | null>(null);
  const linkedFrom = rooms.filter((other) => other.hotspots.some((hotspot) => hotspot.targetRoomSlug === room.slug));
  const unsaved = (typedName !== undefined && typedName !== room.name) || (unsavedPath !== undefined && unsavedPath !== room.imagePath) || retryFile !== undefined || arrowsTyped;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name") ?? "");
    void save.run(async () => {
      await updateRoom({ roomId: room._id, name, ...(unsavedPath ? { imagePath: unsavedPath } : {}) });
      setUnsavedPath(undefined);
    });
  }

  async function replacePanorama(file: File | undefined) {
    if (!file) return;
    await save.run(async () => {
      setRetryFile(file);
      setWarning(await panoramaWarning(file));
      const { url } = await upload(file, "panorama");
      // Kept first: if saving the room fails, Save retries with it instead of re-uploading.
      setRetryFile(undefined);
      setUnsavedPath(url);
      await updateRoom({ roomId: room._id, imagePath: url });
      setUnsavedPath(undefined);
      copies.add([{ roomId: room._id, name: room.name, of: url, source: file }]);
    });
  }

  async function remove() {
    const links = linkedFrom.length
      ? ` Hotspots in ${linkedFrom.map((other) => other.name).join(", ")} that lead here are removed too.`
      : "";
    const ok = await confirm({
      title: `Delete ${room.name}?`,
      description: `It's removed from the tour.${links}`,
      confirmLabel: "Delete room",
      destructive: true,
    });
    if (ok) await save.run(() => deleteRoom({ roomId: room._id }));
  }

  return (
    <li>
      <button
        id={`room-trigger-${room._id}`}
        type="button"
        aria-expanded={open}
        aria-controls={`room-${room._id}`}
        onClick={() => setOpen(!open)}
        className="flex min-h-14 w-full items-center gap-3 py-1.5 text-start focus-visible:outline-2 focus-visible:outline-ring"
      >
        {/* px, not rem: with large text the name needs the width. */}
        <Thumb src={room.imagePath} className="aspect-[2/1] w-[80px] shrink-0" />
        <span className="min-w-0 flex-1 text-sm font-medium wrap-anywhere">
          {position}. {room.name}
          {unsaved ? <span className="font-normal text-muted-foreground"> · not saved</span> : null}
        </span>
        <ChevronRight aria-hidden className={cn("size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-90")} />
      </button>
      {/* A closed row with something unsaved stays mounted, out of sight, so nothing typed is lost. */}
      <ExpandableContent open={open || unsaved} id={`room-${room._id}`} className={open ? undefined : "hidden"}>
      <div className="grid gap-3 pb-3 pt-1">
      <Thumb src={room.imagePath} className="aspect-[2/1] w-full sm:w-80" />
      <form onSubmit={submit} className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <Field label={`Room name · ${room.slug}`} htmlFor={`room-${room._id}-name`}>
          <Input id={`room-${room._id}-name`} name="name" defaultValue={room.name} onChange={(event) => setTypedName(event.target.value)} required />
        </Field>
        <SaveBar save={save} compact />
      </form>
      {warning ? <p className={cn("text-xs", TONES.warning.text)}>{warning}</p> : null}
      <div className="flex flex-wrap items-center gap-1">
        <input
          ref={fileInput}
          type="file"
          accept={IMAGE_ACCEPT}
          hidden
          onChange={(event) => {
            void replacePanorama(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
        <Button size="sm" variant="ghost" className="min-h-11 sm:min-h-9" disabled={save.saving} onClick={() => fileInput.current?.click()}>
          <Upload aria-hidden className="size-4" />
          Replace
        </Button>
        {retryFile && !save.saving && <Button size="sm" onClick={() => void replacePanorama(retryFile)}>Retry upload</Button>}
        <HotspotEditorButton room={room} rooms={rooms} />
        {/* Reorder and delete wrap together, never one icon alone on a line. */}
        <div className="ms-auto flex shrink-0 items-center gap-1">
          <Button size="icon" variant="ghost" className="size-9" disabled={!onMoveUp || reordering} onClick={onMoveUp} aria-label={`Move ${room.name} earlier in the tour`}>
            <ArrowUp aria-hidden className="size-4" />
          </Button>
          <Button size="icon" variant="ghost" className="size-9" disabled={!onMoveDown || reordering} onClick={onMoveDown} aria-label={`Move ${room.name} later in the tour`}>
            <ArrowDown aria-hidden className="size-4" />
          </Button>
          <Button size="icon" variant="ghost" className="size-9" disabled={save.saving} onClick={() => void remove()} aria-label={`Delete ${room.name}`}>
            <Trash2 aria-hidden className="size-4" />
          </Button>
        </div>
      </div>
      {rooms.length > 1 ? (
        <Disclosure label="More" hint="exact hotspot positions">
          <div>
            <RoomHotspotList key={room._id} room={room} rooms={rooms} onTyped={setArrowsTyped} />
          </div>
        </Disclosure>
      ) : null}
      <HistoryDisclosure><RecordHistoryPanel entityType="room" entityId={room._id} /></HistoryDisclosure>
      </div>
      </ExpandableContent>
    </li>
  );
}

function AddRoomForm({ propertyId, upload, copies }: { propertyId: Id<"properties">; upload: ReturnType<typeof usePropertyMediaUpload>; copies: LighterCopies }) {
  const createRoom = useMutation(api.catalog.adminProperties.createRoom);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [file, setFile] = useState<File | null>(null);
  // The picked file once uploaded, so retrying a failed createRoom doesn't upload (and orphan) it again.
  const [uploaded, setUploaded] = useState<{ file: File; url: string } | null>(null);
  const [url, setUrl] = useState("");
  const [modeNotice, setModeNotice] = useState("");
  const [warning, setWarning] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const selection = useRef(0);
  const urlInput = useRef<HTMLInputElement>(null);

  async function pick(next: File | undefined) {
    const request = ++selection.current;
    setFile(next ?? null);
    setWarning(null);
    setModeNotice(next ? `Upload mode: selected ${next.name}. Panorama URL input is disabled.` : "URL mode: panorama URL input is enabled.");
    if (!next) return;
    const nextWarning = await panoramaWarning(next);
    if (selection.current === request) setWarning(nextWarning);
  }

  function clearSelectedFile() {
    selection.current++;
    setFile(null);
    setUploaded(null);
    setWarning(null);
    setError("");
    if (fileInput.current) fileInput.current.value = "";
    setModeNotice("Selected file removed. Panorama URL input is enabled.");
    requestAnimationFrame(() => urlInput.current?.focus());
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!file && !url.trim()) {
      setError("Choose a panorama file or enter its URL.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      let imagePath = url.trim();
      if (file) {
        imagePath = uploaded?.file === file ? uploaded.url : (await upload(file, "panorama")).url;
        setUploaded({ file, url: imagePath });
      }
      const roomId = await createRoom({ propertyId, name, slug: slug.trim() || undefined, imagePath });
      if (file) copies.add([{ roomId, name, of: imagePath, source: file }]);
      setUploaded(null);
      setName("");
      setSlug("");
      setUrl("");
      selection.current++;
      setFile(null);
      setModeNotice("");
      setWarning(null);
      if (fileInput.current) fileInput.current.value = "";
    } catch (err) {
      setError(errorText(err, "Could not add the room."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Section title="Add a room" description="It's added at the end of the tour.">
      <form onSubmit={submit} className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Room name" htmlFor="new-room-name">
            <Input id="new-room-name" value={name} onChange={(event) => setName(event.target.value)} required />
          </Field>
          <Field label="Room slug (optional)" htmlFor="new-room-slug">
            <Input id="new-room-slug" value={slug} onChange={(event) => setSlug(event.target.value)} placeholder={slugify(name) || "room"} />
          </Field>
          <Field label="Panorama file" htmlFor="new-room-file">
            <Input
              id="new-room-file"
              ref={fileInput}
              type="file"
              accept={IMAGE_ACCEPT}
              onChange={(event) => void pick(event.target.files?.[0])}
              className="pt-2"
            />
            {file ? (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                <span className="min-w-0 truncate text-foreground">
                  Selected file: <strong className="font-medium">{file.name}</strong>
                </span>
                <Button type="button" size="sm" variant="ghost" className="min-h-11 sm:min-h-8" disabled={saving} onClick={clearSelectedFile}>
                  Remove selected file
                </Button>
              </div>
            ) : null}
          </Field>
          <Field label="…or panorama URL" htmlFor="new-room-url">
            <Input ref={urlInput} id="new-room-url" value={url} onChange={(event) => setUrl(event.target.value)} disabled={Boolean(file)} placeholder="https://… or /public-path.webp" />
          </Field>
        </div>
        <p role="status" className="text-xs text-muted-foreground">
          {modeNotice || (file ? `Upload mode: ${file.name} will be uploaded.` : "URL mode: choose a panorama file or enter a panorama URL.")}
        </p>
        {warning ? <p className={cn("text-xs", TONES.warning.text)}>{warning}</p> : null}
        <div className="flex items-center justify-end gap-3">
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <Button type="submit" disabled={saving}>
            {saving ? <Spinner className="text-current" /> : null}
            Add room
          </Button>
        </div>
      </form>
    </Section>
  );
}
