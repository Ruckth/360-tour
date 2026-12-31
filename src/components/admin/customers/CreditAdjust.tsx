import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useEffect, useId, useState, type FormEvent, type RefObject } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { formatMoney } from "@/shared/format";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select-field";
import { Textarea } from "@/components/ui/textarea";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { errorText } from "@/shared/format/errors";
import { parseMoneyInput } from "@/lib/money-input";
import { cn } from "@/lib/utils";
import { TOUCH } from "./customer-ui";

/** Why credit was adjusted: Checkout's edit reasons that fit credit, in plain words. */
const CREDIT_REASONS = [
  { code: "serviceRecovery", label: "Service recovery" },
  { code: "guestRequest", label: "Guest request" },
  { code: "staffMistake", label: "Staff mistake" },
  { code: "other", label: "Other" },
] as const;

type Change = "add" | "remove";
/** Whether the form may be left now, set while it is open: not while it saves, and typed work is asked about first. */
export type LeaveCredit = RefObject<(() => Promise<boolean>) | null>;
export type CreditDraft = { change: Change; branchId: string; amount: string; reason: string; note: string };

/** The draft as the server takes it, or what to fix first. `removable`: adjusted credit at the chosen branch. */
export function readCreditDraft(draft: CreditDraft, removable: number | null): { problem: string } | { problem: null; amount: number } {
  if (!draft.branchId) return { problem: "Choose a branch." };
  const amount = parseMoneyInput(draft.amount);
  if (!Number.isFinite(amount) || amount <= 0) return { problem: "Enter an amount in baht, for example 500 or 500.50." };
  if (draft.change === "remove" && removable !== null && amount > removable) {
    return { problem: `Only ${formatMoney(removable)} added by adjustments can be removed at this branch.` };
  }
  if (!draft.reason) return { problem: "Choose a reason." };
  if (!draft.note.trim()) return { problem: "Describe why, for the record." };
  return { problem: null, amount };
}

/**
 * Add or remove credit with a reason (a manager's adjustment, audited). Removing takes only credit
 * added by adjustments; bought credit leaves through a refund of its top-up at Checkout. A retry of the same
 * request (same key) replays the first result; left and opened again while it saves, it would be a second one, so every
 * way out asks `leaveRef` first.
 */
