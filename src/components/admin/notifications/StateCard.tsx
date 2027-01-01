import { TechnicalDetails } from "@/components/admin/TechnicalDetails";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { MESSAGE_NAMES } from "convex/shared/notifications/names";
import { useMutation, useQuery } from "convex/react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/shared/format/errors";
import { staffDateTime } from "@/shared/format/dates";
import { useRows } from "./useRows";
import { totals, useUpcoming, type ComingGuest } from "./useUpcoming";
import { APP_NAMES, comingWords, count, missingWords } from "./words";

export type NotificationState = FunctionReturnType<typeof api.notifications.settings.get>;
type Problems = FunctionReturnType<typeof api.notifications.admin.problems>;
type Held = Problems["held"][number];

const HELD_AT_ONCE = 50;
const SHOWN = 20;

/** The long ones go over two lines on a small screen with large text. */
const WRAPS = "h-auto min-h-11 max-w-full shrink whitespace-normal";

/** Start, Pause and Stop: what is happening to guest messages now, and what waits. */
export function StateCard({ state, unsaved, own }: {
  state: NotificationState; unsaved: boolean;
  /** Runs a change of your own, so that unsaved changes are kept over it. */
  own: (write: () => Promise<unknown>) => Promise<void>;
}) {
  // Start, Pause and Stop are the owner's; what waits is decided by whoever sees bookings here.
  const readOnly = !useStaffAccess().capabilities.manageTeam;
  const start = useMutation(api.notifications.settings.start);
  const stop = useMutation(api.notifications.settings.stop);
  const pause = useMutation(api.notifications.settings.pause);
  const resume = useMutation(api.notifications.settings.resume);
  const confirm = useConfirm();
  const [preview, setPreview] = useState(false);
  const [starting, setStarting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const paused = state.paused !== null;
  const args = useForReach({});
  const problems = useQuery(api.notifications.admin.problems, state.on && state.desk ? { ...args, heldOnly: true } : "skip");
  const waiting = problems?.held.length ?? 0;
  // The button that was pressed is gone or greyed out by then: the title takes the keyboard.
  const title = useRef<HTMLHeadingElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (!refocus.current || busy) return;
    refocus.current = false;
    title.current?.focus();
  });

  async function run(action: (args: { expectedRevision: number }) => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await own(() => action({ expectedRevision: state.revision }));
      refocus.current = true;
      return true;
    } catch (err) {
      setError(errorText(err, "That did not work. Try again."));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function stopSending() {
    const yes = await confirm({
      title: "Stop sending and go back to the old emails?",
      description: "Guests get the old emails again. Messages still waiting are closed, and nothing is sent twice.",
      confirmLabel: "Stop sending",
      cancelLabel: "Keep it on",
      destructive: true,
    });
    if (yes) await run(stop);
  }

  async function resumeSending() {
    const yes = await confirm({
      title: "Resume sending?",
      description: !state.desk ? "New messages go again. Messages that waited stay until someone decides on them."
        : !waiting ? "No message is waiting. New messages go again."
        : `${count(waiting, "message")}${problems?.more.held ? " and more" : ""} waiting. After you resume, choose which ones go.`,
      confirmLabel: "Resume",
      cancelLabel: "Stay paused",
    });
    if (yes) await run(resume);
  }

  // With no app to send through, Start would only fill the contact list. The server refuses it too. LINE
  // doesn't count: it only reaches guests who linked it.
  const usable = state.apps.filter((app) => app.ready && state.config.allowed[app.id]);
  const canStart = usable.some((app) => app.id !== "line");
  const lineOnly = !canStart && usable.length > 0;
  const email = state.apps.find((app) => app.id === "email");
  // Wanted and not set up: whoever has no other app gets nothing. Said before Start and after it.
  const noEmail = state.config.allowed.email && email && !email.ready && (state.on || canStart) ? email : null;
  const heading = !state.on ? "Guest messages are off" : paused ? "Guest messages are paused" : "Guest messages are on";
  // Off says it once: the card below is headed "Emails guests get now".
  const line = !state.on ? null
    : paused ? `Paused ${staffDateTime(state.paused!.at)}. Messages due now wait here.`
    : `Sending since ${staffDateTime(state.since!)}.`;

  return (
    <section className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 py-2" data-testid="notification-state">
      <div className="min-w-0">
        <h3 ref={title} tabIndex={-1} className="text-lg font-semibold">{heading}</h3>
        {line ? <p className="mt-1 text-sm text-muted-foreground">{line}</p> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {!state.on ? (
          <>
            {!readOnly ? (
              // Still reachable by keyboard when it can't start, so a screen reader says why.
              <Button type="button" className="min-h-11 aria-disabled:cursor-not-allowed aria-disabled:opacity-50" disabled={unsaved || busy}
                aria-disabled={!canStart || undefined} aria-describedby={canStart ? undefined : "cannot-start"} onClick={() => { if (canStart) setStarting(true); }}>Start sending</Button>
            ) : null}
            {state.desk ? (
              <Button type="button" variant="ghost" className={WRAPS} aria-expanded={preview} onClick={() => setPreview((open) => !open)}>
                {preview ? "Hide what would go out" : "See what would go out"}
              </Button>
            ) : null}
          </>
        ) : (
          <>
            {!readOnly ? paused
              ? <Button key="resume" type="button" className={WRAPS} disabled={busy || (state.desk && problems === undefined)} onClick={() => void resumeSending()}>Resume sending</Button>
              : <Button key="pause" type="button" className={WRAPS} disabled={busy} onClick={() => void run(pause)}>Pause guest messages</Button> : null}
            {state.desk ? (
              <Button type="button" variant="ghost" className={WRAPS} aria-expanded={preview} onClick={() => setPreview((open) => !open)}>
                {preview ? "Hide what goes out next" : "See what goes out next"}
              </Button>
            ) : null}
            {!readOnly ? <Button type="button" variant="ghost" className={WRAPS} disabled={busy} onClick={() => void stopSending()}>Stop and go back to the old emails</Button> : null}
          </>
        )}
      </div>
      {!state.on && !canStart ? (
        <Alert variant="warning" id="cannot-start">
          <AlertDescription className="grid gap-1">
            <p className="font-medium">Guest messages can&apos;t start yet: {lineOnly ? "set up email or WhatsApp first." : "no app is ready, so nothing would reach your guests."}</p>
            {lineOnly ? <p>LINE only reaches guests who linked it.</p> : null}
            {state.apps.map((app) => app.keys.length ? <p key={app.id} className="break-words">{missingWords(app.id, app.keys)}</p>
              : app.ready ? <p key={app.id}>{APP_NAMES[app.id]} is set up but turned off under General rules.</p> : null)}
            {state.apps.some((app) => app.keys.length) ? <TechnicalDetails>Not set: {state.apps.flatMap((app) => app.keys).join(", ")}</TechnicalDetails> : null}
          </AlertDescription>
        </Alert>
      ) : null}
      {noEmail ? (
        <Alert variant="warning" data-testid="email-missing">
          <AlertDescription className="grid gap-1">
            <p className="break-words font-medium">{noEmail.keys.length ? missingWords("email", noEmail.keys) : "Email is not set up."}</p>
            <p>Guests who can&apos;t be reached on another app are only put on the contact list.</p>
            {noEmail.keys.length ? <TechnicalDetails>Not set: {noEmail.keys.join(", ")}</TechnicalDetails> : null}
          </AlertDescription>
        </Alert>
      ) : null}
      {state.returnsUnnoticed ? (
        <div className="text-sm text-muted-foreground">
          <p>Returned emails can&apos;t be noticed yet: not set up.</p>
          <TechnicalDetails>Not set: RESEND_INBOUND_WEBHOOK_SECRET</TechnicalDetails>
        </div>
      ) : null}
      {readOnly ? <p className="text-sm text-muted-foreground">Only the owner can start, pause or stop.</p> : null}
      {!state.on && !readOnly && unsaved ? <p className="text-sm text-muted-foreground">Save or discard your changes before you start.</p> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {!state.desk ? <p className="text-sm text-muted-foreground">You can&apos;t see bookings here.</p> : null}
      {state.on && state.desk ? <HeldList problems={problems} paused={paused} title={title} /> : null}
      {preview ? <Preview paused={paused} /> : null}
      {starting ? <StartDialog onClose={() => setStarting(false)} onStart={async () => { if (await run(start)) setPreview(false); setStarting(false); }} busy={busy} /> : null}
    </section>
  );
}

function StartDialog({ onClose, onStart, busy }: { onClose: () => void; onStart: () => Promise<void>; busy: boolean }) {
  const rows = useUpcoming(true);
  const numbers = rows && totals(rows);
  return (
    // Once asked, Start goes through also after a lost connection, so the question can't be closed away.
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>Start sending guest messages?</DialogTitle>
          <DialogDescription>
            {!numbers ? "Counting the next 7 days…"
              : numbers.messages ? `In the next 7 days: ${count(numbers.messages, "message")} to ${count(numbers.guests, "guest")}. Nothing from before now is sent.`
              : "No messages are due in the next 7 days. Nothing from before now is sent."}
          </DialogDescription>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">Confirmations, changes and cancellations also go, as they happen.</p>
        {busy ? <p role="status" className="text-sm font-medium">Still trying to start. Keep this page open.</p> : null}
        <DialogFooter>
          <Button type="button" variant="ghost" className="min-h-11" disabled={busy} onClick={onClose}>Not now</Button>
          <Button type="button" className="min-h-11" disabled={!numbers || busy} onClick={() => void onStart()}>
            {!numbers || busy ? <Spinner label={busy ? "Starting" : "Counting"} className="text-current" /> : null}Start sending
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Each guest with their messages, those that go first. */
function Preview({ paused }: { paused: boolean }) {
  const rows = useUpcoming(true);
  const [all, setAll] = useState(false);
  if (!rows) return <p role="status" className="flex items-center gap-2 border-t border-border pt-4 text-sm text-muted-foreground"><Spinner label="Loading" />Loading the next 7 days…</p>;
  const guests = [...rows.reduce((map, row) => {
    const entry = map.get(row.person) ?? { name: row.guest, list: [] };
    map.set(row.person, { name: entry.name, list: [...entry.list, ...row.messages.map((message) => ({ ...message, id: `${row.key}:${message.message}:${message.at ?? message.planned}` }))] });
    return map;
  }, new Map<string, { name: string; list: (ComingGuest["messages"][number] & { id: string })[] }>())];
  const first = (messages: { at: number | null; planned: number | null }[]) => Math.min(...messages.map((item) => item.at ?? item.planned ?? Infinity));
  const shown = guests.filter(([, { list }]) => list.length);
  shown.sort(([, a], [, b]) => first(a.list) - first(b.list));
  const { messages } = totals(rows);
  const broken = [...new Set(rows.filter((row) => row.broken).map((row) => row.guest))];
  return (
    <section aria-label="Next 7 days" className="grid gap-3 border-t border-border pt-4">
      <h4 className="text-[15px] font-semibold">Next 7 days: {count(messages, "message")}</h4>
      {broken.length ? <p className="break-words text-sm text-destructive">Can&apos;t be worked out for {broken.join(", ")}. Check the booking.</p> : null}
      {shown.length === 0 ? <p className="text-sm text-muted-foreground">Nothing with a set time is due.</p> : (
        <ul className="grid gap-3">
          {(all ? shown : shown.slice(0, SHOWN)).map(([person, { name, list }]) => (
            <li key={person} className="min-w-0 text-sm">
              <p className="break-words font-medium">{name}</p>
              <ul className="mt-1 grid gap-1">
                {list.sort((a, b) => (a.at ?? a.planned ?? 0) - (b.at ?? b.planned ?? 0)).map((item) => (
                  <li key={item.id} className="flex flex-wrap justify-between gap-x-4 text-muted-foreground">
                    <span>{MESSAGE_NAMES[item.message]}</span>
                    <span>{item.at === null ? comingWords(item.note) : paused ? `${staffDateTime(item.at)} · waits until you resume` : staffDateTime(item.at)}</span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
      {!all && shown.length > SHOWN ? <Button type="button" variant="ghost" className="min-h-11 justify-self-start" onClick={() => setAll(true)}>Show all {shown.length} guests</Button> : null}
    </section>
  );
}

/** Messages that came due during a pause. */
function HeldList({ problems, paused, title }: { problems: Problems | undefined; paused: boolean; title: RefObject<HTMLHeadingElement | null> }) {
  const decide = useMutation(api.notifications.admin.decideHeld);
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { ref: list, onClickCapture, press } = useRows<HTMLUListElement>((problems?.held ?? []).map((job) => job.id), title);
  if (problems === undefined) return <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner label="Loading" />Loading waiting messages…</p>;
  const held: Held[] = problems.held;
  if (!held.length) return paused ? <p className="border-t border-border pt-4 text-sm text-muted-foreground">No message is waiting.</p> : null;
  const more = problems.more.held;

  async function choose(ids: Held["id"][], send: boolean) {
    setBusy(true);
    setError("");
    try {
      for (let i = 0; i < ids.length; i += HELD_AT_ONCE) await decide({ ids: ids.slice(i, i + HELD_AT_ONCE), send });
    } catch (err) {
      setError(errorText(err, "That did not work. Try again."));
    } finally {
      setBusy(false);
    }
  }

  async function chooseAll(send: boolean) {
    // The ones counted in the question, also if more come in while it is open.
    const ids = held.map((job) => job.id), messages = count(ids.length, "message");
    const yes = await confirm(send
      ? { title: `Send ${messages}?`, description: "They go to the guests now.", confirmLabel: `Send ${ids.length}`, cancelLabel: "Not now" }
      : { title: `Don't send ${messages}?`, description: "The guests never get them. This can't be undone.", confirmLabel: `Don't send ${ids.length}`, cancelLabel: "Keep them", destructive: true });
    if (!yes) return;
    press(0);
    await choose(ids, send);
  }

  return (
    <section aria-label="Waiting messages" className="grid gap-3 border-t border-border pt-4">
      <h4 className="text-[15px] font-semibold">{count(held.length, "message")} waiting{more ? ", and more" : ""}</h4>
      <p className="text-sm text-muted-foreground">{paused ? "To send them, resume first." : "They came due during the pause. Choose what happens."}</p>
      <div className="flex flex-wrap gap-2">
        {!paused ? <Button type="button" variant="ghost" className="min-h-11" disabled={busy} onClick={() => void chooseAll(true)}>Send {more ? "these" : "all"} {held.length}</Button> : null}
        <Button type="button" variant="ghost" className="min-h-11" disabled={busy} onClick={() => void chooseAll(false)}>Don&apos;t send {more ? "these" : "any"}</Button>
      </div>
      {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
      <ul ref={list} onClickCapture={onClickCapture} className="divide-y divide-border border-t border-border">
        {held.map((job) => (
          <li key={job.id} tabIndex={-1} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
            <span className="min-w-0">
              <span className="block break-words font-medium">{job.guestName}</span>
              <span className="text-muted-foreground">{MESSAGE_NAMES[job.message]} · due {staffDateTime(job.at)}</span>
            </span>
            <span className="flex flex-wrap gap-2">
              {!paused ? <Button type="button" variant="ghost" className="min-h-11" disabled={busy} aria-label={`Send now: ${MESSAGE_NAMES[job.message]} for ${job.guestName}`} onClick={() => void choose([job.id], true)}>Send now</Button> : null}
              <Button type="button" variant="ghost" className="min-h-11" disabled={busy} aria-label={`Don't send: ${MESSAGE_NAMES[job.message]} for ${job.guestName}`} onClick={() => void choose([job.id], false)}>Don&apos;t send</Button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
