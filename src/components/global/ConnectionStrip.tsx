import { useConvex, useConvexConnectionState } from "convex/react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useMessages } from "use-intl";
import { RESORT_OFFSET_MS } from "convex/shared/time";
import type { SharedPagesClient } from "@/shared/convex/shared-pages";
import { useConnected } from "@/shared/convex/use-connected";

/** A line that comes back by itself within this is not worth a word. */
const WAIT_MS = 4_000;
/** Staff screens are in English and carry no guest messages. */
const STAFF = { saving: "No connection. Not saved yet, keep this page open.", shown: "No connection. Showing what loaded at {time}." };
const never = () => () => {};

/**
 * Says on every page, staff's and guests', that there is no connection: whether a save is still waiting to go, else from
 * when the page is. One row at the very top: headers and admin pages make room for it (`--strip` in app.css), so it lies
 * on no name or button, and a tap goes through it. A part of a page that says so itself marks its line
 * `data-offline-line`, and this one stays away.
 */
export function ConnectionStrip() {
  // On the server there is no line to lose.
  return useSyncExternalStore(never, () => true, () => false) ? <Strip /> : null;
}

function Strip() {
  const since = useLostSince();
  const { inflightMutations } = useConvexConnectionState();
  const client = useConvex() as Partial<Pick<SharedPagesClient, "savesWaiting">>;
  const guest = useMessages().Connection as typeof STAFF | undefined;
  if (since === null) return null;
  const words = guest ?? STAFF;
  // The state's own number changes with each write, which draws this again; the client knows which of them somebody is waiting for.
  const saving = (client.savesWaiting ?? inflightMutations) > 0;
  // Staff read resort time, as on all their pages; a guest reads the clock of their own phone.
  const time = new Date(since + (guest ? -new Date(since).getTimezoneOffset() * 60_000 : RESORT_OFFSET_MS)).toISOString().slice(11, 16);
  return (
    <p role="status" data-connection-strip="" className="pointer-events-none fixed inset-x-0 top-0 z-[70] bg-amber-200 px-2 pt-[env(safe-area-inset-top)] text-center text-xs leading-5 font-medium text-amber-950 dark:bg-amber-800 dark:text-amber-50 [body:has([data-offline-line])_&]:hidden print:hidden">
      {saving ? words.saving : words.shown.replace("{time}", time)}
    </p>
  );
}

/** When the connection went, once it has been away for `WAIT_MS` of somebody looking; null while it is there. */
function useLostSince() {
  const connected = useConnected();
  const [since, setSince] = useState<number | null>(null);
  useEffect(() => {
    if (connected) return;
    const at = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A phone taken out of a pocket reconnects in a moment: it gets its seconds from then.
    const count = () => {
      clearTimeout(timer);
      if (document.visibilityState === "visible") timer = setTimeout(() => setSince(at), WAIT_MS);
    };
    count();
    document.addEventListener("visibilitychange", count);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", count);
      setSince(null);
    };
  }, [connected]);
  return since;
}
