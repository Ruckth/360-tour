import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { formatReceiptNumber } from "convex/shared/orderMath";
import type { FunctionReturnType } from "convex/server";
import { useMutation } from "convex/react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { adminTillOnly, CASHIER_HOME } from "@/components/admin/admin-access";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { useStaffAccess } from "@/components/admin/staff-access";
import { waitedWords, waitsLong } from "@/components/admin/waiting-transfers";
import { paymentDateInput, paymentDateValue } from "@/components/checkout/payment-time";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Toast, useToast } from "@/components/ui/toast";
import { useNow } from "@/lib/staff-bookings";
import { useKeptQuery } from "@/shared/convex/kept-queries";
import { cn } from "@/lib/utils";
import { parseMoneyInput } from "@/lib/money-input";
import { errorText } from "@/shared/format/errors";
import { staffDate, staffDateTime, staffTime } from "@/shared/format/dates";
import { formatMoney } from "@/shared/format";

type Queue = FunctionReturnType<typeof api.bookings.transferChecks.queue>;
type Row = Queue["waiting"][number];
type Credit = Queue["exceptions"][number];

const baht = (minor: number) => formatMoney(minor, "THB", { decimals: "always" });

const CLOSED: Record<NonNullable<Row["closeReason"]>, string> = {
  not_found: "Not found by staff",
  deadline: "Check window ended",
  not_sent: "Guest never sent it",
  card_chosen: "Guest paid by card",
  stay_changed: "Stay changed",
};

/**
 * W1a guest bank transfers for the till: staff look for each credit on the bank statement, then
 * confirm it ("Money found", which posts it in the till and issues the receipt) or release it.
 * Money no check posted is recorded to resolve, by staff who can manage bookings.
 */
export function TransferChecksView({ linked }: { linked?: string }) {
  const queue = useKeptQuery(api.bookings.transferChecks.queue, {});
  const access = useStaffAccess();
  const canRecord = access.capabilities.bookings;
  const toast = useToast();
  // Folded, unless what was just answered stands there: that is where a slip is put right.
  const [recentOpen, setRecentOpen] = useState<boolean | null>(null);
  if (queue === undefined) return <div className="flex justify-center p-8"><Spinner /></div>;
  // Switched off with nothing left over: say so, rather than show only empty lists.
  const idle = !queue.offered && !queue.waiting.length && !queue.notSent.length && !queue.exceptions.length;
  const answered = (text: string) => { toast.show(text); setRecentOpen(true); };
  const gone = linked && ![...queue.waiting, ...queue.notSent].some(row => row.checkId === linked);
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6 p-4 md:p-6">
      <header className="space-y-1">
        {/* A till-only cashier has no navigation: this is their way back. */}
        {adminTillOnly(access) ? <ButtonLink href={CASHIER_HOME} variant="ghost" size="sm" className="-ms-3 mb-2">Back to the till</ButtonLink> : null}
        <h1 className="text-xl font-semibold">Guest transfers</h1>
      </header>
      {idle ? (
        <p role="status" className="text-sm font-medium">Guest bank transfer is off. Nothing to check.</p>
      ) : null}
      {gone ? <p role="status" className="text-sm font-medium">This transfer is answered. See Recent.</p> : null}
      {idle || queue.waiting.length ? null : <p className="text-sm text-muted-foreground">No transfers waiting.</p>}
      <Section title="To check" count={queue.waiting.length}>
        {queue.waiting.map((row, index) => <WaitingRow key={row.checkId} row={row} next={index === 0} linked={row.checkId === linked} report={answered} />)}
      </Section>
      <Section title="Not sent yet" count={queue.notSent.length}>
        {queue.notSent.map(row => <NotSentRow key={row.checkId} row={row} report={answered} />)}
      </Section>
      <Section title="Money to resolve" count={queue.exceptions.length} action={canRecord && <UnmatchedMoney />}>
        {queue.exceptions.map(credit => <CreditRow key={credit.creditId} credit={credit} canResolve={canRecord} />)}
      </Section>
      {queue.recent.length ? (
        <Disclosure label={<span className="text-base font-semibold">Recent</span>} hint={queue.recent.length} lazy="first-open" open={recentOpen ?? Boolean(gone)} onOpenChange={setRecentOpen}>
          <ul className="divide-y divide-border border-y border-border">{queue.recent.map(row => <RecentRow key={row.checkId} row={row} canRecord={canRecord} report={toast.show} />)}</ul>
        </Disclosure>
      ) : null}
      <Toast {...toast} />
    </div>
  );
}

