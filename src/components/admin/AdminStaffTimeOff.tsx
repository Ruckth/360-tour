import { Disclosure } from "@/components/ui/disclosure";
import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { CircleAlert, CircleCheck } from "lucide-react";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { StaffAvatar } from "@/components/admin/StaffAvatar";
import { TONES } from "@/components/admin/status-tones";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DatePicker } from "@/components/ui/date-picker";
import { TimePicker } from "@/components/ui/time-picker";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { useNow } from "@/lib/staff-bookings";
import { timeOffRange, timeOffRangeProblem, type TimeOffInput } from "convex/shared/timeOff";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { resortTodayIso } from "convex/shared/time";
import { errorText } from "@/shared/format/errors";
import { staffDate, staffTime } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import Link from "@/platform/link";
import { staffCalendarHref } from "@/lib/staff-links";

const PRESETS = ["Leave", "Sick", "Training"] as const;
type TimeOffResults = FunctionReturnType<typeof api.services.commands.addTimeOff.addTimeOff>;

function Field({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  );
}

export function readTimeOff(form: FormData): TimeOffInput & { label: string } {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  return {
    from: text("offFrom"),
    to: text("offTo"),
    startTime: text("offStartTime"),
    endTime: text("offEndTime"),
    label: text("offLabel"),
  };
}

/**
 * Dates plus optional times and a label preset; blank times mean whole days. Read back with `readTimeOff`.
 * Past dates are allowed on purpose: staff record yesterday's sick day after the fact.
 */
export function TimeOffFields({
  idPrefix,
  defaults,
  required,
  onTyped,
}: {
  idPrefix: string;
  defaults?: Partial<TimeOffInput> & { label?: string };
  required?: boolean;
  /** Says whether anything differs from what the fields opened with. */
  onTyped?: (typed: boolean) => void;
}) {
  const initial = defaults?.label ?? PRESETS[0];
  const [preset, setPreset] = useState<string>(PRESETS.includes(initial as (typeof PRESETS)[number]) ? initial : "Custom");
  const [opened] = useState(() => ({
    from: defaults?.from ?? "", startTime: defaults?.startTime ?? "", to: defaults?.to ?? "", endTime: defaults?.endTime ?? "",
    preset, custom: preset === "Custom" ? initial : "",
  }));
  const values = useRef(opened);
  const change = (patch: Partial<typeof opened>) => {
    values.current = { ...values.current, ...patch };
    onTyped?.((Object.keys(opened) as (keyof typeof opened)[]).some((key) => values.current[key] !== opened[key]));
  };
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="From" htmlFor={`${idPrefix}-from`}>
          <DatePicker id={`${idPrefix}-from`} name="offFrom" clearable defaultValue={defaults?.from} required={required} onValueChange={(from) => change({ from })} />
        </Field>
        <Field label="Start time (optional)" htmlFor={`${idPrefix}-start`}>
          <TimePicker id={`${idPrefix}-start`} label="Start time" name="offStartTime" minuteStep={15} allowEmpty defaultValue={defaults?.startTime} onValueChange={(startTime) => change({ startTime })} />
        </Field>
        <Field label="To" htmlFor={`${idPrefix}-to`}>
          <DatePicker id={`${idPrefix}-to`} name="offTo" clearable defaultValue={defaults?.to} onValueChange={(to) => change({ to })} />
        </Field>
        <Field label="End time (optional)" htmlFor={`${idPrefix}-end`}>
          <TimePicker id={`${idPrefix}-end`} label="End time" name="offEndTime" minuteStep={15} allowEmpty defaultValue={defaults?.endTime} onValueChange={(endTime) => change({ endTime })} />
        </Field>
      </div>
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-sm font-medium">Label</legend>
        <div className="flex flex-wrap gap-1.5">
          {[...PRESETS, "Custom"].map((option) => (
            <Button
              key={option}
              type="button"
              size="sm"
              variant={preset === option ? "default" : "outline"}
              aria-pressed={preset === option}
              onClick={() => { setPreset(option); change({ preset: option }); }}
            >
              {option}
            </Button>
          ))}
        </div>
        {preset === "Custom" ? (
          <Input
            name="offLabel"
            aria-label="Custom label"
            placeholder="Doctor, family event…"
            defaultValue={PRESETS.includes(initial as (typeof PRESETS)[number]) ? "" : initial}
            onChange={(event) => change({ custom: event.target.value })}
            required={required}
          />
        ) : (
          <input type="hidden" name="offLabel" value={preset} />
        )}
      </fieldset>
      <p className="text-xs text-muted-foreground">Leave the times blank for whole days. Resort time (Bangkok).</p>
    </>
  );
}

/** One line per blocked person, e.g. "2 booked appointments in the way: Mon, Sep 28 10:00 AM, …". */
export function conflictText(conflicts: TimeOffResults[number]["conflicts"]) {
  const times = conflicts.slice(0, 3).map((c) => `${staffDate(c.start, { weekday: true })} ${staffTime(c.start)}`);
  const more = conflicts.length > 3 ? `, +${conflicts.length - 3} more` : "";
  const count = conflicts.length === 1 ? "1 booked appointment" : `${conflicts.length} booked appointments`;
  return `${count} in the way: ${times.join(", ")}${more}. Reassign or cancel them first.`;
}

