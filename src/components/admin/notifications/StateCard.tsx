import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { MESSAGE_NAMES } from "convex/shared/notifications/names";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/shared/format/errors";
import { staffDateTime } from "@/shared/format/dates";
import { totals, useUpcoming, type ComingGuest } from "./useUpcoming";
import { count, reasonWords } from "./words";

export type NotificationState = FunctionReturnType<typeof api.notifications.settings.get>;
type Held = FunctionReturnType<typeof api.notifications.admin.problems>["held"][number];

const HELD_AT_ONCE = 50;
const SHOWN = 20;

/** Start, Pause and Stop: what is happening to guest messages now, and what waits. */
export function StateCard({ state, readOnly, unsaved }: { state: NotificationState; readOnly: boolean; unsaved: boolean }) {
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

  async function run(action: (args: { expectedRevision: number }) => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await action({ expectedRevision: state.revision });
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
      title: "Stop sending and use today's emails?",
      description: "Guests get today's emails again. Messages still waiting are closed, and nothing is sent twice.",
      confirmLabel: "Stop sending",
      cancelLabel: "Keep it on",
      destructive: true,
    });
    if (yes) await run(stop);
  }

  const title = !state.on ? "Guest messages are off" : paused ? "Guest messages are paused" : "Guest messages are on";
  const line = !state.on ? "Guests get today's emails only."
    : paused ? `Paused ${staffDateTime(state.paused!.at)}. Messages that come due wait below.`
    : `Sending since ${staffDateTime(state.since!)}.`;

  return (
    <Card className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 p-4 sm:p-5 lg:p-6" data-testid="notification-state">
      <div className="min-w-0">
        <h3 className="text-lg font-semibold">{title}</h3>
        <p className="mt-1 text-sm text-muted-foreground">{line}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {!state.on ? (
          <>
            <Button type="button" variant="outline" className="min-h-11" aria-expanded={preview} onClick={() => setPreview((open) => !open)}>
              {preview ? "Hide what would go out" : "See what would go out"}
            </Button>
            {!readOnly ? <Button type="button" className="min-h-11" disabled={unsaved || busy} onClick={() => setStarting(true)}>Start sending</Button> : null}
          </>
        ) : (
          <>
            {!readOnly ? paused
              ? <Button type="button" className="min-h-11" disabled={busy} onClick={() => void run(resume)}>Resume sending</Button>
              : <Button type="button" className="min-h-11" disabled={busy} onClick={() => void run(pause)}>Pause guest messages</Button> : null}
            <Button type="button" variant="outline" className="min-h-11" aria-expanded={preview} onClick={() => setPreview((open) => !open)}>
              {preview ? "Hide what goes out next" : "See what goes out next"}
            </Button>
            {!readOnly ? <Button type="button" variant="ghost" className="min-h-11" disabled={busy} onClick={() => void stopSending()}>Stop and use today&apos;s emails</Button> : null}
          </>
        )}
      </div>
      {readOnly ? <p className="text-sm text-muted-foreground">Only the owner can start, pause or stop.</p> : null}
      {!state.on && !readOnly && unsaved ? <p className="text-sm text-muted-foreground">Save or discard your changes before you start.</p> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {state.on ? <HeldList paused={paused} readOnly={readOnly} /> : null}
      {preview ? <Preview /> : null}
      {starting ? <StartDialog onClose={() => setStarting(false)} onStart={async () => { if (await run(start)) setPreview(false); setStarting(false); }} busy={busy} /> : null}
    </Card>
  );
}

