import { ChevronRight, Undo2 } from "lucide-react";
import { useState } from "react";
import type { Id } from "convex/_generated/dataModel";
import { LazyReturnItems } from "@/components/admin/lazy-return-items";
import { MONEY_METHOD_LABELS } from "@/components/admin/admin-bookings-shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useNow } from "@/lib/staff-bookings";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import { staffDate } from "@/shared/format/dates";
import { CheckoutDialogContent } from "./CheckoutLayers";
import { useRefundsToPay, type RefundToPay } from "./refunds-to-pay";

/** Checkout's way to the refunds guests still wait for: one line while there are any, the list by date, then the payout itself. */
export function RefundsToPay({ open: asked = false, onClose }: { open?: boolean; onClose: () => void }) {
  const list = useRefundsToPay(true);
  const [tapped, setTapped] = useState(false);
  const [paying, setPaying] = useState<Id<"orders"> | null>(null);
  const open = asked || tapped;
  const rows = list?.rows ?? [];
  const close = () => { setTapped(false); onClose(); };
  if (paying) return <LazyReturnItems orderId={paying} onClose={() => setPaying(null)} />;
  if (!rows.length && !(asked && list)) return null;
  return (
    <>
      {rows.length ? (
        <Button type="button" variant="outline" data-refunds-to-pay="" className="mx-3 mt-2 h-auto min-h-11 justify-start gap-2 whitespace-normal text-left" onClick={() => setTapped(true)}>
          <Undo2 aria-hidden className="size-4 shrink-0" />
          <span>Refunds to pay: {rows.length}{list?.more ? "+" : ""} · {formatMoney(rows.reduce((sum, row) => sum + row.amount, 0))}</span>
        </Button>
      ) : null}
      <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
        <CheckoutDialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Refunds to pay</DialogTitle>
            <DialogDescription>{rows.length ? "Soonest first. Tap one to give it back." : "Nothing is waiting."}</DialogDescription>
          </DialogHeader>
          <ul className="grid gap-2">{rows.map((row) => <li key={row.returnId}><RefundRow row={row} onOpen={() => { close(); setPaying(row.orderId); }} /></li>)}</ul>
          {list?.more ? <p className="text-sm text-muted-foreground">There are more. Pay these first.</p> : null}
        </CheckoutDialogContent>
      </Dialog>
    </>
  );
}

function RefundRow({ row, onOpen }: { row: RefundToPay; onOpen: () => void }) {
  const late = row.dueAt < useNow(60_000);
  return (
    <button type="button" onClick={onOpen} className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-border px-3 py-2 text-left text-sm hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="font-semibold tabular-nums">{row.methods.map(({ method, amount }) => `${formatMoney(amount)} ${MONEY_METHOD_LABELS[method]}`).join(" · ")}</span>
        <span className="text-muted-foreground">{row.title}</span>
      </span>
      <span className={cn("shrink-0 tabular-nums", late && "font-semibold text-destructive")}>{late ? "Late · " : "By "}{staffDate(row.dueAt)}</span>
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}