/** Every returned conflict opens its appointment in the calendar; past the first three the rest stay under a disclosure. */
export function TimeOffConflictLinks({ staffId, conflicts, onOpen }: { staffId: Id<"staff">; conflicts: TimeOffResults[number]["conflicts"]; onOpen?: () => void }) {
  const link = (c: TimeOffResults[number]["conflicts"][number]) => (
    <li key={c.appointmentId}>
      <Link className="underline underline-offset-2" onClick={(event) => {
        if (!event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) onOpen?.();
      }} href={staffCalendarHref({ date: resortTodayIso(c.start), staffId, appointmentId: c.appointmentId })}>
        {staffDate(c.start, { weekday: true })} {staffTime(c.start)}
      </Link>
    </li>
  );
  return (
    <div className="grid gap-1 text-xs">
      <p className="text-destructive">{conflicts.length === 1 ? "1 booked appointment" : `${conflicts.length} booked appointments`} in the way. Reassign or cancel them first:</p>
      <ul className="flex flex-wrap gap-x-3 gap-y-1">{conflicts.slice(0, 3).map(link)}</ul>
      {conflicts.length > 3 ? (
        <Disclosure label={`Show ${conflicts.length - 3} more`}>
          <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1">{conflicts.slice(3).map(link)}</ul>
        </Disclosure>
      ) : null}
    </div>
  );
}

/** Same time off for several people at once; anyone with bookings in the way is skipped and listed. */
export function BulkTimeOffDialog({ staff, onClose }: { staff: Doc<"staff">[]; onClose: () => void }) {
  const addTimeOff = useMutation(api.services.commands.addTimeOff.addTimeOff);
  const [selected, setSelected] = useState<Set<Id<"staff">>>(() => new Set());
  const [results, setResults] = useState<TimeOffResults | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const today = resortTodayIso(useNow());
  const [typed, setTyped] = useState(false);
  const { confirmDiscard } = useUnsavedGuard(!results && (selected.size > 0 || typed));
  const close = async () => { if (!saving && await confirmDiscard()) onClose(); };
  const allSelected = staff.length > 0 && selected.size === staff.length;

  function toggle(id: Id<"staff">, on: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const input = readTimeOff(new FormData(event.currentTarget));
    const range = timeOffRange(input);
    const problem = timeOffRangeProblem(range);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError("");
    try {
      setResults(await addTimeOff({ staffIds: [...selected], ...range, label: input.label || "Leave" }));
    } catch (err) {
      setError(errorText(err, "Could not add time off."));
    } finally {
      setSaving(false);
    }
  }

  const saved = results?.filter((r) => r.timeOffId).length ?? 0;

  return (
    <Dialog open onOpenChange={(open) => !open && void close()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add time off</DialogTitle>
          <DialogDescription>
            {results
              ? `Saved for ${saved} of ${results.length}. People with booked appointments in the way were skipped.`
              : "Pick everyone who's off. Anyone with booked appointments in the way is skipped and listed."}
          </DialogDescription>
        </DialogHeader>
        {results ? (
          <div className="grid gap-4">
            <ul className="divide-y divide-border rounded-lg border border-border">
              {results.map((result) => {
                const person = staff.find((s) => s._id === result.staffId);
                return (
                  <li key={result.staffId} className="flex items-start gap-3 px-3 py-2.5">
                    {person ? <StaffAvatar staff={person} className="size-7" /> : null}
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">{result.name}</p>
                      {result.timeOffId ? (
                        <p className="text-xs text-muted-foreground">Time off saved.</p>
                      ) : (
                        <TimeOffConflictLinks staffId={result.staffId} conflicts={result.conflicts} onOpen={onClose} />
                      )}
                    </div>
                    {result.timeOffId ? (
                      <CircleCheck aria-label="Saved" className={cn("size-4 shrink-0", TONES.success.text)} />
                    ) : (
                      <CircleAlert aria-label="Not saved" className="size-4 shrink-0 text-destructive" />
                    )}
                  </li>
                );
              })}
            </ul>
            <DialogFooter>
              <Button type="button" onClick={onClose}>
                Done
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={submit} className="grid gap-4">
            <div role="group" aria-labelledby="bulk-off-staff" className="grid gap-1">
              <div className="mb-1 flex items-center justify-between">
                <span id="bulk-off-staff" className="text-sm font-medium">
                  Staff
                </span>
                <label className="flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-foreground"
                    checked={allSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = selected.size > 0 && !allSelected;
                    }}
                    onChange={(event) => setSelected(event.target.checked ? new Set(staff.map((s) => s._id)) : new Set())}
                  />
                  Select all
                </label>
              </div>
              <div className="grid max-h-56 gap-1 overflow-y-auto sm:grid-cols-2">
                {staff.map((person) => (
                  <label key={person._id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted">
                    <input
                      type="checkbox"
                      className="size-4 accent-foreground"
                      checked={selected.has(person._id)}
                      onChange={(event) => toggle(person._id, event.target.checked)}
                    />
                    <StaffAvatar staff={person} className="size-6" />
                    <span className="truncate">{person.name}</span>
                  </label>
                ))}
              </div>
            </div>
            <TimeOffFields idPrefix="bulk-off" defaults={{ from: today }} required onTyped={setTyped} />
            {selected.size === 0 ? <p className="text-sm text-muted-foreground">Pick at least one person.</p> : null}
            {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => void close()}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving || selected.size === 0}>
                {saving ? <Spinner className="text-current" /> : null}
                {selected.size > 1 ? `Add for ${selected.size} people` : "Add time off"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
