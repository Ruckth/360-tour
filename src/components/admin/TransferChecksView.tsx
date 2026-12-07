"use client";

import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useMutation, useQuery } from "convex/react";
import { useState, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { parseMoneyInput } from "@/lib/money-input";
import { errorText } from "@/lib/staff-bookings";
import { staffDateTime } from "@/lib/staff-time";

type Queue = FunctionReturnType<typeof api.bookings.transferChecks.queue>;
type Row = Queue["waiting"][number];

const baht = (minor: number) => `฿${(minor / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const CLOSED: Record<NonNullable<Row["closeReason"]>, string> = {
  not_found: "Not found by staff",
  deadline: "Check window ended",
  not_sent: "Guest never sent it",
  card_chosen: "Guest paid by card",
  stay_changed: "Stay changed",
};

/** A `datetime-local` value for a time in this browser's zone, and back. */
const localInput = (ms: number) => new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
const fromLocalInput = (value: string) => (value ? new Date(value).getTime() : NaN);

/**
 * W1a guest bank transfers for the till: staff look for each credit on the bank statement, then
 * confirm it ("Money found", which posts it in the till and issues the receipt) or release it.
 */
export function TransferChecksView() {
  const queue = useQuery(api.bookings.transferChecks.queue, {});
  if (queue === undefined) return <div className="flex justify-center p-8"><Spinner /></div>;
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6 p-4 md:p-6">
      <header className="space-y-1">
        <h1 className="text-xl font-semibold">Guest transfers</h1>
        <p className="text-sm text-muted-foreground">
          Find each credit on the bank statement. Match by booking reference, exact amount and time; the QR carries no reference.
        </p>
      </header>
      {!queue.tillReady && (
        <Alert><AlertDescription>
          This till takes payments through the new payments panel, which cannot confirm guest transfers yet. Close open checks and record any money as an exception.
        </AlertDescription></Alert>
      )}
      <Section title="To check" empty="No transfers waiting." rows={queue.waiting} render={row => <WaitingRow key={row.checkId} row={row} tillReady={queue.tillReady} />} />
      <Section title="Not sent yet" empty="No guest has transfer details open." rows={queue.notSent} render={row => <NotSentRow key={row.checkId} row={row} />} />
      <Section title="Money to resolve" empty="Nothing to resolve." rows={queue.exceptions} render={row => <ExceptionRow key={row.checkId} row={row} />} />
      <Section title="Recent" empty="No recent outcomes." rows={queue.recent} render={row => <RecentRow key={row.checkId} row={row} />} />
    </div>
  );
}

function Section({ title, empty, rows, render }: { title: string; empty: string; rows: Row[]; render: (row: Row) => React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{title} <span className="tabular-nums">({rows.length})</span></h2>
      {rows.length ? <ul className="divide-y rounded-lg border">{rows.map(render)}</ul> : <p className="text-sm text-muted-foreground">{empty}</p>}
    </section>
  );
}

function Summary({ row }: { row: Row }) {
  return (
    <div className="min-w-0 space-y-0.5">
      <p className="font-medium"><span className="font-mono">{row.reference}</span> · {row.guestName}</p>
      <p className="text-sm text-muted-foreground">
        {row.propertyName ?? "Villa"}{row.checkIn ? ` · ${row.checkIn} → ${row.checkOut}` : ""} · {row.bank}
      </p>
      <p className="text-sm"><span className="font-semibold tabular-nums">{baht(row.amountMinor)}</span>{" "}
        {row.submittedAt ? <span className="text-muted-foreground">sent {staffDateTime(row.submittedAt)} · check by {staffDateTime(row.deadlineAt ?? row.dueAt)}</span>
          : <span className="text-muted-foreground">opened {staffDateTime(row.createdAt)} · closes {staffDateTime(row.dueAt)}</span>}
      </p>
    </div>
  );
}

function WaitingRow({ row, tillReady }: { row: Row; tillReady: boolean }) {
  const settle = useMutation(api.pos.commands.settleOrder.settleTransferCheck);
  const release = useMutation(api.bookings.transferChecks.release);
  const [open, setOpen] = useState(false);
  const [credit, setCredit] = useState("");
  const [amount, setAmount] = useState((row.amountMinor / 100).toFixed(2));
  const [receivedAt, setReceivedAt] = useState(() => localInput(Date.now()));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (row.bookingRevision === null) return;
    setBusy(true);
    setMessage(null);
    try {
      const result = await settle({
        checkId: row.checkId, expectedBookingRevision: row.bookingRevision, amountMinor: parseMoneyInput(amount),
        creditReference: credit, receivedAt: fromLocalInput(receivedAt), ...(note.trim() ? { note } : {}),
      });
      setMessage(`Paid. Receipt R-${String(result.receiptNumber).padStart(6, "0")}.`);
    } catch (error) {
      setMessage(errorText(error, "Could not confirm this transfer."));
    } finally {
      setBusy(false);
    }
  }

  async function notFound() {
    setBusy(true);
    try {
      await release({ checkId: row.checkId as Id<"guestTransferChecks"> });
    } catch (error) {
      setMessage(errorText(error, "Could not release this check."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="space-y-3 p-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <Summary row={row} />
        <div className="flex gap-2">
          <Button size="sm" disabled={busy || !tillReady || !row.stayStillHeld} onClick={() => setOpen(!open)}>Money found</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={notFound}>Not found</Button>
        </div>
      </div>
      {open && (
        <form onSubmit={confirm} className="grid gap-3 rounded-md bg-muted/40 p-3 sm:grid-cols-2">
          <div className="space-y-1"><Label htmlFor={`credit-${row.checkId}`}>Bank reference of the credit</Label>
            <Input id={`credit-${row.checkId}`} value={credit} onChange={e => setCredit(e.target.value)} required autoComplete="off" /></div>
          <div className="space-y-1"><Label htmlFor={`amount-${row.checkId}`}>Amount received (THB)</Label>
            <Input id={`amount-${row.checkId}`} value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal" required /></div>
          <div className="space-y-1"><Label htmlFor={`at-${row.checkId}`}>Arrived at</Label>
            <Input id={`at-${row.checkId}`} type="datetime-local" value={receivedAt} onChange={e => setReceivedAt(e.target.value)} required /></div>
          <div className="space-y-1"><Label htmlFor={`note-${row.checkId}`}>Note (optional)</Label>
            <Input id={`note-${row.checkId}`} value={note} onChange={e => setNote(e.target.value)} maxLength={500} /></div>
          <p className="text-sm text-muted-foreground sm:col-span-2">Posts {baht(row.amountMinor)} as a bank transfer in the till and issues the receipt. The stay’s till bill must hold only the room charge.</p>
          <Button type="submit" disabled={busy || !credit.trim()} className="sm:col-span-2">Confirm and issue receipt</Button>
        </form>
      )}
      {message && <p role="status" className="text-sm">{message}</p>}
    </li>
  );
}

function NotSentRow({ row }: { row: Row }) {
  const release = useMutation(api.bookings.transferChecks.release);
  const [busy, setBusy] = useState(false);
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 p-3">
      <Summary row={row} />
      <Button size="sm" variant="outline" disabled={busy} onClick={async () => {
        setBusy(true);
        try { await release({ checkId: row.checkId }); } finally { setBusy(false); }
      }}>Close</Button>
    </li>
  );
}

function RecentRow({ row }: { row: Row }) {
  const record = useMutation(api.bookings.transferChecks.recordException);
  const [open, setOpen] = useState(false);
  const [credit, setCredit] = useState("");
  const [amount, setAmount] = useState("");
  const [receivedAt, setReceivedAt] = useState(() => localInput(Date.now()));
  const [note, setNote] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      await record({ checkId: row.checkId, creditReference: credit, amountMinor: parseMoneyInput(amount), receivedAt: fromLocalInput(receivedAt), note });
      setOpen(false);
    } catch (error) {
      setMessage(errorText(error, "Could not record this money."));
    }
  }

  return (
    <li className="space-y-3 p-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <Summary row={row} />
        <div className="flex items-center gap-2">
          {row.state === "confirmed"
            ? <Badge variant="secondary">Paid{row.receiptNumber ? ` · ${row.receiptNumber}` : ""}</Badge>
            : <Badge variant="outline">{row.closeReason ? CLOSED[row.closeReason] : "Closed"}</Badge>}
          {row.state === "closed" && !row.credit && <Button size="sm" variant="outline" onClick={() => setOpen(!open)}>Money arrived</Button>}
        </div>
      </div>
      {open && (
        <form onSubmit={submit} className="grid gap-3 rounded-md bg-muted/40 p-3 sm:grid-cols-2">
          <div className="space-y-1"><Label htmlFor={`x-credit-${row.checkId}`}>Bank reference of the credit</Label>
            <Input id={`x-credit-${row.checkId}`} value={credit} onChange={e => setCredit(e.target.value)} required autoComplete="off" /></div>
          <div className="space-y-1"><Label htmlFor={`x-amount-${row.checkId}`}>Amount received (THB)</Label>
            <Input id={`x-amount-${row.checkId}`} value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal" required /></div>
          <div className="space-y-1"><Label htmlFor={`x-at-${row.checkId}`}>Arrived at</Label>
            <Input id={`x-at-${row.checkId}`} type="datetime-local" value={receivedAt} onChange={e => setReceivedAt(e.target.value)} required /></div>
          <div className="space-y-1"><Label htmlFor={`x-note-${row.checkId}`}>What happened</Label>
            <Input id={`x-note-${row.checkId}`} value={note} onChange={e => setNote(e.target.value)} required minLength={3} maxLength={500} /></div>
          <Button type="submit" className="sm:col-span-2">Keep on the list to resolve</Button>
          {message && <p role="status" className="text-sm sm:col-span-2">{message}</p>}
        </form>
      )}
    </li>
  );
}

function ExceptionRow({ row }: { row: Row }) {
  const resolve = useMutation(api.bookings.transferChecks.resolveException);
  const [note, setNote] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  return (
    <li className="space-y-2 p-3">
      <Summary row={row} />
      {row.credit && (
        <p className="text-sm">Arrived {baht(row.credit.amountMinor)} at {staffDateTime(row.credit.receivedAt)} · ref <span className="font-mono">{row.credit.reference}</span>{row.credit.note ? ` · ${row.credit.note}` : ""}</p>
      )}
      <form className="flex flex-wrap gap-2" onSubmit={async event => {
        event.preventDefault();
        try { await resolve({ checkId: row.checkId, note }); } catch (error) { setMessage(errorText(error, "Could not resolve this.")); }
      }}>
        <Input aria-label="How it was resolved" placeholder="Refunded, or applied to a new booking…" value={note} onChange={e => setNote(e.target.value)} className="min-w-0 flex-1" required minLength={3} maxLength={500} />
        <Button type="submit" size="sm">Resolved</Button>
      </form>
      {message && <p role="status" className="text-sm">{message}</p>}
    </li>
  );
}