function StartDialog({ onClose, onStart, busy }: { onClose: () => void; onStart: () => Promise<void>; busy: boolean }) {
  const rows = useUpcoming(true);
  const numbers = rows && totals(rows);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Start sending guest messages?</DialogTitle>
          <DialogDescription>
            {!numbers ? "Counting the next 7 days…"
              : numbers.messages ? `In the next 7 days: ${count(numbers.messages, "message")} to ${count(numbers.guests, "guest")}. Nothing from before now is sent.`
              : "No messages are due in the next 7 days. Nothing from before now is sent."}
          </DialogDescription>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">Confirmations, changes and cancellations also go, as they happen.</p>
        <DialogFooter>
          <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>Not now</Button>
          <Button type="button" className="min-h-11" disabled={!numbers || busy} onClick={() => void onStart()}>
            {!numbers || busy ? <Spinner label={busy ? "Starting" : "Counting"} className="text-current" /> : null}Start sending
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Each guest with their messages, those that go first. */
function Preview() {
  const rows = useUpcoming(true);
  const [all, setAll] = useState(false);
  if (!rows) return <p role="status" className="flex items-center gap-2 border-t border-border pt-4 text-sm text-muted-foreground"><Spinner label="Loading" />Loading the next 7 days…</p>;
  const guests = [...rows.reduce((map, row) => {
    const entry = map.get(row.guest) ?? [];
    map.set(row.guest, [...entry, ...row.messages.map((message) => ({ ...message, id: `${row.key}:${message.message}:${message.at ?? message.planned}` }))]);
    return map;
  }, new Map<string, (ComingGuest["messages"][number] & { id: string })[]>())];
  const first = (messages: { at: number | null; planned: number | null }[]) => Math.min(...messages.map((item) => item.at ?? item.planned ?? Infinity));
  guests.sort(([, a], [, b]) => first(a) - first(b));
  const { messages } = totals(rows);
  return (
    <section aria-label="Next 7 days" className="grid gap-3 border-t border-border pt-4">
      <h4 className="text-[15px] font-semibold">Next 7 days: {count(messages, "message")}</h4>
      {guests.length === 0 ? <p className="text-sm text-muted-foreground">Nothing with a set time is due.</p> : (
        <ul className="grid gap-3">
          {(all ? guests : guests.slice(0, SHOWN)).map(([guest, list]) => (
            <li key={guest} className="min-w-0 text-sm">
              <p className="break-words font-medium">{guest}</p>
              <ul className="mt-1 grid gap-1">
                {list.sort((a, b) => (a.at ?? a.planned ?? 0) - (b.at ?? b.planned ?? 0)).map((item) => (
                  <li key={item.id} className="flex flex-wrap justify-between gap-x-4 text-muted-foreground">
                    <span>{MESSAGE_NAMES[item.message]}</span>
                    <span>{item.at !== null ? staffDateTime(item.at) : `Not sent: ${reasonWords(item.note)}`}</span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
      {!all && guests.length > SHOWN ? <Button type="button" variant="outline" className="min-h-11 justify-self-start" onClick={() => setAll(true)}>Show all {guests.length} guests</Button> : null}
    </section>
  );
}

/** Messages that came due during a pause. */
function HeldList({ paused, readOnly }: { paused: boolean; readOnly: boolean }) {
  const problems = useQuery(api.notifications.admin.problems, useForReach({}));
  const decide = useMutation(api.notifications.admin.decideHeld);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (problems === undefined) return <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner label="Loading" />Loading waiting messages…</p>;
  const held: Held[] = problems.held;
  if (!held.length) return paused ? <p className="border-t border-border pt-4 text-sm text-muted-foreground">No message is waiting.</p> : null;
  // The server may send the list in parts.
  const more = "more" in problems && Boolean(problems.more);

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

  return (
    <section aria-label="Waiting messages" className="grid gap-3 border-t border-border pt-4">
      <h4 className="text-[15px] font-semibold">{count(held.length, "message")} waiting{more ? ", and more" : ""}</h4>
      {paused ? <p className="text-sm text-muted-foreground">Resume sending to send them.</p> : <p className="text-sm text-muted-foreground">They came due during the pause. Choose what happens.</p>}
      {!readOnly ? (
        <div className="flex flex-wrap gap-2">
          {!paused ? <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => void choose(held.map((job) => job.id), true)}>Send all {held.length}</Button> : null}
          <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => void choose(held.map((job) => job.id), false)}>Don&apos;t send any</Button>
        </div>
      ) : null}
      {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
      <ul className="grid gap-2">
        {held.map((job) => (
          <li key={job.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3 text-sm">
            <span className="min-w-0">
              <span className="block break-words font-medium">{job.guestName}</span>
              <span className="text-muted-foreground">{MESSAGE_NAMES[job.message]} · due {staffDateTime(job.at)}</span>
            </span>
            {!readOnly ? (
              <span className="flex gap-2">
                {!paused ? <Button type="button" variant="outline" className="min-h-11" disabled={busy} aria-label={`Send now: ${MESSAGE_NAMES[job.message]} for ${job.guestName}`} onClick={() => void choose([job.id], true)}>Send now</Button> : null}
                <Button type="button" variant="outline" className="min-h-11" disabled={busy} aria-label={`Don't send: ${MESSAGE_NAMES[job.message]} for ${job.guestName}`} onClick={() => void choose([job.id], false)}>Don&apos;t send</Button>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
