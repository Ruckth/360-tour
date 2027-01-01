import type { Doc, Id } from "convex/_generated/dataModel";
import { bedsShortText } from "convex/shared/beds";
import { ChevronDown, ChevronUp, type LucideIcon } from "lucide-react";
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
import { firstName } from "@/lib/admin/in-hand/calendar";
import { resortTime24 } from "convex/shared/time";
import { formatMoney } from "@/shared/format";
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
export function PlaceLine({ places, error, saving, savingText, mayChangeBeds, nameOf, onShorter, onWait, children }: {
  places: Places;
  /** The therapists by name, for who could go to whom. Left out for a break: nobody makes room for one. */
  nameOf?: (id: string) => string;
  /** Takes a shorter length of the same massage. */
  onShorter?: (durationMin: number) => void;
  /** Keeps the guest on the waiting list instead. */
  onWait?: () => void;
  error: string;
  saving: boolean;
  /** While it is being saved and there is no connection. */
  savingText: string;
  mayChangeBeds: boolean;
  /** Said while nothing more pressing is, with what follows it. */
  children: ReactNode;
}) {
  const { plan, place, day, time, note, problem, canStep, step, room, makes, shorter } = places;
  const moves = room && nameOf ? `${firstName(room.guestName) || "Another guest"} ${makes ? "goes" : "can go"} to ${nameOf(room.to)}` : "";
  const none = plan && !place && !places.waiting ? plan.day.rostered ? `No place ${time === "any" ? "left" : TIMES[time].label.toLowerCase()} on ${formatDate(day, { style: "short", weekday: true })}.` : `Nobody who does this works on ${formatDate(day, { style: "short", weekday: true })}.` : "";
  const ways = [
    room && !makes && nameOf ? { label: `Move ${firstName(room.guestName) || "the other guest"} to ${nameOf(room.to)}, then ${resortTime24(room.start)} is free`, run: places.makeRoom } : null,
    shorter && onShorter ? { label: `${shorter.durationMin} min, ${formatMoney(shorter.price, shorter.currency)}: ${shorter.left} free`, run: () => onShorter(shorter.durationMin) } : null,
    // With a move that makes room the button books it, so the next day is one of the other ways.
    makes && places.none && places.nextDay ? { label: `See ${formatDate(places.nextDay, { style: "short", weekday: true })}`, run: () => places.goTo(places.nextDay!) } : null,
    places.none && onWait ? { label: "Keep on the waiting list", run: onWait } : null,
  ].filter((one) => one !== null).slice(0, 3);
  return (
    <>
    <SayLine
      error={error || problem} note={note || none || (makes && room ? `One move makes room: ${moves}, still at ${resortTime24(room.at)}.` : "")} noted={Boolean(note)} saving={saving} savingText={savingText}
      warning={place?.short ? <>
        {bedsShortText(place.short)} Got a spare? Just book.
        {mayChangeBeds ? <> <Link href={adminSettingsTabPath("bookingRules")} target="_blank" className="underline underline-offset-2">Change beds</Link></> : null}
      </> : null}
      steps={place && !makes ? { canStep, step, icons: [ChevronUp, ChevronDown] } : null}
    >{children}</SayLine>
    {ways.length && !error && !problem ? (
      <p className="-mx-2 flex flex-wrap items-center">
        {ways.map(({ label, run }) => <button key={label} type="button" disabled={saving} onClick={run} className="min-h-9 rounded-lg px-2 text-start text-sm underline decoration-muted-foreground/50 underline-offset-4 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11">{label}</button>)}
      </p>
    ) : null}
    </>
  );
}

/** One line in the bar: a problem, else what just changed, else what others say about the place. With the way to the next one. */
export function SayLine({ error, note, noted, warning, saving, savingText, steps, children }: {
  error: string | null;
  note: string;
  /** It changed just now, so it stands out. */
  noted: boolean;
  /** Said after it, in amber: it can be booked, and there is something to know first. */
  warning: ReactNode;
  saving: boolean;
  savingText: string;
  steps: { canStep: (by: 1 | -1) => boolean; step: (by: 1 | -1) => void; icons: [LucideIcon, LucideIcon]; labels?: [string, string] } | null;
  children: ReactNode;
}) {
  const line = "min-w-0 flex-1 text-sm", connected = useConnected();
  return (
    <div className="flex min-h-9 min-w-0 items-center gap-1 @max-[38rem]:py-1">
      {error ? <p role="alert" className={cn(line, "text-destructive")}>{error}</p>
        : saving && !connected ? <p role="status" className={cn(line, "font-medium")}>{savingText}</p>
        : (
          <p role="status" className={cn(line, noted ? "font-medium" : "text-muted-foreground")}>
            {note || children}
            {warning ? <span className="text-amber-800 dark:text-amber-300">{" "}{warning}</span> : null}
          </p>
        )}
      {steps ? (
        <span className="flex shrink-0 items-center @max-[38rem]:-me-1">
          {([-1, 1] as const).map((by, i) => {
            const Icon = steps.icons[i];
            return <Button key={by} variant="ghost" size="icon" className="size-9 border-0" aria-label={steps.labels?.[i] ?? (i ? "Later" : "Earlier")} disabled={saving || !steps.canStep(by)} onClick={() => steps.step(by)}><Icon aria-hidden className="size-4" /></Button>;
          })}
        </span>
      ) : null}
    </div>
  );
}
