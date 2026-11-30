"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { daysInMonth, isMonthDay, monthDay, monthDayLabel } from "convex/shared/customerConsent";
import { useId, useRef, useState, type FormEvent } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { errorText } from "@/lib/staff-bookings";
import { cn } from "@/lib/utils";

/** Birthday and anniversary as stored (`MM-DD`) or null. */
export type Occasions = { birthday: string | null; anniversary: string | null };
/** The form's draft: month and day picked separately ("" while not chosen). */
export type OccasionDraft = Record<keyof Occasions, { month: string; day: string }>;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const FIELDS = [{ key: "birthday", label: "Birthday" }, { key: "anniversary", label: "Anniversary" }] as const;

const part = (value: string | null) => (value && isMonthDay(value) ? { month: String(Number(value.slice(0, 2))), day: String(Number(value.slice(3))) } : { month: "", day: "" });
export const occasionDraft = (occasions: Occasions | null | undefined): OccasionDraft => ({ birthday: part(occasions?.birthday ?? null), anniversary: part(occasions?.anniversary ?? null) });

/** The stored values, or a problem when only a month or only a day is chosen. */
export function readOccasions(draft: OccasionDraft): { value: Occasions; problem: null } | { value: null; problem: string } {
  const value: Occasions = { birthday: null, anniversary: null };
  for (const { key, label } of FIELDS) {
    const { month, day } = draft[key];
    if (!month && !day) continue;
    if (!month || !day) return { value: null, problem: `${label}: choose both a month and a day, or neither.` };
    const stored = monthDay(Number(month), Number(day));
    if (!isMonthDay(stored)) return { value: null, problem: `${label}: choose a day that exists in that month.` };
    value[key] = stored;
  }
  return { value, problem: null };
}

/** "Birthday 5 Jan · Anniversary 12 Jun", or null when neither is known. */
export function occasionsText(occasions: Occasions | null | undefined) {
  if (!occasions) return null;
  const parts = FIELDS.flatMap(({ key, label }) => (occasions[key] ? [`${label} ${monthDayLabel(occasions[key]!)}`] : []));
  return parts.length ? parts.join(" · ") : null;
}

const SELECT = "h-11 min-w-0 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50";

/** Birthday and anniversary in the Edit dialog: a month and a day each, never a year. */
export function OccasionFields({ value, onChange, disabled }: { value: OccasionDraft; onChange: (next: OccasionDraft) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <fieldset className="grid gap-3" aria-describedby={`${id}-hint`}>
      <legend className="text-sm font-medium">Occasions (optional)</legend>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">Month and day only. We never ask for the year.</p>
      {FIELDS.map(({ key, label }) => {
        const { month, day } = value[key];
        const days = month ? daysInMonth(Number(month)) : 31;
        const set = (next: Partial<{ month: string; day: string }>) => {
          const merged = { month, day, ...next };
          // A day the new month doesn't have (31 Apr) is cleared rather than kept.
          if (merged.month && merged.day && Number(merged.day) > daysInMonth(Number(merged.month))) merged.day = "";
          onChange({ ...value, [key]: merged });
        };
        return (
          <div key={key} className="grid gap-1">
            <span id={`${id}-${key}`} className="text-sm">{label}</span>
            <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-2">
              <Label htmlFor={`${id}-${key}-month`} className="sr-only">{label} month</Label>
              <select id={`${id}-${key}-month`} aria-describedby={`${id}-${key}`} className={SELECT} value={month} disabled={disabled} onChange={(event) => set({ month: event.target.value })}>
                <option value="">Month</option>
                {MONTHS.map((name, index) => <option key={name} value={String(index + 1)}>{name}</option>)}
              </select>
              <Label htmlFor={`${id}-${key}-day`} className="sr-only">{label} day</Label>
              <select id={`${id}-${key}-day`} aria-describedby={`${id}-${key}`} className={SELECT} value={day} disabled={disabled} onChange={(event) => set({ day: event.target.value })}>
                <option value="">Day</option>
                {Array.from({ length: days }, (_, index) => String(index + 1)).map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </div>
          </div>
        );
      })}
    </fieldset>
  );
}

/**
 * The profile's Occasions: birthday and anniversary, with their own Edit (not the profile's), saved
 * against the revision the form opened on, so two edits never overwrite each other.
 */
export function OccasionsCard({ customerId, canEdit, className, onSaved }: { customerId: Id<"customers">; canEdit: boolean; className?: string; onSaved: (message: string) => void }) {
  const occasions = useQuery(api.pos.customerConsent.customerOccasions, { customerId });
  const headingId = useId();
  const [editing, setEditing] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const text = occasionsText(occasions);
  return (
    <section aria-labelledby={headingId} className={cn("grid content-start gap-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={headingId} className="text-lg font-semibold">Occasions</h3>
        {canEdit && occasions ? <Button ref={editButton} variant="outline" onClick={() => setEditing(true)}>Edit occasions</Button> : null}
      </div>
      {occasions === undefined ? <SkeletonRows label="Loading occasions" rows={1} /> : <p className={cn("text-sm", !text && "text-muted-foreground")}>{text ?? "No birthday or anniversary yet."}</p>}
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogContent onCloseAutoFocus={(event) => { event.preventDefault(); editButton.current?.focus(); }}>
          {editing && occasions ? <OccasionsForm customerId={customerId} saved={occasions} onCancel={() => setEditing(false)} onSaved={(message) => { setEditing(false); onSaved(message); }} /> : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}

/** Edit occasions: opened on the saved values and their revision; a change made meanwhile is refused, not overwritten. */
export function OccasionsForm({ customerId, saved, onCancel, onSaved }: {
  customerId: Id<"customers">; saved: Occasions & { revision: number }; onCancel: () => void; onSaved: (message: string) => void;
}) {
  const save = useMutation(api.pos.customerConsent.setOccasions);
  // The revision this form opened on, kept while the saved values change underneath it.
  const [opened] = useState(saved.revision);
  const [draft, setDraft] = useState(() => occasionDraft(saved));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    const read = readOccasions(draft);
    if (read.problem !== null) return setError(read.problem);
    setPending(true);
    setError("");
    try {
      await save({ customerId, expectedRevision: opened, ...read.value });
      onSaved("Occasions saved.");
    } catch (err) {
      setError(errorText(err, "Couldn't save the occasions. Try again."));
    } finally {
      setPending(false);
    }
  }
  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Edit occasions</DialogTitle>
        <DialogDescription>Staff can prepare a greeting 14 days before, for guests who agreed to marketing.</DialogDescription>
      </DialogHeader>
      <OccasionFields value={draft} onChange={setDraft} disabled={pending} />
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save occasions"}</Button>
      </div>
    </form>
  );
}
