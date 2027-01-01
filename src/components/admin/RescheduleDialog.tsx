import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { appointmentRevision, movedWindow, serviceMinutes, turnaroundMinutes } from "convex/shared/appointmentWindow";
import { appointmentAddOnsMinutes } from "convex/shared/serviceAddOns";
import { useRef, useState } from "react";
import { ChangeConfirmDialog } from "@/components/admin/ChangeConfirmDialog";
import { CommissionMove } from "@/components/checkout/CommissionMove";
import { StaffPicker } from "@/components/admin/StaffPicker";
import { railTime, ShiftHoursLink } from "@/components/admin/AppointmentTimeSection";
import { useFreedTime } from "@/components/admin/waiting/freed";
import { NextOpenTime } from "@/components/admin/NextOpenTime";
import { VisitNews } from "@/components/admin/guest-news";
import { DayRail } from "@/components/ui/day-rail";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { moveProposal, scheduleRows, type ScheduleProposal } from "@/lib/schedule-changes";
import {
  appointmentGuestLabel,
  useNow,
} from "@/lib/staff-bookings";
import { resortDateTime, resortMidnight, resortTodayIso, resortTime24 } from "convex/shared/time";
import { errorText } from "@/shared/format/errors";
import { staffTime } from "@/shared/format/dates";

type Appointment = Doc<"appointments">;

/**
 * Date, time and qualified staff for an upcoming booked appointment, with the before → after
 * comparison. Opened from the details panel or by a calendar drag (`initial`). The length,
 * turnaround and price stay as booked. With `onFailed`, a failed save closes the dialog
 * (so the calendar shows the saved position again) and reports why.
 */
