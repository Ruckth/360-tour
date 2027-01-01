import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { MESSAGE_NAMES } from "convex/shared/notifications/names";
import type { MessageId } from "convex/shared/notifications/types";
import type { FunctionReturnType } from "convex/server";
import type { ReactNode } from "react";
import { useForToday } from "./customers/use-for-today";
import { APP_NAMES } from "./notifications/words";

/** Who gets what when staff save, as the server's own sender would choose it. */
export type Heard = NonNullable<FunctionReturnType<typeof api.notifications.admin.beforeVisitChange>>;

/** "on LINE and by email". */
export const by = (apps: Heard["apps"]) => apps.map((app) => (app === "email" ? "by email" : `on ${APP_NAMES[app]}`)).join(" and ");

/** One or two sentences: which message, on which app, when; or that nothing goes, and why. */
export function heardLine(heard: Heard, message: MessageId): string {
  const name = `“${MESSAGE_NAMES[message]}”`;
  if (heard.nothing === "no_news") return "Nothing is sent to the guest.";
  if (heard.nothing === "off") return `Nothing is sent: the ${name} message is switched off.`;
  if (heard.nothing === "no_app") return "No app can reach this guest, so nothing is sent. Tell them yourself.";
  if (heard.held) return `Sending is paused: ${name} waits under Notifications until someone sends it.`;
  const goes = `${by(heard.apps)}, ${heard.soon ? "in about 5 minutes" : "right away"}.`;
  if (heard.confirmation) return `The guest hasn’t had their confirmation yet. They get it with ${message === "changed" ? "this change" : "the new time"}, ${goes}`;
  return `The guest gets ${name} ${goes}${heard.canSkip || message === "dropped" ? "" : " An earlier change hasn’t reached them yet."}`;
}

/** The line under a move or a cancellation, and the way to say nothing when it only puts a mistake right. */
function VisitNewsLine({ heard, message, tell, onTell }: { heard: Heard; message: MessageId; tell: boolean; onTell: (tell: boolean) => void }) {
  const skip = heard.canSkip && heard.apps.length > 0;
  return (
    <div className="grid gap-1 text-sm">
      <p role="status" className="wrap-anywhere">{skip && !tell ? "Nothing is sent to the guest." : heardLine(heard, message)}</p>
      {skip ? (
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" className="size-5 shrink-0 accent-foreground" checked={!tell} onChange={(event) => onTell(!event.target.checked)} />
          <span>Don’t tell the guest (made by mistake)</span>
        </label>
      ) : null}
    </div>
  );
}

type VisitChange = { appointmentId: Id<"appointments">; /** The time it moves to; null: cancelled. */ start: number | null; /** Who it is then with, when staff change that. */ staffId?: Id<"staff">; tell: boolean; onTell: (tell: boolean) => void };

/** `off`: what the screen says while booking messages are switched off. */
export function VisitNews({ appointmentId, start, staffId, tell, onTell, off }: VisitChange & { off: ReactNode }) {
  const heard = useQuery(api.notifications.admin.beforeVisitChange, { appointmentId, start, ...(staffId ? { staffId } : {}) });
  if (heard === undefined) return null;
  return heard ? <VisitNewsLine heard={heard} message={start === null ? "dropped" : "moved"} tell={tell} onTell={onTell} /> : off;
}

/** The same on the customer page, for someone who may book there; nothing while messages are off. */
export function CustomerVisitNews({ customerId, appointmentId, start, tell, onTell }: VisitChange & { customerId: Id<"customers"> }) {
  const heard = useQuery(api.notifications.admin.beforeCustomerVisitChange, useForToday({ customerId, appointmentId, start }));
  return heard ? <VisitNewsLine heard={heard} message={start === null ? "dropped" : "moved"} tell={tell} onTell={onTell} /> : null;
}
