import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useConvex } from "convex/react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useForToday } from "@/components/admin/customers/use-for-today";
import { Button, ButtonLink } from "@/components/ui/button";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { refusalData } from "@/shared/format/errors";
import { unsent } from "../files/unsent";
import { answered, visitArgs } from "../load/ask-ahead";
import { forgetNotes } from "../massage/pieces/note-draft";
import { useHideRest } from "../steps/hand-over/hide-rest";

/** The clock is looked at this often, since a sleeping tablet stops its timers; a longer gap means it slept. */
const LOOK_MS = 20_000, SLEPT_MS = 90_000;
/** How far the clock may fall behind the time that really passed before it counts as set back. */
const SET_BACK_MS = 5_000;
const clocks = () => ({ at: Date.now(), counted: performance.now() });
/** Coming back to the page, however that shows. */
const RETURNS = [["visibilitychange", () => document], ["focus", () => window], ["pageshow", () => window], ["online", () => window]] as const;

/**
 * Around everything that shows one customer (or a visit without one). Someone without `openAll` sees them only
 * while they have a visit today (visits/access:until), and nothing in the database changes when that ends. So
 * then, on a new day and whenever they come back to the page, the server is asked again. While the end it last
 * named is still ahead the page stays as it is, and a check that gets no answer changes nothing. From that end
 * on, by the time counted since that was asked, or once the clock is set back, nothing is shown until it answers,
 * panels included, but all stays as it was. When it says no, all of it is taken away, with what was typed.
 * `everyone`: with `openAll` nothing is ever asked or hidden.
 */
export default function WhileOpen({ customerId, visit, everyone, panels = true, closed, onClosed, children }: {
  customerId: Id<"customers"> | null; visit?: string; everyone: boolean;
  /** Whether what is open over the page is the customer's too. Not on a handed-over device: there it is the staff's way back. */
  panels?: boolean;
  /** Shown instead of the customer once it is over. */
  closed?: ReactNode; onClosed?: () => void; children: ReactNode;
}) {
  const [{ ask, ...asked }, setAsk] = useState(() => ({ ask: Date.now(), ...clocks() }));
  // Another number every time, whatever this device's clock does.
  const again = useCallback(() => setAsk((before) => ({ ask: Math.max(before.ask + 1, Date.now()), ...clocks() })), []);
  const about = customerId ? { customerId } : { visit: visit! };
  const { data, error } = useQueryStatus(api.visits.access.until, useForToday(everyone ? "skip" : { ...about, ask }));
  const client = useConvex();
  // A first "no" is left to the page itself, which says so in its own words; unless it shows an answer from before,
  // kept ready beside the list (list/parts/use-ready).
  const [was, setWas] = useState<"new" | "open" | "closed">("new");
  const now = everyone || data ? "open" : refusalData(error)?.code && (was !== "new" || answered(client, api.visits.visit.open, visitArgs({ customerId, visit }))) ? "closed" : was;
  if (now !== was) setWas(now);
  const [person, setPerson] = useState<Id<"customers"> | null>(customerId);
  if (data?.customerId && data.customerId !== person) setPerson(data.customerId);

  /** The end it knew of has come, so nothing shows until the next answer. */
  const [lapsed, setLapsed] = useState(false);
  const [fresh, setFresh] = useState(data);
  if (data && data !== fresh) {
    setFresh(data);
    setLapsed(false);
  }

  const heard = useRef<{ answer: typeof data; ask: number; at: number; counted: number; lapsed: boolean }>({ answer: undefined, ask: 0, at: 0, counted: 0, lapsed: false });
  useEffect(() => {
    if (everyone) return;
    // A slow answer was already true when it was asked for; one that comes by itself later is new.
    if (data && heard.current.answer !== data) heard.current = { answer: data, ask, ...heard.current.ask === ask ? clocks() : { at: asked.at, counted: asked.counted }, lapsed: false };
    const last = heard.current;
    if (!last.answer) return;
    // Counted from the question, by the server's clock: this device's may be wrong.
    const length = last.answer.until === null ? Infinity : last.answer.until - last.answer.now;
    let seen = Date.now(), timer: ReturnType<typeof setTimeout>;
    const check = (back: boolean) => {
      const time = Date.now(), slept = time - seen > SLEPT_MS;
      seen = time;
      // Two counts, over as soon as either says so: the clock runs on through sleep, `performance` can't be set back.
      const clock = time - last.at, counted = performance.now() - last.counted;
      const ends = length !== Infinity && (clock >= length || counted >= length || clock < counted - SET_BACK_MS);
      const first = ends && !last.lapsed;
      if (first) {
        last.lapsed = true;
        setLapsed(true);
      }
      if (first || back || (slept && !ends)) again();
      return ends ? LOOK_MS : Math.max(Math.min(LOOK_MS, length - Math.max(clock, counted)), 250);
    };
    const look = () => { timer = setTimeout(look, check(false)); };
    const back = () => { if (document.visibilityState !== "hidden") check(true); };
    look();
    for (const [name, target] of RETURNS) target().addEventListener(name, back);
    return () => {
      clearTimeout(timer);
      for (const [name, target] of RETURNS) target().removeEventListener(name, back);
    };
  }, [everyone, data, again, ask, asked.at, asked.counted]);

  const over = now === "closed";
  useEffect(() => {
    if (!over) return;
    for (const id of new Set([customerId, person])) { if (id) unsent.forget(id); forgetNotes(id, visit); }
    onClosed?.();
    // Once, when it ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [over]);

  const covered = !everyone && lapsed && now === "open";
  const own = useRef<HTMLDivElement>(null);
  useHideRest(own, covered && panels, true);
  if (over) return closed ?? (
    <div role="alert" className="mx-auto grid w-full max-w-6xl justify-items-start gap-3 px-4 py-6 text-sm sm:px-6">
      <p className="font-semibold">This customer isn&apos;t open to you any more.</p>
      <p className="text-muted-foreground">You can open customers who have a visit today. What you typed or photographed here and didn&apos;t save can&apos;t be saved now.</p>
      <ButtonLink href="/admin/customers" variant="outline">Back to customers</ButtonLink>
    </div>
  );
  return (
    <div ref={own} className="contents">
      {covered ? (
        <div role="status" className="fixed inset-x-0 top-1/3 z-10 grid justify-items-center gap-3 px-4 text-center text-sm text-muted-foreground">
          {error ? <><p>Couldn&apos;t check if this is still open to you.</p><Button type="button" variant="outline" onClick={again}>Try again</Button></> : <p>One moment…</p>}
        </div>
      ) : null}
      <div inert={covered} data-covered={covered || undefined} className={covered ? "invisible contents [&_*]:invisible!" : "contents"}>{children}</div>
    </div>
  );
}