export function RescheduleDialog({
  appointment,
  serviceName,
  staffById,
  initial,
  onClose,
  onFailed,
}: {
  appointment: Appointment;
  serviceName: string;
  staffById: ReadonlyMap<string, Doc<"staff">>;
  initial?: ScheduleProposal;
  onClose: () => void;
  onFailed?: (message: string) => void;
}) {
  const reschedule = useMutation(api.services.commands.rescheduleAppointment.rescheduleAppointment), freed = useFreedTime();
  // The comparison and the stale check use the appointment as it was when this opened.
  const [original] = useState(appointment);
  const [staffId, setStaffId] = useState<Id<"staff">>(initial?.staffId ?? original.staffId);
  const [start, setStart] = useState(initial?.start ?? original.start);
  const [date, setDate] = useState(resortTodayIso(start));
  const now = useNow();
  const today = resortTodayIso(now);
  const length = original.blockedUntil - original.start;
  // Already over when this opened (or dragged there): it is a record of what happened.
  const [recordPast, setRecordPast] = useState(() => (initial?.start ?? original.start) + length <= Date.now());
  const past = date < today || recordPast;
  const options = useQuery(api.services.admin.rescheduleOptions, { appointmentId: original._id, date, ...(past && date === today ? { past: true } : {}) });
  const day = useQuery(api.services.admin.dayForMove, { appointmentId: original._id, staffId, date }), minute = (at: number) => Math.round((at - resortMidnight(date)) / 60_000);

  const staffName = (id: Id<"staff">) => staffById.get(id)?.name ?? options?.staff.find((s) => s._id === id)?.name ?? "Staff";
  const staffChoices = options?.staff ?? [];
  // Open starts per person on the selected day, shown beside names (zero included) so staff can compare without opening Time.
  const openCount = (id: Id<"staff">) => (options?.slots ?? []).filter((slot) => slot.staffIds.includes(id)).length;
  const times = (options?.slots ?? []).filter((slot) => slot.staffIds.includes(staffId)).map((slot) => slot.start);
  const historical = past && start + length <= now;
  const open = historical || times.includes(start);
  const proposal = moveProposal(original, { start, staffId });
  const after = movedWindow(original, start);
  // The booked time keeps its chip on its own day and person, so picking another time never reflows the grid.
  const booked = staffId === original.staffId && date === resortTodayIso(original.start) ? [original.start] : [];
  const chips = [...new Set([...times, ...booked, ...(open ? [] : [start])])].filter((time) => past || time >= now || booked.includes(time) || times.includes(time)).sort((a, b) => a - b);
  /** No other time for this person that day: offer the next one instead of trying dates one by one. */
  const full = !historical && date >= today && options !== undefined && times.every((time) => booked.includes(time)) && staffChoices.some((s) => s._id === staffId);
  /** Once the times load, brings the selected chip into view inside the chip grid, without moving the dialog. */
  const revealed = useRef(false);
  const revealSelected = (grid: HTMLDivElement | null) => {
    const chip = grid?.querySelector<HTMLElement>("[data-selected]");
    if (!grid || revealed.current) return;
    revealed.current = true;
    if (chip && chip.offsetTop + chip.offsetHeight > grid.clientHeight) grid.scrollTop = chip.offsetTop - grid.clientHeight / 2;
  };

  const [reason, setReason] = useState("");
  const [tell, setTell] = useState(true);
  const review = useQuery(api.services.admin.previewAppointmentTime, { appointmentId: original._id, serviceId: original.serviceId, staffId, start });
  const problem = review?.problem ?? (options === undefined
        ? null
        : !staffChoices.some((s) => s._id === staffId)
          ? `${staffName(staffId)} doesn't perform ${serviceName}.`
          : !proposal
            ? null
            : !open && !past && start < now && start !== original.start
              ? `${staffTime(start)} has passed. Pick a later time, or record past work.`
              : !open
              ? `${staffName(staffId)} isn't free at ${staffTime(start)} for the full service and turnaround. Pick an open time.`
              : null);

  function changeDate(next: string) {
    if (!next) return;
    setDate(next);
    // Keep the time of day on the new date.
    setStart(resortDateTime(next, resortTime24(start)));
  }

  async function confirm() {
    if (!proposal) return false;
    try {
      await reschedule({ appointmentId: original._id, expectedRevision: appointmentRevision(original), ...proposal, historicalReason: reason.trim() || undefined, ...(tell ? {} : { tellGuest: false }) });
      freed([{ staffId: original.staffId, from: original.start, to: original.blockedUntil }]);
    } catch (err) {
      if (!onFailed) throw err;
      onFailed(errorText(err, "Could not reschedule the appointment."));
    }
  }

  return (
    <ChangeConfirmDialog
      title={`Reschedule ${appointmentGuestLabel(original)} — ${serviceName}?`}
      description="Length, price and payment stay as booked."
      rows={scheduleRows({ ...original, staffName: staffName(original.staffId) }, { ...after, staffName: staffName(staffId) })}
      confirmLabel="Confirm reschedule"
      confirmDisabled={!proposal || options === undefined || review === undefined || problem !== null || Boolean(review.needsReason && !reason.trim())}
      onConfirm={confirm}
      onClose={onClose}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-2">
          <Label htmlFor="rs-date">Date</Label>
          <DatePicker id="rs-date" value={date} onValueChange={changeDate} required />
        </div>
        <div className="grid gap-2 sm:col-span-2">
          <span id="rs-staff-label" className="text-sm font-medium leading-none">Staff</span>
          <StaffPicker
            id="rs-staff"
            labelledBy="rs-staff-label"
            value={staffId}
            onValueChange={(value) => setStaffId(value as Id<"staff">)}
            options={(staffChoices.some((s) => s._id === staffId) ? staffChoices : [...staffChoices, { _id: staffId, name: staffName(staffId) }]).map((person) => ({
              value: person._id,
              label: person.name,
              // Open starts that day, zero included, so people can be compared without opening Time.
              note: options === undefined || historical ? undefined : `${openCount(person._id)} open`,
              staff: staffById.get(person._id) ?? { name: person.name, color: "#64748b" },
            }))}
          />
        </div>
      </div>
      {day === undefined ? <Skeleton className="h-28" /> : day && (
        <DayRail
          headerLabel={`${staffName(staffId)}’s day`}
          workHoursLabel={`Works ${railTime(date, day.workStartMin)}–${railTime(date, day.workEndMin)}`}
          {...day}
          selectedStartMin={minute(start)}
          movedFrom={proposal && booked.length ? { startMin: minute(original.start), endMin: minute(original.blockedUntil) } : null}
          serviceDurationMin={serviceMinutes(original)}
          addOnsDurationMin={appointmentAddOnsMinutes(original)}
          turnaroundMin={turnaroundMinutes(original)}
          hasClash={problem !== null && proposal !== null}
          clashReason={problem ?? undefined}
          serviceLabel={serviceName}
        />
      )}
      {historical ? (
        <div className="grid gap-2">
          <Label htmlFor="rs-time">Time</Label>
          <Input id="rs-time" type="time" step={60} className="w-32 tabular-nums" value={resortTime24(start)} onChange={event => { if (event.target.value) setStart(resortDateTime(date, event.target.value)); }} />
        </div>
      ) : (
        // Open times as one-tap chips, like New appointment; a dragged time that isn't open stays selected and is flagged.
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-medium">Time</legend>
          {options === undefined ? (
            <div role="status" aria-label="Finding open times" className="grid grid-cols-4 gap-1.5 sm:grid-cols-6">
              {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-9" />)}
            </div>
          ) : chips.length === 0 ? (
            full ? null : <p className="text-sm text-muted-foreground">No open times on this day.</p>
          ) : (
            <div ref={revealSelected} className="relative grid max-h-48 grid-cols-4 gap-1.5 overflow-y-auto p-0.5 sm:grid-cols-6">
              {chips.map((time) => {
                const active = time === start;
                // The booked time itself is never flagged; a moved time that isn't open is.
                const closed = active && !open && proposal !== null;
                return (
                  <Button
                    key={time}
                    type="button"
                    size="sm"
                    variant={active ? "default" : "outline"}
                    aria-pressed={active}
                    data-selected={active || undefined}
                    className={cn("px-0 tabular-nums", closed && "ring-2 ring-destructive ring-offset-1")}
                    onClick={() => setStart(time)}
                  >
                    {staffTime(time)}
                    {closed ? <span className="sr-only"> (not open)</span> : null}
                  </Button>
                );
              })}
            </div>
          )}
          {full ? (
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <p className="w-full">{chips.length ? "No other open times on this day." : "No open times on this day."}</p>
              <NextOpenTime
                args={{ serviceId: original.serviceId, appointmentId: original._id, afterDate: date, staffId }}
                onChoose={(slot) => { setDate(slot.date); setStart(slot.start); }}
              />
            </div>
          ) : null}
        </fieldset>
      )}
      {date === today ? (
        <Button type="button" variant={recordPast ? "secondary" : "ghost"} size="sm" className="h-11 justify-self-start" aria-pressed={recordPast} onClick={() => setRecordPast(!recordPast)}>
          Record past work
        </Button>
      ) : null}
      <CommissionMove appointment={original} staffId={staffId} nameOf={staffName} />
      {review?.warnings.map(warning => <p key={warning} className="text-sm text-muted-foreground">{warning}</p>)}
      {review?.needsReason ? <div className="grid gap-2"><Label htmlFor="rs-reason">Reason for the historical overlap</Label><Input id="rs-reason" required maxLength={500} value={reason} onChange={event => setReason(event.target.value)} /></div> : null}
      {problem ? <p className="text-sm text-destructive">{problem}</p> : null}
      {review && "shiftDay" in review && review.shiftDay ? <ShiftHoursLink name={staffName(staffId)} staffId={staffId} date={review.shiftDay} /> : null}
      {!proposal && !problem ? <p className="text-sm text-muted-foreground">Choose a different date, time or staff member.</p> : null}
      {proposal ? <VisitNews appointmentId={original._id} start={start} staffId={staffId} tell={tell} onTell={setTell} off={<p className="text-sm text-muted-foreground">The guest isn&apos;t notified automatically.</p>} /> : null}
    </ChangeConfirmDialog>
  );
}
