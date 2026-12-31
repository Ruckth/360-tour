import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState } from "react";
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
export const newsLine = (heard: Heard | null, message: "moved" | "dropped", tell: boolean) =>
  heard && (heard.nothing === "no_app" || (reachable(heard) && (!heard.canSkip || (heard.held && tell)))) ? ` ${heardLine(heard, message)}` : "";

/** The tick is there. */
export const canTell = (heard: Heard | null): heard is Heard => reachable(heard) && heard.canSkip;

/**
 * Guests are told as Settings, Notifications says: whether this message goes, and on which app. The tick starts on;
 * taken off, nobody is told of this one change.
 */
export function TellTick({ name, heard, tell, onTell, disabled }: { name: string; heard: Heard | null; tell: boolean; onTell: (tell: boolean) => void; disabled?: boolean }) {
  if (!canTell(heard)) return null;
  return (
    <label className="flex min-h-9 min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 text-sm focus-within:ring-2 focus-within:ring-ring hover:bg-muted pointer-coarse:min-h-11">
      <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={tell} disabled={disabled} onChange={(event) => onTell(event.target.checked)} />
      <span className="min-w-0 break-words">Tell {name} {by(heard.apps)}</span>
    </label>
  );
}
