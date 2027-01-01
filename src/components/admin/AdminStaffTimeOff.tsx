import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { CircleCheck } from "lucide-react";
import { lazy, Suspense, useRef, useState, type FormEvent, type ReactNode } from "react";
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
import { addDaysIso } from "convex/shared/dates";
import { cn } from "@/lib/utils";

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
              variant={preset === option ? "secondary" : "ghost"}
              className="aria-pressed:underline aria-pressed:underline-offset-4"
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

/** Who could take the bookings over: loads with the first time off that is saved over some. */
const CoverAfterOff = lazy(() => import("@/components/admin/cover/CoverAfterOff").then((module) => ({ default: module.CoverAfterOff })));
/** One list of bookings covers a month; the calendar goes on from there. */
const LIST_DAYS = 30;

export type SavedTimeOff = { key: string; people: TimeOffResults };
export type Person = Pick<Doc<"staff">, "_id" | "name" | "color" | "avatarUrl">;

/** Saves once: the same change goes out with the same key when it is sent again after a lost answer, and Undo takes it back by that key. */
function useSaveOnce<Args extends object>(send: (key: string, args: Args) => Promise<TimeOffResults>) {
  const attempt = useRef<{ what: string; key: string } | null>(null);
  return async (args: Args): Promise<SavedTimeOff> => {
    const what = JSON.stringify(args), key = attempt.current?.what === what ? attempt.current.key : crypto.randomUUID();
    attempt.current = { what, key };
    return { key, people: await send(key, args) };
  };
}

export function useSaveTimeOff() {
  const add = useMutation(api.services.commands.addTimeOff.addTimeOff);
  return useSaveOnce((key, args: { staffIds: Id<"staff">[]; start: number; end: number; label: string }) => add({ key, ...args }));
}

export function useChangeTimeOff() {
  const change = useMutation(api.services.commands.updateTimeOff.updateTimeOff);
  return useSaveOnce((key, args: Omit<FunctionArgs<typeof api.services.commands.updateTimeOff.updateTimeOff>, "key">) => change({ key, ...args } as FunctionArgs<typeof api.services.commands.updateTimeOff.updateTimeOff>));
}

/** What was saved, for the window it was saved in: who is off, and who needs somebody else then. */
export function TimeOffSaved({ saved: { key, people }, staff, onClose }: { saved: SavedTimeOff; staff: readonly Person[]; onClose: () => void }) {
  const booked = people.flatMap((one) => one.conflicts.map((row) => resortTodayIso(row.start))).sort();
  const nameOf = (id: string) => staff.find((one) => one._id === id)?.name ?? "Somebody";
  return (
    <div className="grid min-w-0 gap-3">
      <ul className="divide-y divide-border">
        {people.map((result) => {
          const person = staff.find((one) => one._id === result.staffId);
          return (
            <li key={result.staffId} className="flex items-center gap-3 py-2">
              {person ? <StaffAvatar staff={person} className="size-7" /> : null}
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{result.name}</p>
                <p className="text-xs text-muted-foreground">Time off saved.</p>
              </div>
              <CircleCheck aria-hidden className={cn("size-4 shrink-0", TONES.success.text)} />
            </li>
          );
        })}
      </ul>
      {booked.length ? (
        <Suspense fallback={<Spinner label="Looking who can take over" />}>
          <CoverAfterOff
            scope={{ from: booked[0], to: [booked[booked.length - 1], addDaysIso(booked[0], LIST_DAYS)].sort()[0], staffIds: people.flatMap((one) => one.conflicts.length ? [one.staffId] : []) }}
            offKey={key} several={people.length > 1} nameOf={nameOf} onUndone={onClose} onClose={onClose}
          />
        </Suspense>
      ) : <DialogFooter><Button type="button" onClick={onClose}>Done</Button></DialogFooter>}
    </div>
  );
}

/** Same time off for several people at once, saved over their bookings too; who needs somebody else then is given away right after, in here. */
export function BulkTimeOffDialog({ staff, initial, onClose }: { staff: readonly Person[]; /** Who and when it opens with. */ initial?: { staffIds: Id<"staff">[]; from?: string; to?: string }; onClose: () => void }) {
  const save = useSaveTimeOff();
  const [selected, setSelected] = useState<Set<Id<"staff">>>(() => new Set(initial?.staffIds));
  const [opened] = useState(selected), changed = selected.size !== opened.size || [...selected].some((id) => !opened.has(id));
  const [results, setResults] = useState<SavedTimeOff | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const today = resortTodayIso(useNow());
  const [typed, setTyped] = useState(false);
  const { confirmDiscard } = useUnsavedGuard(!results && (changed || typed));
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
      setResults(await save({ staffIds: [...selected], ...range, label: input.label || "Leave" }));
    } catch (err) {
      setError(errorText(err, "Could not add time off."));
    } finally {
      setSaving(false);
    }
  }

  const cover = results?.people.some((one) => one.conflicts.length);

  return (
    <Dialog open onOpenChange={(open) => !open && void close()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add time off</DialogTitle>
          <DialogDescription>
            {results
              ? cover ? "Saved. Nobody new can book them then. Those already booked keep their time until somebody takes over." : "Saved. Nobody can book them then."
              : "Pick everyone who's off. Bookings they have already are listed, to give to somebody else."}
          </DialogDescription>
        </DialogHeader>
        {results ? (
          <TimeOffSaved saved={results} staff={staff} onClose={onClose} />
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
            <TimeOffFields idPrefix="bulk-off" defaults={{ from: initial?.from ?? today, to: initial?.to }} required onTyped={setTyped} />
            {selected.size === 0 ? <p className="text-sm text-muted-foreground">Pick at least one person.</p> : null}
            {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => void close()}>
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
