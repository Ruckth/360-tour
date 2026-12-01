"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useId, useState, type FormEvent } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { formatMoney } from "@/components/admin/labels";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "@/lib/staff-bookings";
import { parseMoneyInput } from "@/lib/money-input";
import { cn } from "@/lib/utils";
import { TOUCH } from "./customer-ui";

/** Why credit was adjusted: Checkout's edit reasons that fit credit, in plain words. */
export const CREDIT_REASONS = [
  { code: "serviceRecovery", label: "Service recovery" },
  { code: "guestRequest", label: "Guest request" },
  { code: "staffMistake", label: "Staff mistake" },
  { code: "other", label: "Other" },
] as const;

type Change = "add" | "remove";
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

const SELECT = "h-11 min-w-0 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50";

/**
 * Add or remove credit with a reason (a manager's adjustment, audited). Removing takes only credit
 * added by adjustments; bought credit leaves through a refund of its top-up at Checkout. A retry of the same
 * request (same key) replays the first result.
 */
export function CreditAdjustForm({ customerId, onCancel, onSaved }: { customerId: Id<"customers">; onCancel: () => void; onSaved: (message: string) => void }) {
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
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Adjust credit</DialogTitle>
        <DialogDescription>
          {options?.usable ? "Credit is held at one branch and spent there at Checkout. It never expires."
            : "Recorded credit. It can't be used at Checkout yet. It's held at one branch and never expires."}
        </DialogDescription>
      </DialogHeader>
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
            <select id={`${id}-branch`} className={SELECT} value={branchId} disabled={pending} onChange={(event) => set({ branchId: event.target.value })}>
              <option value="">Choose a branch</option>
              {branches.map((item) => <option key={item.branchId} value={item.branchId}>{item.name} · {formatMoney(item.balance)}</option>)}
            </select>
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
          <select id={`${id}-reason`} className={SELECT} value={draft.reason} disabled={pending} onChange={(event) => set({ reason: event.target.value })}>
            <option value="">Choose a reason</option>
            {CREDIT_REASONS.map((reason) => <option key={reason.code} value={reason.code}>{reason.label}</option>)}
          </select>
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
