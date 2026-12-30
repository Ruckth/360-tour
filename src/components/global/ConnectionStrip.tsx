import { useConvex, useConvexConnectionState } from "convex/react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useFormatter, useLocale, useMessages } from "use-intl";
import { RESORT_OFFSET_MS } from "convex/shared/time";
import type { SharedPagesClient } from "@/shared/convex/shared-pages";
import { useConnected } from "@/shared/convex/use-connected";

/** A line that comes back by itself within this is not worth a word. */
const WAIT_MS = 4_000;
/** How often a connected page notes that it is up to date. */
const NOTE_MS = 10_000;
/** No note for this long: the device slept, or the browser put the page away. */
const SLEPT_MS = 90_000;
/** A connection that died in that time looks alive for up to a minute more: Convex waits that long for a sign of the server. */
const PROVEN_MS = 75_000;
/** Staff screens are in English and carry no guest messages. */
const STAFF = { saving: "No connection. Not saved yet, keep this page open.", shown: "No connection. Showing what loaded at {time}." };
const never = () => () => {};

/**
 * Says on every page, staff's and guests', that there is no connection: whether a save is still waiting to go, else from
 * when the page is. It is at the very top, and headers, admin pages and views that fill a phone make room for the height it
 * has (`--strip`), so it lies on no name or button; a tap goes through it. A part of a page that says so itself marks its
 * line `data-offline-line`, and this one stays away.
 */
export function ConnectionStrip() {
  // On the server there is no line to lose.
  return useSyncExternalStore(never, () => true, () => false) ? <Strip /> : null;
}

function Strip() {
  const { inflightMutations, hasEverConnected } = useConvexConnectionState();
  const client = useConvex() as Partial<Pick<SharedPagesClient, "savesWaiting">>;
  // The state's own number changes with each write, which draws this again; the client knows which of them somebody is waiting for.
  const saving = (client.savesWaiting ?? inflightMutations) > 0;
  const connected = useConnected();
  // A page that connects for the first time is still loading, unless somebody saved something on it.
  const lost = useLost(connected && (hasEverConnected || !saving));
  return lost ? <Line saving={saving} {...lost} /> : null;
}

function Line({ saving, since, now }: { saving: boolean; since: number; now: number }) {
  const guest = useMessages().Connection as typeof STAFF | undefined;
  const words = guest ?? STAFF, format = useFormatter(), english = useLocale().startsWith("en");
  // Staff read resort time, as on all their pages; a guest reads the clock of their own phone.
  const local = (at: number) => new Date(at + (guest ? -new Date(at).getTimezoneOffset() * 60_000 : RESORT_OFFSET_MS));
  const at = local(since), clock = at.toISOString().slice(11, 16);
  const day = english ? at.toUTCString().slice(5, 11) : format.dateTime(at, { day: "numeric", month: "short", timeZone: "UTC" });
  const today = at.toISOString().slice(0, 10) === local(now).toISOString().slice(0, 10);
  const line = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const node = line.current!, page = document.documentElement.style;
    // The notch above it is the page's own business. Hidden beside a page's own line, it takes nothing.
    const room = () => page.setProperty("--strip", `${Math.max(0, node.offsetHeight - (parseFloat(getComputedStyle(node).paddingTop) || 0))}px`);
    room();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(room);
    observer?.observe(node);
    return () => {
      observer?.disconnect();
      page.removeProperty("--strip");
    };
  }, []);
  return (
    <p ref={line} role="status" data-connection-strip="" className="pointer-events-none fixed inset-x-0 top-0 z-[70] bg-amber-200 px-2 pt-[env(safe-area-inset-top)] text-center text-xs leading-5 font-medium text-amber-950 dark:bg-amber-800 dark:text-amber-50 [body:has([data-offline-line])_&]:hidden print:hidden">
      {saving ? words.saving : words.shown.replace("{time}", today ? clock : `${day}, ${clock}`)}
    </p>
  );
}

/**
 * From when the page is, once the connection has been away for `WAIT_MS` of somebody looking; null while it is there. A
 * device that sleeps runs nothing and learns only afterwards that its connection went, so a connected page notes the time as it
 * goes, and the last note from before the sleep counts.
 */
function useLost(connected: boolean) {
  const [lost, setLost] = useState<{ since: number; now: number } | null>(null);
  const note = useRef({ since: 0, last: 0, provenAt: 0 });
  useEffect(() => {
    const kept = note.current;
    const write = () => {
      const now = Date.now();
      if (now - kept.last > SLEPT_MS) kept.provenAt = now + PROVEN_MS;
      kept.last = now;
      if (now >= kept.provenAt) kept.since = now;
    };
    if (connected) {
      // Everything on the page is read again with a new connection.
      const now = Date.now();
      Object.assign(kept, { since: now, last: now, provenAt: 0 });
      const timer = setInterval(write, NOTE_MS);
      return () => clearInterval(timer);
    }
    // Never connected: from when the page is.
    if (kept.since) write();
    else kept.since = Date.now();
    const { since } = kept;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = () => setLost({ since, now: Date.now() });
    // A phone taken out of a pocket reconnects in a moment: it gets its seconds from then.
    const count = () => {
      clearTimeout(timer);
      if (document.visibilityState === "visible") timer = setTimeout(show, WAIT_MS);
    };
    count();
    // Past midnight it says which day.
    const minutes = setInterval(() => setLost((shown) => shown && { since, now: Date.now() }), 60_000);
    document.addEventListener("visibilitychange", count);
    return () => {
      clearTimeout(timer);
      clearInterval(minutes);
      document.removeEventListener("visibilitychange", count);
      setLost(null);
    };
  }, [connected]);
  return lost;
}
