import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { useState } from "react";
import type { Doc, Id } from "convex/_generated/dataModel";
import { StaffPicker } from "@/components/admin/StaffPicker";
import { StaffTag } from "@/components/admin/StaffTag";
import { errorText } from "@/shared/format/errors";
import { Button } from "@/components/ui/button";
import { ReasonField } from "@/components/ui/reason-field";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { newAttemptKey } from "./pay-desk";
import type { OrderLine, OrderView } from "./types";

/** Someone who may be named as the seller: the till's active team (pos.catalog.stableCatalog `staff`). */
export type SellerChoice = Pick<Doc<"staff">, "_id" | "name" | "color" | "avatarUrl">;

const REASONS = ["Wrong person", "Shared sale", "Fix missing seller"] as const;
/** The longest reason pos.changePaidSeller keeps. */
const REASON_MAX = 300;

/**
 * "Who sold this?": the team as a photo grid, the person signed in at this till marked "At this
 * till". On an open bill a tap saves, and Use default (`onReset`) clears a pick so the payment method
 * determines the seller. On a paid bill (`paid`) the change needs a reason and Save, and is kept in
 * the bill's history.
 */
export function SellerSheet({ open, onOpenChange, lineName, staff, current, viewerStaffId, paid = false, onSave, onReset, onRefresh }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  lineName: string;
  /** Undefined while the team loads. */
  staff: readonly SellerChoice[] | undefined;
  current: Id<"staff"> | null;
  viewerStaffId: Id<"staff"> | null;
  paid?: boolean;
  /** A paid row changed while the sheet was open. */
  onRefresh?: () => void;
  /** Saves the choice: an error sentence to show, or null once saved (the sheet then closes). */
  onSave: (sellerId: Id<"staff">, reason: string) => Promise<string | null>;
  /** Open bill only: clears the pick. Same answer as onSave. */
  onReset?: () => Promise<string | null>;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent header={<SheetTitle>Who sold this?</SheetTitle>}>
        <SheetDescription className="[overflow-wrap:anywhere]">{lineName}</SheetDescription>
        {onRefresh ? (
          <div className="grid gap-3">
            <p role="alert">Someone changed the seller. Review the latest selection before saving.</p>
            <Button size="sm" onClick={onRefresh}>Review seller</Button>
          </div>
        ) : <SellerChooser staff={staff} current={current} viewerStaffId={viewerStaffId} paid={paid} onSave={onSave} onReset={onReset} onDone={() => onOpenChange(false)} />}
      </SheetContent>
    </Sheet>
  );
}

/** The sheet's body: mounted each time it opens, so a new pick, reason and error start empty. */
function SellerChooser({ staff, current, viewerStaffId, paid, onSave, onReset, onDone }: {
  staff: readonly SellerChoice[] | undefined; current: Id<"staff"> | null; viewerStaffId: Id<"staff"> | null; paid: boolean;
  onSave: (sellerId: Id<"staff">, reason: string) => Promise<string | null>; onReset?: () => Promise<string | null>; onDone: () => void;
}) {
  const [picked, setPicked] = useState<Id<"staff"> | null>(current);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  // The till's own person first: the usual answer.
  const people = staff ? [...staff].sort((a, b) => Number(b._id === viewerStaffId) - Number(a._id === viewerStaffId)) : [];

  async function save(sellerId: Id<"staff"> | null) {
    setSaving(true);
    setError("");
    const failed = sellerId ? await onSave(sellerId, reason.trim()) : (await onReset?.()) ?? null;
    setSaving(false);
    if (failed) {
      if (!paid) setPicked(current);
      setError(failed);
    } else onDone();
  }

  if (!staff) return <Spinner label="Loading the team" />;
  return (
    <div className="grid gap-4">
      <StaffPicker
        label="Team"
        value={picked ?? ""}
        disabled={saving}
        onValueChange={(choice) => {
          const person = people.find((p) => p._id === choice);
          if (!person) return;
          setPicked(person._id);
          setError("");
          if (!paid && person._id !== current) void save(person._id);
        }}
        options={people.map((person) => ({
          value: person._id, label: person.name, staff: person, ...(person._id === viewerStaffId ? { note: "At this till" } : {}),
        }))}
      />
      {!people.length ? <p className="text-sm text-muted-foreground">No one is on the team yet.</p> : null}
      {paid ? (
        <>
          <ReasonField value={reason} onChange={setReason} chips={REASONS} maxLength={REASON_MAX} disabled={saving} />
          <Button size="sm" disabled={!picked || picked === current || !reason.trim() || saving} onClick={() => { if (picked) void save(picked); }}>
            {saving ? <Spinner label="Saving" className="text-current" /> : null}
            Save
          </Button>
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {onReset && current ? (
            <>
              <Button variant="outline" size="sm" disabled={saving} onClick={() => void save(null)}>Use default</Button>
              <span className="text-xs text-muted-foreground">Till payments credit the cashier. Guest payments on desk bills credit the staff member who created the bill.</span>
            </>
          ) : null}
          {saving ? <Spinner label="Saving" /> : null}
        </div>
      )}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}

/**
 * A paid bill's seller on its row: "Sold by" and the person, or "No seller" in amber. Managers and the
 * owner (`canChange`) get Change, which saves with a reason as a correction (pos.changePaidSeller).
 * Screen only: the printed receipt never names a seller.
 */
export function PaidSeller({ view, line, canChange }: { view: OrderView; line: OrderLine; canChange: boolean }) {
  // Keep the original seller and one idempotency key together until the change is reviewed.
  const [edit, setEdit] = useState<{ key: string; seen: Id<"staff"> | null } | null>(null);
  const current = line.sellerId ?? null;
  const begin = () => setEdit({ key: newAttemptKey(), seen: current });
  const open = edit !== null;
  const catalog = useQuery(api.pos.catalog.stableCatalog, open ? {} : "skip");
  const change = useMutation(api.pos.commands.changePaidSeller.changePaidSeller);
  const seller = line.sellerId ? view.sellers?.[line.sellerId] ?? null : null;
  return (
    <div data-screen-only="" className="mt-1 flex flex-wrap items-center gap-1.5 font-sans text-xs text-muted-foreground print:hidden">
      <span>Sold by</span>
      {seller ? <StaffTag staff={seller} /> : <span className="font-medium text-amber-800 dark:text-amber-300">No seller</span>}
      {canChange ? (
        <>
          <Button variant="ghost" size="sm" aria-label={`Change who sold ${line.name}`} onClick={begin}>
            Change
          </Button>
          <SellerSheet
            open={open}
            onOpenChange={(next) => { if (!next) setEdit(null); }}
            onRefresh={edit && edit.seen !== current ? begin : undefined}
            paid
            lineName={line.name}
            staff={catalog?.staff}
            current={current}
            viewerStaffId={catalog?.viewerStaffId ?? null}
            onSave={async (sellerId, reason) => {
              try {
                if (!edit) return "Open the bill again.";
                await change({ orderId: view.order._id, lineId: line._id, expectedSellerId: edit.seen, sellerId, reason, idempotencyKey: edit.key });
                return null;
              } catch (err) {
                return errorText(err, "That didn't save. Try again.");
              }
            }}
          />
        </>
      ) : null}
    </div>
  );
}
