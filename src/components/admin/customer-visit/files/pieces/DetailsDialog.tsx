import { useMutation } from "convex/react";
import { useState } from "react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { resortDateTime, resortTodayIso } from "convex/shared/time";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { errorText } from "@/shared/format/errors";
import { ANGLES, fileTime, type Angle, type CustomerFile } from "../use-files";
import { MoveCustomer, type Target } from "./MoveCustomer";
import { fileChoices, type Kind } from "./UploadDialog";
import { lockedWhile } from "../../locked";

/** Puts right a wrong date, angle, name, type or customer. */
export function DetailsDialog({ file, customerId, permissions, onClose, onSaved, returnFocus }: {
  file: CustomerFile; customerId: Id<"customers">; permissions: readonly CustomerPermission[]; onClose: () => void; onSaved: (message: string) => void; returnFocus?: () => HTMLElement | null;
}) {
  const startDate = resortTodayIso(file.takenAt);
  const [date, setDate] = useState(startDate);
  const [angle, setAngle] = useState<Angle | "">((file.angle as Angle | null) ?? "");
  const [kind, setKind] = useState(file.kind as Kind);
  const [name, setName] = useState(file.name ?? "");
  const [target, setTarget] = useState<Target>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const correct = useMutation(api.visits.files.correct);
  // A PDF can only be a paper; the server checks the rest.
  const kinds = fileChoices(permissions).filter(choice => choice.pdf || file.contentType !== "application/pdf");
  const retyped = kind !== file.kind;
  const newAngle = kind === "photo" && !retyped && angle !== (file.angle ?? "");
  const newName = kind !== "photo" && name.trim() !== (file.name ?? "");
  const changed = [date !== startDate && "date", newAngle && "angle", newName && "name", retyped && "type", target && "customer"].filter(Boolean);

  const { confirmDiscard } = useUnsavedGuard(changed.length > 0);

  async function save() {
    setBusy(true);
    setError("");
    try {
      await correct({
        fileId: file.id, expectedRevision: file.revision, reason: `Wrong ${changed.join(", ")}`,
        ...(date !== startDate ? { takenAt: resortDateTime(date, fileTime(file.takenAt)) } : {}),
        ...(newAngle ? { angle: angle || null } : {}),
        ...(newName ? { name: name.trim() || null } : {}),
        ...(retyped ? { kind } : {}),
        ...(target ? { customerId: target.id } : {}),
      });
      onSaved(target ? "File moved" : "Details saved");
      onClose();
    } catch (failure) {
      setError(errorText(failure, "Couldn't save the change."));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) void confirmDiscard().then(agreed => { if (agreed) onClose(); }); }}>
      <DialogContent {...lockedWhile(busy)} onCloseAutoFocus={event => { const back = returnFocus?.(); if (back) { event.preventDefault(); back.focus(); } }}>
        <div className="pe-8">
          <DialogTitle>Change details</DialogTitle>
          <DialogDescription>The file itself stays as it is.</DialogDescription>
        </div>
        <label className="grid gap-1 text-sm">Date
          <Input type="date" value={date} max={resortTodayIso()} onChange={event => { if (event.target.value) setDate(event.target.value); }} />
        </label>
        {kinds.length > 1 ? (
          <ToggleGroup variant="segmented" value={kind} onValueChange={(value: Kind) => setKind(value)} aria-label="Type" sizing="fit">
            {kinds.map(choice => <ToggleGroupItem key={choice.kind} value={choice.kind}>{choice.label}</ToggleGroupItem>)}
          </ToggleGroup>
        ) : null}
        {kind === "photo" && !retyped ? (
          <ToggleGroup variant="segmented" value={angle as Angle} onValueChange={(value: Angle) => setAngle(value)} aria-label="Angle" sizing="fit">
            {ANGLES.map(item => <ToggleGroupItem key={item.id} value={item.id}>{item.label}</ToggleGroupItem>)}
          </ToggleGroup>
        ) : null}
        {kind !== "photo" ? (
          <label className="grid gap-1 text-sm">Name
            <Input value={name} onChange={event => setName(event.target.value)} maxLength={120} autoComplete="off" />
          </label>
        ) : null}
        <MoveCustomer customerId={customerId} mayOpenAll={permissions.includes("openAll")} target={target} onChange={setTarget} />
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <Button type="button" disabled={busy || !changed.length} onClick={() => void save()}>Save</Button>
      </DialogContent>
    </Dialog>
  );
}
