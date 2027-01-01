import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { ChoiceButton } from "./ChoiceButton";
import { DayRail } from "@/components/ui/day-rail";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { resortMidnight, resortTime24, resortDateTime } from "convex/shared/time";
import { staffRosterHref } from "@/lib/staff-links";
import Link from "@/platform/link";

type Slot = { start: number };

/** What is being booked, as findOpenSlots got it: a length only for a service with several, add-ons only when ticked. */
export type BookingTerms = { serviceId: Id<"services">; durationMin?: number; addOnIds?: Id<"serviceAddOns">[] };

/** Where a shift that ends too early is changed: that day in the roster, in a new tab so the booking is kept. */
export function ShiftHoursLink({ name, staffId, date }: { name: string; staffId: Id<"staff">; date: string }) {
  return (
    <Link href={staffRosterHref({ date, staffId })} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center justify-self-start text-sm font-medium underline underline-offset-4">
      {name}’s hours that day (new tab)
    </Link>
  );
}

/** A minute of the day as the rail writes it: a day that ends at midnight ends at 24:00. */
export function railTime(date: string, minute: number) {
  return minute === 1440 ? "24:00" : resortTime24(resortMidnight(date) + minute * 60_000);
}

/**
 * New appointment's Time: the typed time for past work and "Other time…", else open times. With a chosen
 * therapist who works that date, their Day rail (bookings, the service, its add-on minutes and the turnaround
 * side by side, the times the add-ons don't fit struck); otherwise plain chips. A chosen time that no longer
 * fits says why and offers the ways out: the nearest time, another therapist at the same time, or (when only
 * the add-on minutes clash) the same time without them.
 */
