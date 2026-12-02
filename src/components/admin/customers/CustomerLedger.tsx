"use client";

import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Package, Ticket, TriangleAlert, Wallet } from "lucide-react";
import { useId, useRef, useState } from "react";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useResortBusinessDate } from "@/lib/staff-bookings";
import { cn } from "@/lib/utils";
import { CreditAdjustForm } from "./CreditAdjust";
import { ledgerText, type LedgerItem } from "./customer-history";
import { TOUCH } from "./customer-ui";

/**
 * Packages, vouchers and credit this customer owns, including ones still on profiles merged into it:
 * what is left, when each ends, when it was last used. Usable ones come first, soonest end first;
 * those ending within 30 days are marked. Balances are the ones Checkout spends from.
 * `canAdjust`: a manager or owner may add or remove credit with a reason (Adjust credit).
 */
export function CustomerLedger({ customerId, className, canAdjust = false, onSaved }: {
  customerId: Id<"customers">; className?: string; canAdjust?: boolean; onSaved?: (message: string) => void;
}) {
  const headingId = useId();
  const balances = useQuery(api.pos.customerHistory.customerBalances, { customerId, today: useResortBusinessDate() });
  const [adjusting, setAdjusting] = useState(false);
  const adjustButton = useRef<HTMLButtonElement>(null);
  return (
    <section id="packages" aria-labelledby={headingId} className={cn("grid scroll-mt-4 content-start gap-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={headingId} className="text-lg font-semibold">Packages, vouchers &amp; credit</h3>
        {canAdjust ? <Button ref={adjustButton} variant="outline" className={TOUCH} onClick={() => setAdjusting(true)}>Adjust credit</Button> : null}
      </div>
      {balances === undefined ? <SkeletonRows label="Loading packages and vouchers" rows={2} />
        : balances.items.length === 0 ? <EmptyState compact>No packages, vouchers or credit on this profile.</EmptyState>
        : <ul className="grid gap-2">{balances.items.map((item) => <LedgerRow key={item.id} item={item} creditUsable={balances.summary.creditUsable} />)}</ul>}
      {balances?.partial ? (
        <p className="flex gap-1.5 rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-200">
          <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
          Not every package or voucher could be read.
        </p>
      ) : null}
      <Dialog open={adjusting} onOpenChange={setAdjusting}>
        <DialogContent className="max-sm:px-4" onCloseAutoFocus={(event) => { event.preventDefault(); adjustButton.current?.focus(); }}>
          {adjusting ? <CreditAdjustForm customerId={customerId} onCancel={() => setAdjusting(false)} onSaved={(message) => { setAdjusting(false); onSaved?.(message); }} /> : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function LedgerRow({ item, creditUsable }: { item: LedgerItem; creditUsable: boolean }) {
  const text = ledgerText(item, creditUsable);
  const Icon = item.kind === "credit" ? Wallet : item.kind === "voucher" ? Ticket : Package;
  const usable = item.state === "active";
  return (
    <li className={cn("grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-lg border border-border p-3 text-sm", !usable && "text-muted-foreground")}>
      <Icon aria-hidden className="mt-0.5 size-4 text-muted-foreground" />
      <div className="grid min-w-0 gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium [overflow-wrap:anywhere]">{item.label}</span>
          <Badge variant="muted">{text.state}</Badge>
          {item.expiringSoon ? <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-200">Ends within 30 days</Badge> : null}
        </div>
        <span className={cn("tabular-nums", usable && "font-medium")}>{text.left}</span>
        <span className="text-xs">{text.ends} · {text.used}{item.branch ? ` · ${item.branch}` : ""}</span>
        {item.from ? <span><Badge variant="muted">From merged profile {item.from}</Badge></span> : null}
      </div>
    </li>
  );
}
