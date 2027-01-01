import { X } from "lucide-react";
import { useState } from "react";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { PRESET_ACTIVITIES } from "convex/shared/visitActivities";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { SelectField } from "@/components/ui/select-field";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useDialogContainer } from "@/components/ui/use-dialog-container";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { enqueue } from "../queue";
import { prepareUpload, useUploadDeps } from "../upload";
import { ANGLES, areaName, type Angle, type CustomerFile } from "../use-files";
import { lockedWhile } from "../../locked";
import { errorText } from "@/shared/format/errors";

export type Kind = Exclude<CustomerFile["kind"], "signature">;
const CHOICES: { kind: Kind; label: string; need: CustomerPermission; pdf: boolean }[] = [
  { kind: "photo", label: "Photo", need: "photoAdd", pdf: false },
  { kind: "document", label: "Signed paper", need: "forms", pdf: true },
  { kind: "lab", label: "Blood test", need: "healthAdd", pdf: true },
  { kind: "scan", label: "Body scan", need: "healthAdd", pdf: true },
];
export const fileChoices = (permissions: readonly CustomerPermission[]) => CHOICES.filter(choice => permissions.includes(choice.need));

/** How many go in one Save; the rest come next. */
export const BATCH = 12;
/** The file's own time, never later than now. */
const takenAt = (file: File) => Math.min(file.lastModified || Date.now(), Date.now());
type Picked = { key: string; file: File; kind?: Kind; angle?: Angle; problem?: string };

/** Says what each picked file is before it is sent. Nothing is chosen for the person: the type decides who sees it. */
export function UploadDialog({ customerId, permissions, files, area: startArea, onClose }: {
  customerId: Id<"customers">; permissions: readonly CustomerPermission[]; files: File[]; area: string; onClose: () => void;
}) {
  const owner = useStaffAccess().email;
  const deps = useUploadDeps();
  const allowed = fileChoices(permissions);
  const choicesFor = (file: File) => allowed.filter(choice => choice.pdf || file.type !== "application/pdf");
  const [picked, setPicked] = useState<Picked[]>(() => files.map(file => ({ key: crypto.randomUUID(), file })));
  const [area, setArea] = useState(startArea);
  const [busy, setBusy] = useState(false);
  const { container, ref } = useDialogContainer();
  const { confirmDiscard } = useUnsavedGuard(picked.length > 0);
  const batch = picked.slice(0, BATCH), later = picked.slice(BATCH);
  const addable = batch.filter(entry => choicesFor(entry.file).length);
  const change = (key: string, changes: Partial<Picked>) => setPicked(now => now.map(entry => entry.key === key ? { ...entry, ...changes } : entry));
  const takeOut = (key: string) => {
    const rest = picked.filter(entry => entry.key !== key);
    setPicked(rest);
    if (!rest.length) onClose();
  };
  const close = () => void confirmDiscard().then(agreed => { if (agreed) onClose(); });

  async function save() {
    setBusy(true);
    const ready = [], failed: Picked[] = [];
    for (const entry of addable) {
      const { file, kind, angle } = entry;
      try {
        // A name can say something private: it is kept for papers only, never for photos.
        const name = kind === "photo" ? undefined : file.name.replace(/\.\w+$/, "").slice(0, 120) || undefined;
        ready.push({ customerId, takenAt: takenAt(file), prepared: await prepareUpload(file), purpose: { kind: kind!, area, ...(kind === "photo" && angle ? { angle } : {}), ...(name ? { name } : {}) } });
      } catch (error) {
        failed.push({ ...entry, problem: errorText(error, "This file could not be read. Take it out, or choose another.") });
      }
    }
    // The ones that could be read go; the others stay here, to take out.
    if (ready.length) enqueue(owner, deps, ready);
    const rest = [...failed, ...batch.filter(entry => !addable.includes(entry)), ...later];
    setPicked(rest);
    setBusy(false);
    if (!rest.length) onClose();
  }

  const areas = [...new Set([startArea, ...PRESET_ACTIVITIES.map(item => item.key)])];
  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
      <DialogContent panel {...lockedWhile(busy)}>
        <div ref={ref} className="pe-8">
          <DialogTitle>{picked.length === 1 ? "Add file" : `Add ${picked.length} files`}</DialogTitle>
          <DialogDescription>What it is decides who can open it.</DialogDescription>
        </div>
        <ul className="grid gap-4">
          {batch.map((entry, index) => (
            <li key={entry.key} className="grid gap-2">
              <div className="flex items-center gap-2">
                <p className="min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere]">{entry.file.name}</p>
                <Button type="button" variant="ghost" size="icon" aria-label={`Take out file ${index + 1}`} onClick={() => takeOut(entry.key)}><X aria-hidden className="size-4" /></Button>
              </div>
              {choicesFor(entry.file).length ? (
                <ToggleGroup variant="segmented" value={entry.kind ?? ""} onValueChange={(value: string) => change(entry.key, { kind: value as Kind })} aria-label={`Type of file ${index + 1}`} sizing="fit">
                  {choicesFor(entry.file).map(choice => <ToggleGroupItem key={choice.kind} value={choice.kind}>{choice.label}</ToggleGroupItem>)}
                </ToggleGroup>
              ) : <p className="text-sm text-destructive">You can’t add this kind of file.</p>}
              {entry.kind === "photo" ? (
                <ToggleGroup variant="segmented" value={entry.angle ?? ""} onValueChange={(value: string) => change(entry.key, { angle: value as Angle })} aria-label={`Angle of file ${index + 1}`} sizing="fit">
                  {ANGLES.map(item => <ToggleGroupItem key={item.id} value={item.id}>{item.label}</ToggleGroupItem>)}
                </ToggleGroup>
              ) : null}
              {entry.problem ? <p role="alert" className="text-sm text-destructive">{entry.problem}</p> : null}
            </li>
          ))}
        </ul>
        {later.length ? <p role="status" className="text-sm [overflow-wrap:anywhere]">{later.length} more after these {batch.length}: {later.map(entry => entry.file.name).join(", ")}</p> : null}
        <div className="grid gap-1 text-sm">
          <span>Belongs to</span>
          <SelectField aria-label="Belongs to" value={area} onValueChange={setArea} container={container ?? undefined} options={areas.map(key => ({ value: key, label: areaName(key) }))} />
        </div>
        <Button type="button" disabled={busy || !addable.length || addable.some(entry => !entry.kind)} onClick={() => void save()}>Save</Button>
      </DialogContent>
    </Dialog>
  );
}
