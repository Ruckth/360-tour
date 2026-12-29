import { ChevronRight } from "lucide-react";
import type { Id } from "convex/_generated/dataModel";
import { LazyReturnItems } from "@/components/admin/lazy-return-items";
import { MONEY_METHOD_LABELS } from "@/components/admin/admin-bookings-shared";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useNow } from "@/lib/staff-bookings";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import { staffDate } from "@/shared/format/dates";
import { CheckoutDialogContent } from "./CheckoutLayers";
import type { RefundToPay } from "./refunds-to-pay";

/** The refunds guests still wait for, by date, and the payout of the one tapped. */
export default function RefundsToPayList({ rows, more, paying, onPay, onClose }: {
  rows: readonly RefundToPay[];
  more: boolean;
  paying: Id<"orders"> | null;
  onPay: (orderId: Id<"orders"> | null) => void;
  onClose: () => void;
}) {
  if (paying) return <LazyReturnItems orderId={paying} onClose={() => onPay(null)} />;
  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
      <CheckoutDialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Refunds to pay</DialogTitle>
          <DialogDescription>{rows.length ? "Soonest first. Tap one to give it back." : "Nothing is waiting."}</DialogDescription>
        </DialogHeader>
        <ul className="grid gap-2">{rows.map((row) => <li key={row.returnId}><RefundRow row={row} onOpen={() => { onClose(); onPay(row.orderId); }} /></li>)}</ul>
        {more ? <p className="text-sm text-muted-foreground">There are more. Pay these first.</p> : null}
      </CheckoutDialogContent>
    </Dialog>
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