/** A list with its heading, or nothing without rows. Its `action` stays where it is either way, with what is typed in it. */
function Section({ title, count, action, children }: { title: string; count: number; action?: React.ReactNode; children: React.ReactNode }) {
  if (!count && !action) return null;
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {count ? <h2 className="text-base font-semibold">{title} <span className="tabular-nums">({count})</span></h2> : null}
        {action}
      </div>
      {count ? <ul className="divide-y divide-border border-y border-border">{children}</ul> : null}
    </section>
  );
}

/** When the money can have arrived: not before the guest saw the details, and for a bill not after its check window. */
function arrivalWindow(row: Row) {
  const from = staffDateTime(row.createdAt), until = row.obligation === "order" ? row.deadlineAt ?? row.dueAt : null;
  if (until === null) return `${from} or later`;
  return `${from} – ${staffDate(until) === staffDate(row.createdAt) ? staffTime(until) : staffDateTime(until)}`;
}

/** The line to look for on the bank statement, drawn as one: when, what it can't say, and the exact amount. */
function StatementLine({ row }: { row: Row }) {
  return (
    <div className="space-y-2 rounded-lg bg-muted/50 p-3 text-sm" data-statement-line="">
      <p className="text-muted-foreground [overflow-wrap:anywhere]">Look for this line · {row.bank}</p>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-y border-dashed border-foreground/30 py-2">
        <p><mark className="rounded bg-gold/20 px-1.5 py-0.5 font-medium text-foreground tabular-nums">{arrivalWindow(row)}</mark></p>
        <p><mark className="rounded bg-gold/20 px-1.5 py-0.5 text-lg font-semibold whitespace-nowrap text-foreground tabular-nums">{baht(row.amountMinor)}</mark></p>
        <p className="basis-full text-muted-foreground">No reference, unless the guest typed <span className="font-mono">{row.reference}</span></p>
      </div>
    </div>
  );
}

/** `drawn`: its amount and bank stand in the statement line under it. */
function Summary({ row, drawn }: { row: Row; drawn?: boolean }) {
  const now = useNow();
  const open = row.state === "reserved" || row.state === "submitted";
  const long = row.submittedAt !== null && waitsLong(row.submittedAt, now);
  return (
    <div className="min-w-0 space-y-0.5">
      <p className="font-medium"><span className="font-mono">{row.reference}</span> · {row.guestName}</p>
      <p className="text-sm text-muted-foreground">
        {row.propertyName ?? "Villa"}{row.checkIn ? ` · ${row.checkIn} → ${row.checkOut}` : ""}{drawn ? "" : ` · ${row.bank}`}
      </p>
      <p className="text-sm">{drawn ? null : <><span className="font-semibold tabular-nums">{baht(row.amountMinor)}</span>{" "}</>}
        {row.submittedAt ? <span className="text-muted-foreground">sent {staffDateTime(row.submittedAt)}
          {/* A stay waits until someone answers, whatever the clock says; a bill's transfer closes by itself. */}
          {row.state === "submitted" ? <> · <span data-waits-long={long ? "" : undefined} className={long ? "font-semibold text-destructive" : undefined}>{waitedWords(row.submittedAt, now)}</span></> : null}
          {row.obligation === "order" ? ` · check by ${staffDateTime(row.deadlineAt ?? row.dueAt)}` : ""}</span>
          : <span className="text-muted-foreground">opened {staffDateTime(row.createdAt)} · closes {staffDateTime(row.dueAt)}</span>}
      </p>
      {open && row.stayChanged && <p className="text-sm text-muted-foreground">The stay was edited after the guest opened this transfer.</p>}
      {open && row.owedMinor !== null && row.owedMinor !== row.amountMinor && (
        <p className="text-sm text-destructive">
          {row.state === "submitted"
            ? `The stay now owes ${baht(row.owedMinor)} after a card refund, so this transfer cannot be confirmed as it is. Close it and record the money to resolve.`
            : `The stay now owes ${baht(row.owedMinor)} after a card refund, so this transfer cannot be confirmed as it is. Close it, or it will close when the guest taps "I've sent it".`}
        </p>
      )}
    </div>
  );
}

