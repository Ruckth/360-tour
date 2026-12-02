"use client";

import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { addDays } from "convex/shared/dates";
import { useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MoreMenu } from "@/components/ui/more-menu";
import { Textarea } from "@/components/ui/textarea";
import { useResortBusinessDate, errorText } from "@/lib/staff-bookings";
import { CHANNEL_LABELS, type ConsentChannel } from "convex/shared/customerConsent";
import { itemRef, outcomesFor, type ChaseItem, type Outcome } from "./customer-chase";
import { resortDateLabel } from "./customer-value";

type Dialogs = "outcome" | "snooze" | null;

/** One write at a time, with its error kept for the dialog or row that started it. */
function useChaseWrite(onSaved: (message: string) => void) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const busy = useRef(false);
  async function run(task: () => Promise<unknown>, success: string) {
    if (busy.current) return false;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      await task();
      onSaved(success);
      return true;
    } catch (err) {
      setError(errorText(err, "Couldn't save this. Try again."));
      return false;
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return { pending, error, setError, run };
}

/**
 * A To chase item's actions: Claim (assign to me), Snooze (move the due date), Log outcome, and Mark done
 * (manual follow-ups and outreach; balances and expiries clear when paid, used or ended). Each write sends the
 * state the screen showed, so a change made meanwhile is refused with a message to check again.
 * `outcomeButton`: show Log outcome as a button (the row's single next action) as well as in the menu.
 */
