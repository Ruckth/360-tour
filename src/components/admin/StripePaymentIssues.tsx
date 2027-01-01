import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { useMutation } from "convex/react";
import { useState } from "react";
import { useLinkedRow } from "@/components/admin/use-linked-row";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useNow } from "@/lib/staff-bookings";
import { errorText } from "@/shared/format/errors";
import { staffDateTime } from "@/shared/format/dates";
import { formatMoney } from "@/shared/format";
import { useKeptQuery } from "@/shared/convex/kept-queries";

type Issue = FunctionReturnType<typeof api.bookings.payments.stripe.hostedPaymentIssues>["review"][number];

const KIND: Record<Issue["kind"], string> = {
  processing: "Payment being confirmed",
  captured: "Payment",
  closed_unpaid: "Payment failed",
  refund_requires_action: "Refund waiting for the guest's bank account",
  refund_pending: "Refund on its way",
  refund_succeeded: "Refund sent",
  refund_failed: "Refund failed",
  refund_canceled: "Refund cancelled",
};

const money = (minor: number, currency: string | null) =>
  formatMoney(minor, currency ?? "THB", { decimals: "always" });

/**
 * W1a-2 Stripe payments and refunds for stays that staff should know about, on Hotel bookings.
 * Waiting rows close by themselves when Stripe reports back, or by staff once their check date
 * passed without news; failed refunds need a person. Sales totals only drop when a refund succeeds,
 * and a refund the stay already counts says so in its note, so nobody records it twice.
 * Like the capture reviews above it, it shows nothing until there is something to show.
 */
export function StripePaymentIssues() {
  const issues = useKeptQuery(api.bookings.payments.stripe.hostedPaymentIssues, {});
  // A waiting row past its check date can be closed (the server checks again).
  const now = useNow();
  if (issues === undefined || (issues.review.length === 0 && issues.waiting.length === 0)) return null;
  return (
    <Card className="space-y-4 p-4">
      <h2 className="text-base font-semibold">Stripe payments and refunds</h2>
      <div className="space-y-2">
        <h3 className="text-sm font-medium">Needs you</h3>
        {issues.review.length === 0 ? <p className="text-sm text-muted-foreground">Nothing to check.</p>
          : <ul className="space-y-2">{issues.review.map(row => <ReviewRow key={row.id} row={row} />)}</ul>}
      </div>
      <div className="space-y-2">
        <h3 className="text-sm font-medium">Waiting for Stripe</h3>
        {issues.waiting.length === 0 ? <p className="text-sm text-muted-foreground">Nothing waiting.</p>
          : <ul className="space-y-2">{issues.waiting.map(row => row.nextCheckAt !== null && row.nextCheckAt <= now ? <ReviewRow key={row.id} row={row} overdue /> : <WaitingRow key={row.id} row={row} />)}</ul>}
      </div>
    </Card>
  );
}

function WaitingRow({ row }: { row: Issue }) {
  const linked = useLinkedRow("stripe", row.id);
  return <li ref={linked} tabIndex={-1} className="rounded-md border p-3 text-sm"><Summary row={row} /></li>;
}

function Summary({ row, overdue = false }: { row: Issue; overdue?: boolean }) {
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{KIND[row.kind]}</Badge>
        {row.tender === "promptpay" && <Badge variant="outline">Thai QR</Badge>}
        {row.amountMinor !== null && <span className="font-medium tabular-nums">{money(row.amountMinor, row.currency)}</span>}
      </div>
      <p className="text-muted-foreground">{row.objectId} · {staffDateTime(row.receivedAt)}</p>
      {row.note && <p>{row.note}</p>}
      {overdue && <p className="text-muted-foreground">Stripe has not reported back by its expected date. Check it in Stripe, then close it.</p>}
    </div>
  );
}

function ReviewRow({ row, overdue = false }: { row: Issue; overdue?: boolean }) {
  const resolve = useMutation(api.bookings.payments.stripe.resolveHostedPaymentIssue);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const linked = useLinkedRow("stripe", row.id);
  async function done() {
    setBusy(true);
    setError(null);
    try {
      await resolve({ id: row.id, note });
    } catch (err) {
      setError(errorText(err, "Could not close this."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <li ref={linked} tabIndex={-1} className="space-y-2 rounded-md border p-3 text-sm">
      <Summary row={row} overdue={overdue} />
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input value={note} onChange={e => setNote(e.target.value)} maxLength={500} placeholder="What you did (for example: refunded by bank transfer)" aria-label="What you did" />
        <Button type="button" variant="outline" disabled={busy || !note.trim()} onClick={done}>Mark done</Button>
      </div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </li>
  );
}