/**
 * Releases a check after asking, naming the guest and amount. Whether closing also cancels the stay is
 * decided from the clock when the button is pressed (a query does not re-run as time passes), and the
 * page then reports what the server actually did.
 */
function useReleaseCheck(report: (text: string) => void) {
  const confirm = useConfirm();
  const release = useMutation(api.bookings.transferChecks.release);
  return async (row: Row, note = "") => {
    const sent = row.state === "submitted";
    const amountChanged = row.owedMinor !== null && row.owedMinor !== row.amountMinor;
    const cancelsStay = row.releasesStayAt !== null && Date.now() >= row.releasesStayAt;
    const confirmed = await confirm({
      title: sent ? `No ${baht(row.amountMinor)} from ${row.guestName} on the statement?` : `Close ${row.guestName}’s unsent transfer?`,
      description: cancelsStay
        ? "The stay’s date hold has ended, so this also cancels the stay and frees its dates."
        : sent
          ? amountChanged
            ? "The guest is told the stay changed and can pay another way. The stay keeps its dates."
            : "The guest is told the transfer was not found and can pay another way. The stay keeps its dates."
          : "The guest can still pay another way or open the transfer again. The stay keeps its dates.",
      confirmLabel: sent ? (amountChanged ? "Close" : "Not found") : "Close",
      destructive: cancelsStay,
    });
    if (!confirmed) return false;
    const result = await release({ checkId: row.checkId, ...(note.trim() ? { note: note.trim() } : {}) });
    report(!result.released ? `${row.guestName}’s transfer was already closed.`
      : result.stayCancelled ? `Closed. ${row.guestName}’s date hold had ended, so the stay was cancelled and its dates freed.`
        : `Closed. ${row.guestName}’s stay keeps its dates.`);
    return true;
  };
}