export function CreditAdjustForm({ customerId, onCancel, onSaved, leaveRef, onSaving, inPane = false }: {
  customerId: Id<"customers">; onCancel: () => void; onSaved: (message: string) => void;
  leaveRef: LeaveCredit;
  onSaving?: (saving: boolean) => void;
  /** Inside the quick view, which names itself and gives this its heading. */
  inPane?: boolean;
}) {
  const id = useId();
  const [draft, setDraft] = useState<CreditDraft>({ change: "add", branchId: "", amount: "", reason: "", note: "" });
  // The chosen branch is read on its own, so its balance and what can be removed are exact.
  const live = useQuery(api.pos.customerCredit.creditOptions, { customerId, ...(draft.branchId ? { branchId: draft.branchId as Id<"branches"> } : {}) });
  // Choosing a branch reloads the options: keep the last answer meanwhile, so the form stays and keeps focus.
  const [kept, setKept] = useState(live);
  if (live !== undefined && live !== kept) setKept(live);
  const options = live ?? kept;
  const held = options?.usable ? "available" : "recorded";
  const adjust = useMutation(api.pos.customerCredit.adjustCredit);
  const [clientKey] = useState(() => crypto.randomUUID());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const { confirmDiscard } = useUnsavedGuard(pending || draft.amount.trim() !== "" || draft.note.trim() !== "");
  useEffect(() => {
    leaveRef.current = async () => !pending && await confirmDiscard();
    return () => { leaveRef.current = null; };
  }, [leaveRef, pending, confirmDiscard]);
  const branches = options?.branches ?? [];
  const branchId = draft.branchId || (branches.length === 1 ? branches[0].branchId : "");
  const name = branches.find((item) => item.branchId === branchId)?.name ?? null;
  const branch = name && options?.selected?.branchId === branchId ? { name, ...options.selected } : null;
  const set = (next: Partial<CreditDraft>) => setDraft((current) => ({ ...current, ...next }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    const read = readCreditDraft({ ...draft, branchId }, branch?.removable ?? null);
    if (read.problem !== null) return setError(read.problem);
    setPending(true);
    onSaving?.(true);
    setError("");
    try {
      const { balance } = await adjust({
        customerId, branchId: branchId as Id<"branches">, change: draft.change, amount: read.amount,
        reasonCode: draft.reason, reasonText: draft.note.trim(), clientKey,
      });
      onSaved(`Credit ${draft.change === "add" ? "added" : "removed"}. ${formatMoney(balance)} ${held}${name ? ` at ${name}` : ""}.`);
    } catch (err) {
      setError(errorText(err, "Couldn't adjust the credit. Try again."));
    } finally {
      setPending(false);
      onSaving?.(false);
    }
  }

  const about = options?.usable ? "Credit is held at one branch and spent there at Checkout. It never expires."
    : "Recorded credit. It can't be used at Checkout yet. It's held at one branch and never expires.";
  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-4">
      {inPane ? <p className="text-sm text-muted-foreground">{about}</p> : (
        <DialogHeader>
          <DialogTitle>Adjust credit</DialogTitle>
          <DialogDescription>{about}</DialogDescription>
        </DialogHeader>
      )}
      {options === undefined ? <SkeletonRows label="Loading branches" rows={2} /> : <>
        <fieldset className="grid gap-2">
          <legend className="text-sm font-medium">Change</legend>
          <div className="grid grid-cols-2 gap-2">
            {(["add", "remove"] as const).map((change) => (
              <label key={change} className={cn("flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-md border border-input px-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring", pending && "opacity-50")}>
                <input type="radio" name={`${id}-change`} value={change} className="sr-only" checked={draft.change === change} disabled={pending} onChange={() => set({ change })} />
                {change === "add" ? "Add credit" : "Remove credit"}
              </label>
            ))}
          </div>
        </fieldset>
        {branches.length > 1 ? (
          <div className="grid gap-1">
            <Label htmlFor={`${id}-branch`}>Branch</Label>
            <SelectField id={`${id}-branch`} className="h-11" value={branchId} disabled={pending} onValueChange={chosen => set({ branchId: chosen })}
              options={[{ value: "", label: "Choose a branch" }, ...branches.map(item => ({ value: item.branchId, label: `${item.name} · ${formatMoney(item.balance)}` }))]}
            />
          </div>
        ) : null}
        {branch ? (
          <p className="text-sm text-muted-foreground">
            {formatMoney(branch.balance)} {held} at {branch.name}{draft.change === "remove" ? ` · ${formatMoney(branch.removable)} added by adjustments can be removed` : ""}
          </p>
        ) : null}
        {options.partial || branch?.partial ? (
          <p role="note" className="text-xs text-amber-900 dark:text-amber-200">Not every credit account could be read, so a balance shown here may be low.</p>
        ) : null}
        <div className="grid gap-1">
          <Label htmlFor={`${id}-amount`}>Amount (฿)</Label>
          <Input id={`${id}-amount`} inputMode="decimal" autoComplete="off" className="h-11" value={draft.amount} disabled={pending} onChange={(event) => set({ amount: event.target.value })} />
        </div>
        <div className="grid gap-1">
          <Label htmlFor={`${id}-reason`}>Reason</Label>
          <SelectField id={`${id}-reason`} className="h-11" value={draft.reason} disabled={pending} onValueChange={chosen => set({ reason: chosen })}
            options={[{ value: "", label: "Choose a reason" }, ...CREDIT_REASONS.map(reason => ({ value: reason.code, label: reason.label }))]}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor={`${id}-note`}>Description</Label>
          <Textarea id={`${id}-note`} rows={2} maxLength={500} value={draft.note} disabled={pending} onChange={(event) => set({ note: event.target.value })} />
          <p className="text-xs text-muted-foreground">Kept in the credit&apos;s history.</p>
        </div>
      </>}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" className={TOUCH} disabled={pending} onClick={onCancel}>Cancel</Button>
        <Button type="submit" className={TOUCH} disabled={pending || options === undefined}>{pending ? "Saving…" : draft.change === "add" ? "Add credit" : "Remove credit"}</Button>
      </div>
    </form>
  );
}
