import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc } from "convex/_generated/dataModel";
import {
  TURNAROUND_STEP_MIN,
  appointmentRevision,
  turnaroundMinutes,
  turnaroundProblem,
  withTurnaround,
} from "convex/shared/appointmentWindow";
import { blocksTime } from "convex/shared/schedule";
import { resortTodayIso } from "convex/shared/time";
import { useState } from "react";
import { ChangeConfirmDialog } from "@/components/admin/ChangeConfirmDialog";
import { HATCH } from "@/components/admin/PaidBar";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { appointmentGuestLabel } from "@/lib/staff-bookings";
import { endTime, timeRange } from "@/lib/schedule-changes";
import { staffTime } from "@/shared/format/dates";
import { cn } from "@/lib/utils";

const MINUTE = 60_000;
/** How far past the turnaround the picture reaches; a later booking is only said in words. */
const DRAWN_AHEAD = 120 * MINUTE;

/** The next visit of the same person, out of what the calendar has loaded. */
function nextBooking(of: Doc<"appointments">, all: readonly Doc<"appointments">[]) {
  return all
    .filter((other) => other._id !== of._id && other.staffId === of.staffId && blocksTime(other) && other.start >= of.end && other.start - of.end < 24 * 60 * MINUTE)
    .sort((a, b) => a.start - b.start)[0];
}

/** The service, the turnaround that grows with the minutes, and the next booking, on one line of time. */
function Timeline({ appointment, after, next }: { appointment: Doc<"appointments">; after: number; next?: Doc<"appointments"> }) {
  const { start, end, blockedUntil } = appointment;
  // The scale holds still while the minutes are typed, so the turnaround is seen to grow.
  const limit = Math.max(blockedUntil, end) + DRAWN_AHEAD;
  const drawn = next && next.start < limit ? next : undefined;
  const to = Math.max(after, drawn ? Math.min(drawn.end, drawn.start + 30 * MINUTE) : blockedUntil + 45 * MINUTE);
  const at = (from: number, until: number) => ({ left: `${((from - start) / (to - start)) * 100}%`, width: `${((Math.min(until, to) - from) / (to - start)) * 100}%` });
  const overlap = drawn && after > drawn.start;
  const key = "size-3 shrink-0 rounded-sm";
  return (
    <div className="grid gap-2">
      <div aria-hidden className="relative h-5 border-b border-border">
        <span data-segment="service" className="absolute inset-y-0 rounded-s-sm bg-foreground/70" style={at(start, end)} />
        {after > end ? <span data-segment="turnaround" className={cn("absolute inset-y-0 border-y border-e border-muted-foreground", HATCH)} style={at(end, after)} /> : null}
        {drawn ? <span data-segment="next" className="absolute inset-y-0 rounded-sm border border-muted-foreground bg-muted" style={at(drawn.start, drawn.end)} /> : null}
        {overlap ? <span data-segment="overlap" className="absolute inset-y-0 bg-destructive" style={at(drawn.start, after)} /> : null}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <li className="flex items-center gap-1.5"><span aria-hidden className={cn(key, "bg-foreground/70")} />Service {timeRange(start, end)}</li>
        <li className="flex items-center gap-1.5"><span aria-hidden className={cn(key, "border border-muted-foreground", HATCH)} />{after > end ? `Turnaround until ${endTime(start, after)}` : "No turnaround"}</li>
        <li className="flex items-center gap-1.5">
          <span aria-hidden className={cn(key, "border border-muted-foreground bg-muted")} />
          {/* The day after may not be loaded, so with nothing found only this day is spoken for. */}
          {next ? `Next: ${appointmentGuestLabel(next)} at ${staffTime(next.start)}${resortTodayIso(next.start) === resortTodayIso(start) ? "" : " the next day"}` : "Nothing booked after it that day"}
        </li>
      </ul>
    </div>
  );
}

const BLOCKER_LABELS = { appointment: "another appointment", time_off: "time off", off_shift: "a break or the end of the shift" } as const;

