import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { resortTodayIso } from "convex/shared/time";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import type { VisitPanelProps } from "../types";
import { useOperationKey } from "../use-operation-key";
import { day, errorText } from "./ui/common";
import { lockedWhile } from "../locked";

const SOURCE = { manual: "Added by hand", form: "From a form", review: "Doctor’s review" } as const;
const RULE = { gentle: "Gentle pressure only", hold: "Treatments wait" } as const;

/** Reads, adds and closes warnings. */
export default function WarningsPanel({ customerId, permissions, onClose }: Omit<VisitPanelProps, "visit">) {
  const [typed, setTyped] = useState(false);
  const { confirmDiscard } = useUnsavedGuard(typed);
  return (
    <Sheet open onOpenChange={async (open) => { if (!open && await confirmDiscard()) onClose(); }}>
      <SheetContent side="right" className="w-full max-w-lg" header={<SheetHeader><SheetTitle>Warnings</SheetTitle></SheetHeader>}>
        {!customerId ? <p className="text-sm text-muted-foreground">Link a customer to read or add warnings.</p>
          : !permissions.includes("care") && !permissions.includes("note") ? <p className="text-sm text-muted-foreground">You can’t see this.</p>
          : <Warnings customerId={customerId} permissions={permissions} onTyped={setTyped} />}
      </SheetContent>
    </Sheet>
  );
}

function Warnings({ customerId, permissions, onTyped }: { customerId: Id<"customers">; permissions: readonly CustomerPermission[]; onTyped: (typed: boolean) => void }) {
  const care = permissions.includes("care");
  const see = permissions.includes("healthSee");
  const open = useMutation(api.visits.health.open);
  const close = useMutation(api.visits.warnings.close);
  const list = useQuery(api.visits.warnings.list, care ? { customerId } : "skip");
  const confirm = useConfirm();
  const [error, setError] = useState("");
  useEffect(() => {
    // The words of a health answer are read on record; refused while health records are off.
    if (see && care) open({ customerId }).catch(() => undefined);
  }, [see, care, customerId, open]);

  return (
    <div className="grid gap-4">
      {care ? !list ? <SkeletonRows label="Loading warnings" rows={2} /> : list.warnings.length ? (
        <ul className="divide-y divide-border">
          {list.warnings.map((warning) => (
            <li key={warning.id} className="grid gap-1 py-3 text-sm">
              <p className="font-semibold [overflow-wrap:anywhere]">{warning.text}</p>
              {warning.detail ? <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{warning.detail}</p> : null}
              <p className="text-xs text-muted-foreground">
                {SOURCE[warning.source]}, {warning.by}, {day(warning.from)}{warning.until ? ` until ${day(warning.until)}` : ""}{warning.rule ? ` · ${RULE[warning.rule]}` : ""}
              </p>
              {warning.canClose ? (
                <Button size="sm" variant="ghost" className="-ml-3 justify-self-start" onClick={async () => {
                  if (!await confirm({ title: "Remove this warning?", description: warning.rule ? "Its rule stops at once. The record of it stays." : "It stops showing. The record of it stays.", confirmLabel: "Remove warning" })) return;
                  setError("");
                  close({ warningId: warning.id, expectedRevision: warning.revision }).catch((failure) => setError(errorText(failure)));
                }}>Remove</Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted-foreground">No warnings.</p> : <p className="text-sm text-muted-foreground">You can add a warning but not read them.</p>}
      {list?.more ? <p className="text-xs text-muted-foreground">The newest 100 are shown.</p> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {permissions.includes("note") ? <AddWarning customerId={customerId} doctor={permissions.includes("healthAdd")} onTyped={onTyped} /> : null}
    </div>
  );
}

function AddWarning({ customerId, doctor, onTyped }: { customerId: Id<"customers">; doctor: boolean; onTyped: (typed: boolean) => void }) {
  const save = useMutation(api.visits.warnings.open);
  const [text, setText] = useState("");
  const [detail, setDetail] = useState("");
  const [rule, setRule] = useState<"none" | "gentle" | "hold">("none");
  const [until, setUntil] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const typed = Boolean(text.trim() || detail.trim() || until || rule !== "none");
  // Before anything else can be pressed: Escape right after typing asks too.
  useLayoutEffect(() => { onTyped(typed); }, [typed, onTyped]);
  const key = useOperationKey();
  /** A warning saved before may be written again. */
  const saved = useRef(0);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (rule === "none" && !text.trim()) return setError("Write the warning.");
    setBusy(true);
    setError("");
    try {
      const sent = { customerId, text, ...(detail.trim() ? { detail } : {}), sensitivity: "care" as const, ...(rule !== "none" ? { rule } : {}), ...(until ? { until } : {}) };
      await save({ ...sent, operationKey: key([saved.current, sent]) });
      saved.current += 1;
      setText(""); setDetail(""); setRule("none"); setUntil("");
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form noValidate {...lockedWhile(busy)} onSubmit={(event) => void submit(event)} className="grid gap-3 border-t border-border pt-4" aria-label="Add a warning">
      <label className="grid gap-1 text-sm font-medium">{rule === "none" ? "Warning" : "Reason (optional)"}
        <Input value={text} maxLength={200} onChange={(event) => { setText(event.target.value); setError(""); }} />
      </label>
      <label className="grid gap-1 text-sm font-medium">Details (optional)
        <Textarea value={detail} maxLength={1000} onChange={(event) => setDetail(event.target.value)} />
      </label>
      {rule !== "none" ? <p className="text-xs text-muted-foreground">Staff see only the rule. A reason is kept as a health record: it needs the customer’s agreement.</p> : null}
      {doctor ? (
        <div className="grid gap-1 text-sm font-medium">Rule for treatments
          <ToggleGroup sizing="fit" variant="segmented" aria-label="Rule for treatments" value={rule} onValueChange={(value) => setRule(value as typeof rule)}>
            <ToggleGroupItem value="none">None</ToggleGroupItem>
            <ToggleGroupItem value="gentle">Gentle only</ToggleGroupItem>
            <ToggleGroupItem value="hold">Ask the doctor first</ToggleGroupItem>
          </ToggleGroup>
        </div>
      ) : null}
      <label className="grid max-w-48 gap-1 text-sm font-medium">Until (optional)
        <Input type="date" min={resortTodayIso()} value={until} onChange={(event) => setUntil(event.target.value)} />
      </label>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <Button type="submit" disabled={busy} className="justify-self-start">Add warning</Button>
    </form>
  );
}
