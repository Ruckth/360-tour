import { Camera, Images, X } from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import type { Id } from "convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { SelectField } from "@/components/ui/select-field";
import { useDialogContainer } from "@/components/ui/use-dialog-container";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useStaffAccess } from "@/components/admin/staff-access";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { PRESET_ACTIVITIES } from "convex/shared/visitActivities";
import { enqueue } from "../queue";
import { preparePicture, prepareUpload, useUploadDeps, type Prepared } from "../upload";
import { BATCH } from "./UploadDialog";
import type { VisitData } from "../../types";
import { ANGLES, angleLabel, areaName, fileDay, useFileUrl, type Angle, type CustomerFile } from "../use-files";
import { errorText } from "@/shared/format/errors";

type Shot = { key: string; angle: Angle; prepared: Prepared; preview: string; takenAt: number };
type Props = {
  customerId: Id<"customers">;
  /** Photos already there, newest first, only for someone who may see them: the outline to line up with. */
  earlier: readonly CustomerFile[];
  area: string;
  visit?: Pick<VisitData, "key" | "booking">;
  /** The angle it opens with, e.g. the one that has only one photo so far. */
  startAngle?: Angle;
  onClose: () => void;
};

/** The camera in the page. Shots stay here until Save; a lost connection keeps them until they are sent. */
export function CameraPanel({ customerId, earlier, area: startArea, visit, startAngle = "back", onClose }: Props) {
  const owner = useStaffAccess().email;
  const deps = useUploadDeps();
  const [angle, setAngle] = useState<Angle>(startAngle);
  const [area, setArea] = useState(startArea);
  const [shots, setShots] = useState<Shot[]>([]);
  const [problem, setProblem] = useState("");
  /** Picked from the library but over the limit of one Save: they come after it. */
  const [later, setLater] = useState<File[]>([]);
  /** Taken, and picked, but still being made ready: a Save by then would leave them out without a word. */
  const [taking, setTaking] = useState(0), [reading, setReading] = useState(0);
  const making = taking + reading;
  const unsaved = shots.length > 0 || later.length > 0 || making > 0;
  useUnsavedGuard(unsaved);
  const [camera, setCamera] = useState<"starting" | "on" | "off">("starting");
  const video = useRef<HTMLVideoElement>(null);
  const { container, ref } = useDialogContainer();
  const last = earlier.find(file => file.kind === "photo" && file.angle === angle);
  const ghost = useFileUrl(last?.id ?? null, "full", camera === "on");

  useEffect(() => {
    let stream: MediaStream | undefined;
    let stopped = false;
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 2048 }, height: { ideal: 1536 } }, audio: false });
        if (stopped) { stream.getTracks().forEach(track => track.stop()); return; }
        video.current!.srcObject = stream;
        await video.current!.play();
        setCamera("on");
      } catch {
        if (!stopped) setCamera("off");
      }
    })();
    return () => { stopped = true; stream?.getTracks().forEach(track => track.stop()); };
  }, []);

  // Previews of shots that were never saved.
  const kept = useRef<Shot[]>([]);
  useEffect(() => { kept.current = shots; }, [shots]);
  useEffect(() => () => { kept.current.forEach(shot => URL.revokeObjectURL(shot.preview)); }, []);

  const add = (prepared: Prepared, takenAt: number) => setShots(now => [...now, {
    key: crypto.randomUUID(), angle, prepared, takenAt, preview: URL.createObjectURL(prepared.thumb ?? prepared.file),
  }]);
  const drop = (key: string) => setShots(now => now.filter(shot => {
    if (shot.key !== key) return true;
    URL.revokeObjectURL(shot.preview);
    return false;
  }));

  async function shoot() {
    const frame = video.current;
    if (!frame?.videoWidth || full) return;
    setProblem("");
    setTaking(now => now + 1);
    try {
      add(await preparePicture(frame, frame.videoWidth, frame.videoHeight), Date.now());
    } catch (error) {
      setProblem(errorText(error, "Couldn't take the photo. Try again."));
    }
    setTaking(now => now - 1);
  }

  async function read(files: File[], taken: number) {
    const left = [...files], unread: string[] = [];
    // One that can't be read leaves its place to the next.
    for (let room = BATCH - taken; left.length && room > 0;) {
      setReading(Math.min(left.length, room));
      setLater(left.slice(room));
      const source = left.shift()!;
      try {
        add(await prepareUpload(source), Math.min(source.lastModified || Date.now(), Date.now()));
        room -= 1;
      } catch {
        unread.push(source.name);
      }
    }
    setLater(left);
    setReading(0);
    if (unread.length) setProblem(`Left out, could not be read: ${unread.join(", ")}`);
  }
  async function pick(event: ChangeEvent<HTMLInputElement>) {
    const chosen = [...event.target.files ?? []];
    event.target.value = "";
    setProblem("");
    await read([...later, ...chosen], shots.length);
  }

  function save() {
    enqueue(owner, deps, shots.map(shot => ({ customerId, takenAt: shot.takenAt, prepared: shot.prepared, purpose: { kind: "photo", area, angle: shot.angle, ...(visit ? { visit: visit.key, booking: visit.booking } : {}) } })));
    if (!later.length) { onClose(); return; }
    shots.forEach(shot => URL.revokeObjectURL(shot.preview));
    setShots([]);
    void read(later, 0);
  }

  const full = shots.length + making >= BATCH;
  const areas = [...new Set([startArea, ...PRESET_ACTIVITIES.map(item => item.key)])];
  return (
    // With shots waiting, only Save or Discard closes it.
    <Dialog open onOpenChange={open => { if (!open && !unsaved) onClose(); }}>
      <DialogContent panel showCloseButton={!unsaved} className="flex flex-col gap-3 p-4">
        <div ref={ref} className="pe-10">
          <DialogTitle>Take photos</DialogTitle>
          <DialogDescription>{last ? `Line up with the faint photo from ${fileDay(last.takenAt)}.` : "Feet on the mark, arms relaxed."}</DialogDescription>
        </div>
        <ToggleGroup value={angle} onValueChange={(value: Angle) => setAngle(value)} aria-label="Angle" sizing="fit" variant="segmented">
          {ANGLES.map(item => <ToggleGroupItem key={item.id} value={item.id}>{item.label}</ToggleGroupItem>)}
        </ToggleGroup>
        {visit ? null : <SelectField aria-label="Belongs to" value={area} onValueChange={setArea} container={container ?? undefined} options={areas.map(key => ({ value: key, label: areaName(key) }))} />}
        <div className={camera === "off" ? "hidden" : "relative mx-auto max-h-[45dvh] w-full overflow-hidden rounded-xl bg-black"}>
          <video ref={video} muted playsInline aria-label="Camera" className="mx-auto max-h-[45dvh] w-full object-contain" />
          {ghost.url ? (
            // eslint-disable-next-line react-app/no-raw-img -- a private file held in memory (blob:), which no image service can read
            <img src={ghost.url} alt="" data-testid="outline" className="pointer-events-none absolute inset-0 size-full object-contain opacity-35" />
             ) : null}
        </div>
        {camera === "off" ? <p role="status" className="text-sm">The camera can’t be used here. Choose photos instead.</p> : null}
        {shots.length ? (
          <ul aria-label="Photos to save" className="flex gap-2 overflow-x-auto py-1">
            {shots.map(shot => (
              <li key={shot.key} className="grid w-24 shrink-0 gap-1">
                {/* eslint-disable-next-line react-app/no-raw-img -- a private file held in memory (blob:), which no image service can read */}
                <img src={shot.preview} alt={`New ${angleLabel(shot.angle)?.toLowerCase()} photo`} className="size-24 rounded-lg object-cover" />
                <Button type="button" variant="ghost" size="sm" aria-label={`Retake ${angleLabel(shot.angle)?.toLowerCase()} photo`} onClick={() => drop(shot.key)}><X aria-hidden className="size-4" />Retake</Button>
              </li>
            ))}
          </ul>
        ) : null}
        {later.length ? <p role="status" className="text-sm [overflow-wrap:anywhere]">Not added yet, {BATCH} at a time. Save these and the next come: {later.map(file => file.name).join(", ")}</p> : null}
        {reading > 1 ? <p role="status" className="text-sm">Getting {reading} photos ready…</p> : null}
        {problem ? <p role="alert" className="text-sm text-destructive">{problem}</p> : null}
        <div className="sticky bottom-0 -mx-4 mt-auto flex flex-wrap items-center gap-2 border-t border-border bg-card px-4 pt-3">
          {camera === "off" ? null : <Button type="button" variant={shots.length ? "secondary" : "default"} disabled={camera !== "on" || full} onClick={() => void shoot()}><Camera aria-hidden className="size-4" />Take photo</Button>}
          <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-4 text-sm font-semibold hover:bg-muted focus-within:ring-2 focus-within:ring-ring has-disabled:cursor-default has-disabled:opacity-50">
            <Images aria-hidden className="size-4" />From library
            <input type="file" accept="image/*" multiple disabled={reading > 0} className="sr-only" onChange={event => void pick(event)} />
          </label>
          <span className="flex-1" />
          {unsaved ? <Button type="button" variant="ghost" onClick={onClose}>Discard</Button> : null}
          {shots.length ? <Button type="button" disabled={making > 0} onClick={save}>Save {shots.length === 1 ? "photo" : `${shots.length} photos`}</Button> : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