/** This appointment's cleanup/travel time after the service; it stays attached to the service end. */
export function TurnaroundDialog({
  appointment,
  serviceDefaultMin,
  initialMin,
  appointments = [],
  onClose,
}: {
  appointment: Doc<"appointments">;
  serviceDefaultMin?: number;
  /** From resizing the turnaround on the calendar. */
  initialMin?: number;
  /** What the calendar has loaded: the next booking is read from it. */
  appointments?: readonly Doc<"appointments">[];
  onClose: () => void;
}) {
  const update = useMutation(api.services.commands.updateAppointmentTurnaround.updateAppointmentTurnaround);
  const [original] = useState(appointment);
  const current = turnaroundMinutes(original);
  const [value, setValue] = useState(String(initialMin ?? current));
  const minutes = Number(value);
  // The 24-hour check covers the whole start–end span on purpose (later including add-on minutes); don't switch it to serviceMinutes.
  const problem = value.trim() === "" ? "Enter the turnaround in minutes." : turnaroundProblem(minutes, (original.end - original.start) / 60_000);
  const after = withTurnaround(original, problem ? current : minutes);
  // Only a longer turnaround can conflict; preview just the added interval before any write.
  const preview = useQuery(
    api.services.admin.previewAppointmentTurnaround,
    problem === null && minutes > current ? { appointmentId: original._id, turnaroundMin: minutes } : "skip",
  );
  const next = nextBooking(original, appointments);
  // Minutes the typed turnaround runs into the next booking.
  const into = next && !problem ? Math.round((after.blockedUntil - next.start) / MINUTE) : 0;
  const meets = next && into > 0 ? `Runs ${into} min into ${appointmentGuestLabel(next)}’s booking at ${staffTime(next.start)}.` : null;
  const fits = preview?.maxMin != null && preview.maxMin > current ? ` Up to ${preview.maxMin} min fits.` : " No longer turnaround fits.";
  const blocked = preview?.problem ?? (preview?.blocker
    ? `${meets && preview.blocker.kind === "appointment" ? meets : `Blocked from ${staffTime(preview.blocker.start)} by ${BLOCKER_LABELS[preview.blocker.kind]}.`}${fits}`
    : null);
  const checking = problem === null && minutes > current && preview === undefined;

  return (
    <ChangeConfirmDialog
      title={`Change turnaround for ${appointmentGuestLabel(original)}?`}
      description="This appointment only. The turnaround starts when the service ends and moves with it."
      rows={[
        { label: "Turnaround", before: `${current} min`, after: `${problem ? current : minutes} min` },
        { label: "Available again", before: endTime(original.start, original.blockedUntil), after: endTime(original.start, after.blockedUntil) },
      ]}
      footnote={
        <p>
          {serviceDefaultMin === undefined ? "" : `The service default (${serviceDefaultMin} min) stays as it is for new bookings. `}
          A longer turnaround is checked against the next booking, breaks, time off and the end of the shift.
        </p>
      }
      confirmLabel="Save turnaround"
      confirmDisabled={problem !== null || minutes === current || checking || blocked !== null}
      onConfirm={async () => {
        await update({ appointmentId: original._id, expectedRevision: appointmentRevision(original), turnaroundMin: minutes });
      }}
      onClose={onClose}
    >
      <div className="grid gap-2">
        <Label htmlFor="ta-minutes">Turnaround (minutes)</Label>
        <Input
          id="ta-minutes"
          type="number"
          inputMode="numeric"
          min={0}
          step={TURNAROUND_STEP_MIN}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          aria-describedby={problem || blocked ? "ta-problem" : undefined}
          className="max-w-32"
        />
        {problem ? <p id="ta-problem" className="text-sm text-destructive">{problem}</p> : null}
        {!problem && blocked ? <p id="ta-problem" role="alert" className="text-sm text-destructive">{blocked}</p> : null}
        {!problem && !blocked && meets ? <p role="alert" className="text-sm text-destructive">{meets}</p> : null}
        {checking ? <p role="status" className="text-sm text-muted-foreground">Checking the added time…</p> : null}
      </div>
      <Timeline appointment={original} after={after.blockedUntil} next={next} />
    </ChangeConfirmDialog>
  );
}