export function AppointmentTimeSection({
  terms,
  date,
  staffId,
  serviceLabel,
  typedTime,
  entryStart,
  slots,
  openSlots,
  selectedSlot,
  start,
  closedStart,
  closedStartMessage,
  struck,
  assignedName,
  noOpenTimes,
  otherTimeChip,
  onChooseStart,
  onTypeTime,
  onOpenTimes,
  onOtherStaff,
  onDropAddOnMinutes,
  keepsSomeAddOns,
}: {
  /** Null until a service is chosen. */
  terms: BookingTerms | null;
  date: string;
  /** The chosen therapist; Auto has no Day rail. */
  staffId: Id<"staff"> | undefined;
  serviceLabel: string;
  typedTime: boolean;
  entryStart: number | null;
  /** Undefined while the open times load. */
  slots: readonly Slot[] | undefined;
  openSlots: readonly Slot[] | undefined;
  selectedSlot: Slot | undefined;
  start: number | null;
  /** The explicitly chosen time when it isn't open (any more), else null. */
  closedStart: number | null;
  closedStartMessage: string;
  /** The chosen time was struck when it was picked (not taken by someone else since). */
  struck: boolean;
  assignedName: string | undefined;
  noOpenTimes: ReactNode;
  otherTimeChip: ReactNode;
  onChooseStart: (start: number, struck: boolean) => void;
  onTypeTime: (start: number | null) => void;
  /** Back from the typed time to open times; none for an earlier day. */
  onOpenTimes: (() => void) | undefined;
  onOtherStaff: (staffId: Id<"staff">, start: number) => void;
  onDropAddOnMinutes: (start: number) => void;
  /** Some chosen add-ons add no minutes, so dropping the minutes keeps them. */
  keepsSomeAddOns: boolean;
}) {
  const wantsRail = Boolean(terms && staffId && !typedTime);
  const railQuery = useQuery(api.services.admin.openTimesRail, terms && staffId && !typedTime ? { ...terms, date, staffId } : "skip");
  const rail = railQuery?.working === true ? railQuery : null;
  // Plain chips never flash before the rail: a chosen therapist waits for both.
  const loading = slots === undefined || (wantsRail && railQuery === undefined);
  // The time the desk asked for and doesn't get: kept and closed, or swapped for an open one.
  const asked = closedStart ?? (start !== null && selectedSlot?.start !== start ? start : null);
  const clash = useQuery(api.services.admin.previewAppointmentTime, terms && staffId && asked !== null ? { ...terms, staffId, start: asked } : "skip");
  const fix = clash && "fix" in clash ? clash.fix : undefined;
  const pastShift = clash && "shiftDay" in clash && clash.shiftDay ? { problem: clash.problem ?? "", day: clash.shiftDay } : undefined;
  const problem = pastShift ? pastShift.problem
    : closedStart === null || !rail ? closedStartMessage
    : fix?.extraMin ? clash?.problem ?? ""
    : struck ? `${resortTime24(closedStart)} doesn't fit ${assignedName ?? "this therapist"}'s day. Pick another time.`
    : closedStartMessage;
  const notice = closedStart !== null ? problem : pastShift && !selectedSlot ? problem : "";
  const dayMinute = (instant: number) => Math.round((instant - resortMidnight(date)) / 60_000);

  const timeChip = (slot: Slot) => {
    const active = slot.start === selectedSlot?.start;
    return (
      <ChoiceButton
        key={slot.start}
        size="sm"
        chosen={active}
        className="px-0 whitespace-nowrap tabular-nums"
        onClick={() => onChooseStart(slot.start, false)}
      >
        {resortTime24(slot.start)}
      </ChoiceButton>
    );
  };

  return (
    <>
      {typedTime ? (
        <div className="grid gap-2">
          <Label htmlFor="na-actual-time">Time</Label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id="na-actual-time"
              type="time"
              step={60}
              className="w-32 tabular-nums"
              value={entryStart === null ? "" : resortTime24(entryStart)}
              onChange={event => onTypeTime(event.target.value ? resortDateTime(date, event.target.value) : null)}
            />
            {onOpenTimes ? (
              <Button type="button" variant="link" className="min-h-10 px-1" onClick={onOpenTimes}>
                Open times
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-medium">Time</legend>
          {loading ? (
            <div role="status" aria-label="Finding open times" className="grid grid-cols-[repeat(auto-fill,minmax(4.25rem,1fr))] gap-1.5">
              {Array.from({ length: 8 }, (_, i) => (
                <Skeleton key={i} className="h-9" />
              ))}
            </div>
          ) : rail ? (
            <>
              <DayRail
                headerLabel={`Open times · ${assignedName ?? "Therapist"}`}
                workHoursLabel={`Works ${railTime(date, rail.workStartMin)}–${railTime(date, rail.workEndMin)}`}
                workStartMin={rail.workStartMin}
                workEndMin={rail.workEndMin}
                busyBlocks={rail.busyBlocks}
                selectedStartMin={selectedSlot ? dayMinute(selectedSlot.start) : closedStart !== null ? dayMinute(closedStart) : null}
                serviceDurationMin={rail.serviceDurationMin}
                addOnsDurationMin={rail.addOnsDurationMin}
                turnaroundMin={rail.turnaroundMin}
                hasClash={closedStart !== null}
                clashReason={problem}
                startTimes={rail.startTimes.map((time) => ({ ...time, label: railTime(date, time.startMin) }))}
                onSelectStart={(minute) => onChooseStart(resortMidnight(date) + minute * 60_000, !rail.startTimes.find((time) => time.startMin === minute)?.available)}
                serviceLabel={`${serviceLabel} ${rail.serviceDurationMin}`}
                addOnsLabel={`Add-ons +${rail.addOnsDurationMin}`}
                turnaroundLabel={`Turnaround ${rail.turnaroundMin}`}
              />
              {openSlots?.length === 0 ? noOpenTimes : <div className="-ms-2 flex flex-wrap">{otherTimeChip}</div>}
            </>
          ) : openSlots?.length === 0 ? (
            noOpenTimes
          ) : (
            <div className="grid max-h-48 grid-cols-[repeat(auto-fill,minmax(4.25rem,1fr))] gap-1.5 overflow-y-auto">
              {openSlots?.map(timeChip)}
              {otherTimeChip}
            </div>
          )}
        </fieldset>
      )}
      <p role="status" className={notice ? "text-sm text-destructive" : "sr-only"}>
        {notice}
      </p>
      {rail && closedStart !== null && fix ? (
        <div className="-ms-3 flex flex-wrap">
          {fix.nearestStart !== null ? (
            <Button type="button" size="sm" variant="ghost" onClick={() => onChooseStart(fix.nearestStart!, false)}>
              Nearest time: {resortTime24(fix.nearestStart)}
            </Button>
          ) : null}
          {fix.otherStaff ? (
            <Button type="button" size="sm" variant="ghost" onClick={() => onOtherStaff(fix.otherStaff!._id, closedStart)}>
              {fix.otherStaff.name} at {resortTime24(closedStart)}
            </Button>
          ) : null}
          {fix.extraMin ? (
            <Button type="button" size="sm" variant="ghost" onClick={() => onDropAddOnMinutes(closedStart)}>
              {keepsSomeAddOns ? `Keep ${resortTime24(closedStart)} without the extra ${fix.extraMin} min` : `Keep ${resortTime24(closedStart)} without add-ons`}
            </Button>
          ) : null}
        </div>
      ) : null}
      {start !== null && selectedSlot && selectedSlot.start !== start ? (
        <p className="text-sm text-destructive">
          {pastShift ? `${pastShift.problem} ` : selectedSlot.start > start ? "That time isn't open. " : ""}
          {selectedSlot.start > start ? "Showing the next open time." : "No open times after that. Showing the first open time."}
        </p>
      ) : null}
      {pastShift && staffId ? <ShiftHoursLink name={assignedName ?? "Therapist"} staffId={staffId} date={pastShift.day} /> : null}
    </>
  );
}
