import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState, type ReactNode } from "react";
import { notifyDefault } from "@/components/admin/admin-bookings-shared";
import { firstName } from "@/lib/admin/in-hand/calendar";
import { by, heardLine, type Heard } from "@/components/admin/guest-news";

/**
 * Who would hear of a change, and on which app; null while booking messages are off. Until a new time has its
 * answer the last one stays, so the tick doesn't come and go under a finger.
 */
export function useHeard(change: { appointmentId: Id<"appointments">; start: number | null; staffId?: Id<"staff"> } | "skip"): Heard | null {
  const answer = useQuery(api.notifications.admin.beforeVisitChange, change), [last, setLast] = useState<Heard | null>(null);
  if (answer !== undefined && JSON.stringify(answer) !== JSON.stringify(last)) setLast(answer);
  return last;
}

const reachable = (heard: Heard | null): heard is Heard => heard !== null && heard.apps.length > 0;
/**
 * What staff should know besides the tick, with a space before it: they are told either way (something they
 * haven't heard yet goes with it), sending is paused, or that they have to tell the guest themselves.
 */
export const newsLine = (heard: Heard | null, message: "moved" | "dropped" | "changed", tell: boolean) =>
  heard && (heard.nothing === "no_app" || (reachable(heard) && (!heard.canSkip || (heard.held && tell)))) ? ` ${heardLine(heard, message)}` : "";

/** The tick is there. */
export const canTell = (heard: Heard | null): heard is Heard => reachable(heard) && heard.canSkip;

/**
 * Guests are told as Settings, Notifications says: whether this message goes, and on which app. The tick starts on;
 * taken off, nobody is told of this one change.
 */
export function TellTick({ name, heard, tell, onTell, disabled }: { name: string; heard: Heard | null; tell: boolean; onTell: (tell: boolean) => void; disabled?: boolean }) {
  if (!canTell(heard)) return null;
  return <Tick checked={tell} disabled={disabled} onChange={onTell}>Tell {name} {by(heard.apps)}</Tick>;
}

/** Something to leave out or to add, in the bar. */
export function Tick({ checked, disabled, onChange, children }: { checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void; children: ReactNode }) {
  return (
    <label className="flex min-h-9 min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 text-sm focus-within:ring-2 focus-within:ring-ring hover:bg-muted pointer-coarse:min-h-11">
      <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span className="min-w-0 break-words">{children}</span>
    </label>
  );
}

/**
 * The same for a change to a stay. While booking messages are off it is the email of before, and nobody is told of a
 * stay that is over unless somebody asks for it. `until`: its last day after the change; without one nothing changes yet.
 */
export function useStayNews(stay: StayTold | null | undefined, until: string | undefined, today: string) {
  const heard = useQuery(api.notifications.admin.beforeStayChange, stay && until ? { bookingId: stay._id, message: "changed" } : "skip"), [picked, setPicked] = useState<boolean | null>(null);
  const tell = picked ?? (heard && stay && until ? !stay.guestEmailsOff && until >= today : stay ? notifyDefault(stay) : false);
  const name = stay ? firstName(stay.guestName) : "", mail = heard === null && stay && (stay.guestEmail || stay.contactHidden);
  return {
    tell,
    tick: (disabled: boolean) => heard ? <TellTick name={name} heard={heard} tell={tell} onTell={setPicked} disabled={disabled} /> : mail ? <Tick checked={tell} disabled={disabled} onChange={setPicked}>Email {name} about it</Tick> : null,
    line: heard ? newsLine(heard, "changed", tell) : "",
    /** Said after a save that asked nothing first. */
    said: tell && heard && heard.apps.length && !heard.nothing ? ` ${name} is told ${by(heard.apps)}.` : tell && mail ? ` ${name} gets an email about it.` : "",
  };
}
type StayTold = { _id: Id<"bookings">; guestName: string; guestEmail?: string; contactHidden?: boolean; guestEmailsOff?: boolean; checkIn: string };
