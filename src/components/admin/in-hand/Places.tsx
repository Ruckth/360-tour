import type { Doc, Id } from "convex/_generated/dataModel";
import { bedsShortText } from "convex/shared/beds";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { ReactNode } from "react";
import { adminSettingsTabPath } from "@/components/admin/admin-routes";
import { StaffAvatar } from "@/components/admin/StaffAvatar";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { placesLeft, TIMES, type HandDayPlan, type TimeWish } from "@/lib/admin/in-hand/places";
import { cn } from "@/lib/utils";
import Link from "@/platform/link";
import { useConnected } from "@/shared/convex/use-connected";
import { dateToIso, formatDate, isoToDate } from "@/shared/format/dates";
import { Lines, type Line } from "./Choice";
import type { Places } from "./use-places";

type StaffId = Id<"staff">;

/** Inside "When": the time of day, or another day. */
export function WhenTray({ places: { time, day, today, goTo }, onTime, onDone }: { places: Places; onTime: (time: TimeWish) => void; onDone: () => void }) {
  return (
    <>
      <Lines label="Time of day" value={time} lines={(Object.keys(TIMES) as TimeWish[]).map((key) => ({ value: key, label: TIMES[key].label }))} onChoose={(key) => { onTime(key as TimeWish); onDone(); }} />
      <div className="mt-2 border-t border-border px-2 pt-3 pb-1">
        <Calendar mode="single" selected={isoToDate(day)} defaultMonth={isoToDate(day)} disabled={{ before: isoToDate(today)! }} onSelect={(date) => { if (date) goTo(dateToIso(date)); onDone(); }} />
      </div>
    </>
  );
}

/** Everybody in the team: how many of this massage they have room for, or that they don't do it. */
export function therapistLines(staff: readonly Doc<"staff">[], service: Doc<"services"> | undefined, plan: HandDayPlan<StaffId> | undefined): Line[] {
  return staff.filter((person) => person.status === "active").map((person) => {
    const does = service?.staffIds.includes(person._id) ?? false, massages = plan?.day.therapists.find((one) => one.id === person._id)?.massages ?? 0;
    const open = plan && plan.people.length === 1 ? placesLeft({ ...plan, open: new Map([[person._id, plan.open.get(person._id) ?? []]]) }) : 0;
    return {
      value: person._id, label: person.name, icon: <StaffAvatar staff={person} className="size-7 text-xs" />, disabled: !does,
      detail: does && plan ? massages === 1 ? "1 massage" : `${massages || "No"} massages` : undefined,
      // With a wish set, only that therapist's places are known here.
      note: !does ? "doesn’t do it" : open ? `${open} free` : undefined, good: open > 0,
    };
  });
}

/** One line about the place in the hand, and the way to the next one. What others say about it comes first. */
export function PlaceLine({ places, error, saving, savingText, mayChangeBeds, children }: {
  places: Places;
  error: string;
  saving: boolean;
  /** While it is being saved and there is no connection. */
  savingText: string;
  mayChangeBeds: boolean;
  /** Said while nothing more pressing is, with what follows it. */
  children: ReactNode;
}) {
  const { plan, place, day, time, note, problem, canStep, step } = places, line = "min-w-0 flex-1 text-sm", connected = useConnected();
  const none = plan && !place ? plan.day.rostered ? `No place ${time === "any" ? "left" : TIMES[time].label.toLowerCase()} on ${formatDate(day, { style: "short", weekday: true })}.` : `Nobody who does this works on ${formatDate(day, { style: "short", weekday: true })}.` : "";
  return (
    <div className="flex min-h-9 min-w-0 items-center gap-1 @max-[38rem]:py-1">
      {error || problem ? <p role="alert" className={cn(line, "text-destructive")}>{error || problem}</p>
        : saving && !connected ? <p role="status" className={cn(line, "font-medium")}>{savingText}</p>
        : (
          <p role="status" className={cn(line, note ? "font-medium" : "text-muted-foreground")}>
            {note || none || children}
            {place?.short ? (
              <span className="text-amber-800 dark:text-amber-300">
                {" "}{bedsShortText(place.short)} Got a spare? Just book.
                {mayChangeBeds ? <> <Link href={adminSettingsTabPath("bookingRules")} target="_blank" className="underline underline-offset-2">Change beds</Link></> : null}
              </span>
            ) : null}
          </p>
        )}
      {place ? (
        <span className="flex shrink-0 items-center @max-[38rem]:-me-1">
          <Button variant="ghost" size="icon" className="size-9 border-0" aria-label="Earlier" disabled={saving || !canStep(-1)} onClick={() => step(-1)}><ChevronUp aria-hidden className="size-4" /></Button>
          <Button variant="ghost" size="icon" className="size-9 border-0" aria-label="Later" disabled={saving || !canStep(1)} onClick={() => step(1)}><ChevronDown aria-hidden className="size-4" /></Button>
        </span>
      ) : null}
    </div>
  );
}