export function ChaseItemActions({ customerId, item, name, onSaved, outcomeButton = false }: {
  customerId: Id<"customers">; item: ChaseItem; name: string; onSaved: (message: string) => void; outcomeButton?: boolean;
}) {
  const update = useMutation(api.pos.customerFollowUps.updateChaseItem);
  const { pending, error, setError, run } = useChaseWrite(onSaved);
  const [dialog, setDialog] = useState<Dialogs>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const outcomeRef = useRef<HTMLButtonElement>(null);
  const opener = useRef<RefObject<HTMLButtonElement | null>>(menuButton);
  // A dialog sends the item and revision it was opened on, so a change made while it is open is refused, not overwritten.
  const [shown, setShown] = useState(() => itemRef(item));
  const send = (action: Parameters<typeof update>[0]["action"], success: string, ref = itemRef(item)) => run(() => update({ customerId, ...ref, action }), success);
  const open = (next: Exclude<Dialogs, null>, from: RefObject<HTMLButtonElement | null>) => { opener.current = from; setShown(itemRef(item)); setError(""); setDialog(next); };
  const close = () => { if (!pending) setDialog(null); };
  const done = async (task: Promise<boolean>) => { if (await task) setDialog(null); };

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      {outcomeButton ? <Button ref={outcomeRef} variant="outline" disabled={pending} onClick={() => open("outcome", outcomeRef)}>Log outcome</Button> : null}
      <MoreMenu
        buttonRef={menuButton}
        label={`More actions: ${item.reason}, ${name}`}
        disabled={pending}
        items={[
          { label: "Assign to me", hidden: item.mine, onSelect: () => void send({ type: "claim" }, "Assigned to you.") },
          { label: "Snooze…", onSelect: () => open("snooze", menuButton) },
          { label: "Log outcome…", onSelect: () => open("outcome", menuButton) },
          { label: "Mark done", hidden: item.kind !== "manual" && item.kind !== "outreach", onSelect: () => void send({ type: "done" }, item.kind === "outreach" ? "Outreach done." : "Follow-up done.") },
        ]}
      />
      {error && !dialog ? <p role="alert" className="basis-full text-xs text-destructive [overflow-wrap:anywhere]">{error}</p> : null}
      <Dialog open={dialog !== null} onOpenChange={(next) => { if (!next) close(); }}>
        <DialogContent className="max-sm:px-4" onCloseAutoFocus={(event) => { event.preventDefault(); opener.current.current?.focus(); }}>
          {dialog === "outcome" ? (
            <OutcomeForm item={item} name={name} pending={pending} error={error} onCancel={close}
              onSave={(outcome, note, channel) => void done(send({ type: "outcome", outcome, ...(note ? { note } : {}), ...(channel ? { channel } : {}) }, "Outcome saved.", shown))} />
          ) : dialog === "snooze" ? (
            <SnoozeForm name={name} due={item.due} until={item.until} pending={pending} error={error} onCancel={close} onSave={(until) => void done(send({ type: "snooze", until }, "Due date moved.", shown))} />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * What happened when staff followed up: one outcome, and a note (required for Other). Outreach also
 * says which channel was used, from the ones the guest agreed to (the server checks consent again).
 */
export function OutcomeForm({ item, name, pending, error, onCancel, onSave }: {
  item: Pick<ChaseItem, "reason" | "kind" | "channels">; name: string; pending: boolean; error: string; onCancel: () => void;
  onSave: (outcome: Outcome, note: string, channel: ConsentChannel | null) => void;
}) {
  const outreach = item.kind === "outreach";
  const channels = outreach ? item.channels ?? [] : [];
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [channel, setChannel] = useState<ConsentChannel | null>(channels.length === 1 ? channels[0] : null);
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState("");
  const noteId = useId();
  const legendId = useId();
  const channelLegendId = useId();
  function submit(event: FormEvent) {
    event.preventDefault();
    if (outreach && !channels.length) return setProblem("This guest hasn't agreed to any channel. Record their consent first.");
    if (outreach && !channel) return setProblem("Choose the channel you used.");
    if (!outcome) return setProblem("Choose what happened.");
    if (outcome === "other" && !note.trim()) return setProblem("Add a note saying what happened.");
    setProblem("");
    onSave(outcome, note.trim(), outreach ? channel : null);
  }
  const shown = problem || error;
  return (
    <form onSubmit={submit} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Log outcome</DialogTitle>
        <DialogDescription>{item.reason} · {name}</DialogDescription>
      </DialogHeader>
      {outreach ? (
        channels.length ? (
          <fieldset aria-labelledby={channelLegendId} className="grid gap-2">
            <legend id={channelLegendId} className="text-sm font-medium">Channel used</legend>
            <p className="text-xs text-muted-foreground">Only channels this guest agreed to for marketing.</p>
            <div className="grid grid-cols-1 gap-2 min-[360px]:grid-cols-2">
              {channels.map((option) => (
                <label key={option} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border px-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring sm:px-3">
                  <input type="radio" name="channel" value={option} checked={channel === option} onChange={() => setChannel(option)} className="size-4 shrink-0" />
                  {CHANNEL_LABELS[option]}
                </label>
              ))}
            </div>
          </fieldset>
        ) : <p className="text-sm text-muted-foreground">This guest hasn&apos;t agreed to marketing on any channel now. Record their consent on the profile before contacting them.</p>
      ) : null}
      <fieldset aria-labelledby={legendId} className="grid gap-2">
        <legend id={legendId} className="text-sm font-medium">What happened?</legend>
        <div className="grid grid-cols-1 gap-2 min-[360px]:grid-cols-2">
          {outcomesFor(item.kind).map((option) => (
            <label key={option.value} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border px-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring sm:px-3">
              <input type="radio" name="outcome" value={option.value} checked={outcome === option.value} onChange={() => setOutcome(option.value)} className="size-4 shrink-0" />
              {option.label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-1">
        <Label htmlFor={noteId}>Note {outcome === "other" ? "" : <span className="font-normal text-muted-foreground">(optional)</span>}</Label>
        <Textarea id={noteId} value={note} maxLength={500} rows={3} onChange={(event) => setNote(event.target.value)} />
      </div>
      {shown ? <p role="alert" className="text-sm text-destructive">{shown}</p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save outcome"}</Button>
      </div>
    </form>
  );
}

/** `until`: outreach's last useful day (the review window, the occasion, the return offer's 30 days); a snooze can't pass it. */
export function SnoozeForm({ name, due, until: lastDay, pending, error, onCancel, onSave }: { name: string; due: string; until: string | null; pending: boolean; error: string; onCancel: () => void; onSave: (until: string) => void }) {
  const today = useResortBusinessDate();
  // After today and after the current due date: a snooze only moves the due date later (the server checks it too).
  const earliest = addDays(due > today ? due : today, 1);
  const yearAhead = addDays(today, 365);
  const latest = lastDay && lastDay < yearAhead ? lastDay : yearAhead;
  const [until, setUntil] = useState(earliest);
  const id = useId();
  const hintId = useId();
  if (earliest > latest) return (
    <div className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Snooze</DialogTitle>
        <DialogDescription>This can&apos;t be snoozed: its last useful day is {resortDateLabel(latest)}.</DialogDescription>
      </DialogHeader>
      <div className="flex justify-end"><Button type="button" variant="outline" onClick={onCancel}>Close</Button></div>
    </div>
  );
  return (
    <form onSubmit={(event) => { event.preventDefault(); onSave(until); }} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Snooze</DialogTitle>
        <DialogDescription>Moves the due date for {name} to the day you choose. It stays in To chase under Upcoming until then.</DialogDescription>
      </DialogHeader>
      <div className="grid gap-1">
        <Label htmlFor={id}>New due date</Label>
        <Input id={id} type="date" required min={earliest} max={latest} value={until} aria-describedby={lastDay ? hintId : undefined} onChange={(event) => setUntil(event.target.value)} className="h-11" />
        {lastDay ? <p id={hintId} className="text-xs text-muted-foreground">Last useful day: {resortDateLabel(lastDay)}. It closes after that.</p> : null}
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={pending || !until}>{pending ? "Saving…" : "Move due date"}</Button>
      </div>
    </form>
  );
}

/** A manual follow-up from the profile: what to do, when, and whether it is yours. */
export function AddFollowUpForm({ customerId, onCancel, onSaved }: { customerId: Id<"customers">; onCancel: () => void; onSaved: (message: string) => void }) {
  const add = useMutation(api.pos.customerFollowUps.addFollowUp);
  const today = useResortBusinessDate();
  const { pending, error, run } = useChaseWrite(onSaved);
  const [title, setTitle] = useState("");
  const [due, setDue] = useState(today);
  const [mine, setMine] = useState(true);
  const titleId = useId();
  const dueId = useId();
  return (
    <form onSubmit={(event) => { event.preventDefault(); void run(() => add({ customerId, title: title.trim(), due, assignToMe: mine }), "Follow-up added."); }} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Add follow-up</DialogTitle>
        <DialogDescription>It shows in To chase on its due date.</DialogDescription>
      </DialogHeader>
      <div className="grid gap-1">
        <Label htmlFor={titleId}>What to do</Label>
        <Input id={titleId} required maxLength={200} value={title} placeholder="Call about the airport transfer" onChange={(event) => setTitle(event.target.value)} className="h-11" />
      </div>
      <div className="grid gap-1">
        <Label htmlFor={dueId}>Due</Label>
        <Input id={dueId} type="date" required min={today} max={addDays(today, 365)} value={due} onChange={(event) => setDue(event.target.value)} className="h-11" />
      </div>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={mine} onChange={(event) => setMine(event.target.checked)} className="size-4" />
        Assign to me
      </label>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={pending || !title.trim()}>{pending ? "Adding…" : "Add follow-up"}</Button>
      </div>
    </form>
  );
}
