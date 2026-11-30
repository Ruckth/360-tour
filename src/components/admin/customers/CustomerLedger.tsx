"use client";

import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Package, Ticket, TriangleAlert } from "lucide-react";
import { useId } from "react";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { Badge } from "@/components/ui/badge";
import { useResortBusinessDate } from "@/lib/staff-bookings";
import { cn } from "@/lib/utils";
import { ledgerText, type LedgerItem } from "./customer-history";

/**
 * Packages & vouchers this customer owns, including ones still on profiles merged into it: what is
 * left, when each ends, when it was last used. Usable ones come first, soonest end first; those
 * ending within 30 days are marked. Balances are the ones Checkout spends from.
 */
export function CustomerLedger({ customerId, className }: { customerId: Id<"customers">; className?: string }) {
  const headingId = useId();
  const balances = useQuery(api.pos.customerHistory.customerBalances, { customerId, today: useResortBusinessDate() });
  return (
    <section aria-labelledby={headingId} className={cn("grid content-start gap-3", className)}>
      <h3 id={headingId} className="text-lg font-semibold">Packages &amp; vouchers</h3>
      {balances === undefined ? <SkeletonRows label="Loading packages and vouchers" rows={2} />
        : balances.items.length === 0 ? <EmptyState compact>No packages or vouchers on this profile.</EmptyState>
        : <ul className="grid gap-2">{balances.items.map((item) => <LedgerRow key={item.id} item={item} />)}</ul>}
      {balances?.partial ? (
        <p className="flex gap-1.5 rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-200">
          <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
          Not every package or voucher could be read: this list shows up to 50 that can still be used and 50 ended ones of each kind per profile.
        </p>
      ) : null}
    </section>
  );
}

function LedgerRow({ item }: { item: LedgerItem }) {
  const text = ledgerText(item);
  const Icon = item.kind === "voucher" ? Ticket : Package;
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