/** `next`: the one waited for longest, whose button is the page's next step. */
function WaitingRow({ row, next, linked, report }: { row: Row; next: boolean; linked: boolean; report: (text: string) => void }) {
  const settle = useMutation(api.pos.commands.settleOrder.settleTransferCheck);
  const releaseCheck = useReleaseCheck(report);
  const [panel, setPanel] = useState<"found" | "notFound" | null>(null);
  const [searched, setSearched] = useState("");
  const [credit, setCredit] = useState("");
  const [amount, setAmount] = useState((row.amountMinor / 100).toFixed(2));
  const [receivedAt, setReceivedAt] = useState(() => paymentDateInput(Date.now()));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const item = useRef<HTMLLIElement>(null);
  useEffect(() => { if (linked) item.current?.scrollIntoView({ block: "center" }); }, [linked]);
  const stay = row.obligation === "stay";
  const received = parseMoneyInput(amount);
  const entered = Number.isSafeInteger(received) && received > 0;
  // Below zero: less than asked arrived. A bill takes the exact amount only.
  const difference = entered ? received - row.amountMinor : 0;

  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (row.bookingRevision === null) return;
    const at = paymentDateValue(receivedAt);
    if (at === null) return setMessage("Enter when the money arrived.");
    setBusy(true);
    setMessage(null);
    try {
      const result = await settle({
        checkId: row.checkId, expectedBookingRevision: row.bookingRevision, amountMinor: received,
        creditReference: credit, receivedAt: at, ...(note.trim() ? { note } : {}), ...(difference ? { otherAmount: true } : {}),
      });
      // The row leaves this list at once, so the page says it.
      report(result.receiptNumber !== null ? `Paid. Receipt ${formatReceiptNumber(result.receiptNumber)}.`
        : difference < 0 ? `Part paid. ${baht(-difference)} is left to pay.` : "Paid. Posted to the stay.");
    } catch (error) {
      setMessage(errorText(error, "Could not confirm this transfer."));
    } finally {
      setBusy(false);
    }
  }

  async function notFound(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await releaseCheck(row, searched);
    } catch (error) {
      setMessage(errorText(error, "Could not release this check."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li ref={item} data-check="" data-linked={linked ? "" : undefined} className={cn("space-y-3 py-4", linked && "border-s-4 border-s-gold-text ps-3")}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <Summary row={row} drawn />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={next && !panel ? "default" : "secondary"} disabled={busy || !row.stayStillHeld} aria-expanded={panel === "found"} onClick={() => setPanel(panel === "found" ? null : "found")}>Money found</Button>
          <Button size="sm" variant="ghost" disabled={busy} aria-expanded={panel === "notFound"} onClick={() => setPanel(panel === "notFound" ? null : "notFound")}>Not found</Button>
        </div>
      </div>
      <StatementLine row={row} />
      {panel === "notFound" && (
        <form onSubmit={notFound} className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 space-y-1"><Label htmlFor={`searched-${row.checkId}`}>What you checked (optional)</Label>
            <Input id={`searched-${row.checkId}`} value={searched} onChange={e => setSearched(e.target.value)} maxLength={500} placeholder="Statement and time range" /></div>
          <Button type="submit" variant="secondary" disabled={busy}>Release this transfer</Button>
        </form>
      )}
      {panel === "found" && (
        <form onSubmit={confirm} className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1"><Label htmlFor={`credit-${row.checkId}`}>Bank reference of the credit</Label>
            <Input id={`credit-${row.checkId}`} value={credit} onChange={e => setCredit(e.target.value)} required autoComplete="off" /></div>
          <div className="space-y-1"><Label htmlFor={`amount-${row.checkId}`}>Amount received (THB)</Label>
            <Input id={`amount-${row.checkId}`} value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal" required /></div>
          <div className="space-y-1"><Label htmlFor={`at-${row.checkId}`}>Arrived at (resort time)</Label>
            <Input id={`at-${row.checkId}`} type="datetime-local" value={receivedAt} onChange={e => setReceivedAt(e.target.value)} required /></div>
          <div className="space-y-1"><Label htmlFor={`note-${row.checkId}`}>Note (optional)</Label>
            <Input id={`note-${row.checkId}`} value={note} onChange={e => setNote(e.target.value)} maxLength={500} /></div>
          <p className="text-sm text-muted-foreground sm:col-span-2">
            {!difference ? (stay ? `Posts ${baht(row.amountMinor)} to the stay as a bank transfer.` : `Posts ${baht(row.amountMinor)} to the bill as a bank transfer and issues the receipt.`)
              : !stay ? "A bill needs the exact amount. Press Not found, then record this money under Recent."
              : difference < 0 ? `${baht(-difference)} less than asked. The stay is part paid and keeps its dates; ${baht(-difference)} is left to pay.`
              : `${baht(difference)} more than asked. The stay is paid; the extra ${baht(difference)} goes to Money to resolve.`}
          </p>
          <Button type="submit" disabled={busy || !credit.trim() || !entered || (!stay && difference !== 0)} className="h-auto min-h-9 whitespace-normal sm:col-span-2">
            {!stay ? "Confirm and issue receipt" : !difference ? "Confirm payment" : `Record ${baht(received)}${difference < 0 ? " as part paid" : ""}`}
          </Button>
        </form>
      )}
      {message && <p role="status" className="text-sm">{message}</p>}
    </li>
  );
}

function NotSentRow({ row, report }: { row: Row; report: (text: string) => void }) {
  const releaseCheck = useReleaseCheck(report);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  return (
    <li className="space-y-2 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <Summary row={row} />
        <Button size="sm" variant="ghost" disabled={busy} onClick={async () => {
          setBusy(true);
          setMessage(null);
          try {
            await releaseCheck(row);
          } catch (error) {
            setMessage(errorText(error, "Could not close this transfer."));
          } finally {
            setBusy(false);
          }
        }}>Close</Button>
      </div>
      {message && <p role="status" className="text-sm">{message}</p>}
    </li>
  );
}

/** Records money no check posted (late, extra or with no check at all), so it is never matched to a stay. */
function CreditForm({ idPrefix, checkId, onDone }: { idPrefix: string; checkId?: Id<"guestTransferChecks">; onDone: () => void }) {
  const record = useMutation(api.bookings.transferChecks.recordException);
  const [credit, setCredit] = useState("");
  const [amount, setAmount] = useState("");
  const [receivedAt, setReceivedAt] = useState(() => paymentDateInput(Date.now()));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const at = paymentDateValue(receivedAt);
    if (at === null) return setMessage("Enter when the money arrived.");
    setBusy(true);
    setMessage(null);
    try {
      await record({ ...(checkId ? { checkId } : {}), creditReference: credit, amountMinor: parseMoneyInput(amount), receivedAt: at, note });
      onDone();
    } catch (error) {
      setMessage(errorText(error, "Could not record this money."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1"><Label htmlFor={`${idPrefix}-credit`}>Bank reference of the credit</Label>
        <Input id={`${idPrefix}-credit`} value={credit} onChange={e => setCredit(e.target.value)} required autoComplete="off" /></div>
      <div className="space-y-1"><Label htmlFor={`${idPrefix}-amount`}>Amount received (THB)</Label>
        <Input id={`${idPrefix}-amount`} value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal" required /></div>
      <div className="space-y-1"><Label htmlFor={`${idPrefix}-at`}>Arrived at (resort time)</Label>
        <Input id={`${idPrefix}-at`} type="datetime-local" value={receivedAt} onChange={e => setReceivedAt(e.target.value)} required /></div>
      <div className="space-y-1"><Label htmlFor={`${idPrefix}-note`}>What happened</Label>
        <Input id={`${idPrefix}-note`} value={note} onChange={e => setNote(e.target.value)} required minLength={3} maxLength={500} /></div>
      <Button type="submit" disabled={busy} className="sm:col-span-2">Keep on the list to resolve</Button>
      {message && <p role="status" className="text-sm sm:col-span-2">{message}</p>}
    </form>
  );
}

function UnmatchedMoney() {
  const [open, setOpen] = useState(false);
  return (
    <div className="w-full space-y-2 sm:w-auto">
      <Button size="sm" variant="secondary" className="h-auto min-h-9 whitespace-normal" aria-expanded={open} onClick={() => setOpen(!open)}>Money with no check</Button>
      {open && <CreditForm idPrefix="unmatched" onDone={() => setOpen(false)} />}
    </div>
  );
}

/** A wrong amount was typed on "Money found": who approves refunds puts it right, with a reason. */
function CorrectForm({ row, posted, onDone }: { row: Row; posted: number; onDone: (said: string) => void }) {
  const correct = useMutation(api.bookings.transferChecks.correctAmount);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const received = parseMoneyInput(amount);
  const same = posted > 0 && received === row.credit?.amountMinor;
  const ready = Number.isSafeInteger(received) && received > 0 && !same;
  // What the stay owes once the wrong payment is off it.
  const left = (row.owedMinor ?? 0) + posted - received;
  const outcome = left > 0 ? `${baht(left)} is left to pay.` : left < 0 ? `The stay is paid; the extra ${baht(-left)} goes to Money to resolve.` : "The stay is paid.";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (row.bookingRevision === null) return;
    setBusy(true);
    setMessage(null);
    try {
      await correct({ checkId: row.checkId, expectedBookingRevision: row.bookingRevision, amountMinor: received, reason });
      onDone(`Corrected to ${baht(received)}. ${outcome}`);
    } catch (error) {
      setMessage(errorText(error, "Could not correct this amount."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1"><Label htmlFor={`correct-${row.checkId}`}>Amount that really arrived (THB)</Label>
        <Input id={`correct-${row.checkId}`} value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal" required autoComplete="off" /></div>
      <div className="space-y-1"><Label htmlFor={`why-${row.checkId}`}>What was wrong</Label>
        <Input id={`why-${row.checkId}`} value={reason} onChange={e => setReason(e.target.value)} required maxLength={500} /></div>
      <p className="text-sm text-muted-foreground sm:col-span-2">
        {same ? "This is the amount already recorded." : <>
          {ready ? `${outcome} ` : ""}{posted ? `The payment of ${baht(posted)} is cancelled and stays in the history. ` : ""}
          The bank reference {row.credit?.reference} stays the same. The guest sees the new amount.
        </>}
      </p>
      <Button type="submit" disabled={busy || !ready || !reason.trim()} className="h-auto min-h-9 whitespace-normal sm:col-span-2">
        {ready ? `Correct to ${baht(received)}` : "Correct amount"}
      </Button>
      {message && <p role="status" className="text-sm sm:col-span-2">{message}</p>}
    </form>
  );
}

/** What a confirmed transfer's own payment says now; a bill's has the receipt. */
function paidWords(row: Row) {
  if (row.postedMinor === 0) return "Payment cancelled";
  if (row.postedMinor !== null && row.postedMinor < row.amountMinor) return `Part paid ${baht(row.postedMinor)}${row.owedMinor ? ` · ${baht(row.owedMinor)} left` : ""}`;
  return `Paid${row.receiptNumber ? ` · ${row.receiptNumber}` : ""}`;
}

function RecentRow({ row, canRecord, report }: { row: Row; canRecord: boolean; report: (text: string) => void }) {
  const [open, setOpen] = useState<"more" | "correct" | null>(null), approve = useStaffAccess().capabilities.approve;
  const toggle = (panel: "more" | "correct") => setOpen(open === panel ? null : panel);
  return (
    <li className="space-y-3 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <Summary row={row} />
        <div className="flex flex-wrap items-center gap-2">
          {row.state === "confirmed"
            ? <Badge variant={row.postedMinor === 0 ? "outline" : "secondary"}>{paidWords(row)}</Badge>
            : <Badge variant="outline">{row.closeReason ? CLOSED[row.closeReason] : "Closed"}</Badge>}
          {row.postedMinor !== null && <Button size="sm" variant="ghost" aria-expanded={open === "correct"} onClick={() => toggle("correct")}>Correct amount</Button>}
          {canRecord && <Button size="sm" variant="ghost" aria-expanded={open === "more"} onClick={() => toggle("more")}>{row.state === "confirmed" ? "More money arrived" : "Money arrived"}</Button>}
        </div>
      </div>
      {open === "correct" && !approve && <p role="status" className="text-sm">Ask a manager to correct it. {row.credit ? `The bank reference is ${row.credit.reference}.` : null}</p>}
      {open === "correct" && approve && row.postedMinor !== null && <CorrectForm row={row} posted={row.postedMinor} onDone={said => { setOpen(null); report(said); }} />}
      {open === "more" && <CreditForm idPrefix={`x-${row.checkId}`} checkId={row.checkId} onDone={() => setOpen(null)} />}
    </li>
  );
}

function CreditRow({ credit, canResolve }: { credit: Credit; canResolve: boolean }) {
  const resolve = useMutation(api.bookings.transferChecks.resolveException);
  const [note, setNote] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  return (
    <li className="space-y-2 py-4">
      <p className="font-medium">
        {credit.checkReference ? <><span className="font-mono">{credit.checkReference}</span>{credit.guestName ? ` · ${credit.guestName}` : ""}</> : "No transfer check"}
      </p>
      <p className="text-sm">
        <span className="font-semibold tabular-nums">{baht(credit.amountMinor)}</span> arrived {staffDateTime(credit.receivedAt)} · ref <span className="font-mono">{credit.reference}</span>
        {credit.checkAmountMinor !== null && credit.checkAmountMinor !== credit.amountMinor ? ` · the check was for ${baht(credit.checkAmountMinor)}` : ""}
      </p>
      <p className="text-sm text-muted-foreground">{credit.note} · recorded by {credit.recordedBy}</p>
      {canResolve && <form className="flex flex-wrap gap-2" onSubmit={async event => {
        event.preventDefault();
        try { await resolve({ creditId: credit.creditId, note }); } catch (error) { setMessage(errorText(error, "Could not resolve this.")); }
      }}>
        <Input aria-label="How it was resolved" placeholder="Refunded, or applied to a new booking…" value={note} onChange={e => setNote(e.target.value)} className="min-w-0 flex-1" required minLength={3} maxLength={500} />
        <Button type="submit" size="sm" variant="secondary">Resolved</Button>
      </form>}
      {message && <p role="status" className="text-sm">{message}</p>}
    </li>
  );
}
