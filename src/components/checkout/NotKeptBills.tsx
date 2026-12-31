import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "convex/_generated/api";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/shared/format";
import { useResortBusinessDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { billWords } from "./checkout-ui";
import type { OrderId } from "./types";

/** The bills this person left today with only tapped items on them. "Keep it" brings one back and opens it. */
export default function NotKeptBills({ onOpen }: { onOpen: (orderId: OrderId) => void }) {
  const rows = useQuery(api.pos.orders.notKeptBills, { date: useResortBusinessDate() });
  const keep = useMutation(api.pos.commands.discardOrder.keepBill);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  if (!rows?.length) return null;

  async function bringBack(orderId: OrderId) {
    setBusy(true);
    setProblem("");
    try {
      await keep({ orderId });
      onOpen(orderId);
    } catch (error) {
      setProblem(errorText(error, "Couldn’t bring the bill back. Try again."));
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-1" data-testid="not-kept-bills">
      <p className="text-xs text-muted-foreground">Not kept today</p>
      <ul className="divide-y divide-border" aria-label="Not kept today">
        {rows.map((row) => (
          <li key={row._id} className="flex min-h-14 items-center gap-3 px-1 py-2">
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold">{row.title}</span>
              <span className="block text-xs [overflow-wrap:anywhere]">{billWords(row)}</span>
            </span>
            <span className="shrink-0 text-sm font-semibold font-sans tabular-nums">{formatMoney(row.total, row.currency)}</span>
            <Button type="button" variant="ghost" className="min-h-11 shrink-0 px-2 underline" disabled={busy} aria-label={`Keep ${row.title}`} onClick={() => void bringBack(row._id)}>Keep it</Button>
          </li>
        ))}
      </ul>
      {problem ? <p role="alert" className="text-sm text-destructive">{problem}</p> : null}
    </div>
  );
}
