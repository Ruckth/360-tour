import { TONES } from "@/components/admin/status-tones";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { History, Package, Ticket, TriangleAlert, Wallet } from "lucide-react";
import { lazy, Suspense, useId, useRef, useState } from "react";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useResortBusinessDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { CreditAdjustForm, type LeaveCredit } from "./CreditAdjust";
import { ledgerText, type LedgerItem } from "./customer-history";
import { TOUCH } from "./customer-ui";

const EditHistory = lazy(() => import("@/components/checkout/EditHistory"));

/**
 * Packages, vouchers and credit this customer owns, including ones still on profiles merged into it:
 * what is left, when each ends, when it was last used. Usable ones come first, soonest end first;
 * those ending within 30 days are marked. Balances are the ones Checkout spends from.
 * `canAdjust`: a manager or owner may add or remove credit with a reason (Adjust credit). A gift voucher or a package opens for
 * them too: a new code for a lost slip, a longer end date, sessions passed on.
 */
export function CustomerLedger({ customerId, className, canAdjust = false, onSaved, onAdjust, visitPage = false, inDialog = false }: {
  customerId: Id<"customers">; className?: string; canAdjust?: boolean; onSaved?: (message: string) => void;
  /** Where Adjust credit opens in place (the quick view), not in a window of its own. */
  onAdjust?: () => void;
  /** The visit page's Money tab reads through its own endpoint, open to a person with `money`. */
  visitPage?: boolean;
  /** Beside the profile's own section, so it takes no anchor. */
  inDialog?: boolean;
}) {
  const headingId = useId();
  const balances = useQuery(visitPage ? api.pos.customerMoney.balances : api.pos.customerHistory.customerBalances, { customerId, today: useResortBusinessDate() });
  const [adjusting, setAdjusting] = useState(false);
  const adjustButton = useRef<HTMLButtonElement>(null);
  const leave: LeaveCredit = useRef(null);
  const close = async () => { if (!leave.current || await leave.current()) setAdjusting(false); };
  return (
    <section id={inDialog ? undefined : "packages"} aria-labelledby={headingId} className={cn("grid scroll-mt-4 content-start gap-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={headingId} className="text-lg font-semibold">{visitPage ? "Balances" : "Packages, vouchers & credit"}</h3>
        {canAdjust ? <Button ref={adjustButton} variant="ghost" className={cn(TOUCH, "-mr-4")} onClick={onAdjust ?? (() => setAdjusting(true))}>Adjust credit</Button> : null}
      </div>
      {balances === undefined ? <SkeletonRows label="Loading packages and vouchers" rows={2} />
        : balances.items.length === 0 ? <EmptyState compact>No packages, vouchers or credit on this profile.</EmptyState>
        : <ul className="grid divide-y divide-border">{balances.items.map((item) => <LedgerRow key={item.id} item={item} creditUsable={balances.summary.creditUsable} />)}</ul>}
      {balances?.partial ? (
        <p className={cn("flex gap-1.5 rounded-lg border p-2 text-xs", TONES.warning.bg, TONES.warning.border, TONES.warning.text)}>
          <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
          Not every package or voucher could be read.
        </p>
      ) : null}
      <Dialog open={adjusting} onOpenChange={() => void close()}>
        <DialogContent onCloseAutoFocus={(event) => { event.preventDefault(); adjustButton.current?.focus(); }}>
          {adjusting ? <CreditAdjustForm customerId={customerId} leaveRef={leave} onCancel={() => void close()} onSaved={(message) => { setAdjusting(false); onSaved?.(message); }} /> : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function LedgerRow({ item, creditUsable }: { item: LedgerItem; creditUsable: boolean }) {
  const text = ledgerText(item, creditUsable);
  const Icon = item.kind === "credit" ? Wallet : item.kind === "voucher" ? Ticket : Package;
  const usable = item.state === "active";
  const target = item.voucherId ? { targetType: "voucher" as const, targetId: item.voucherId } : item.grantId ? { targetType: "grant" as const, targetId: item.grantId } : null;
  const [open, setOpen] = useState(false);
  return (
    <li className={cn("grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 py-3 text-sm", !usable && "text-muted-foreground")}>
      <Icon aria-hidden className="mt-0.5 size-4 text-muted-foreground" />
      <div className="grid min-w-0 gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium [overflow-wrap:anywhere]">{item.label}</span>
          <Badge variant="muted">{text.state}</Badge>
          {item.expiringSoon ? <StatusBadge tone="warning" label="Ends within 30 days" /> : null}
        </div>
        <span className={cn("tabular-nums", usable && "font-medium")}>{text.left}</span>
        <span className="text-xs">{text.ends} · {text.used}{item.branch ? ` · ${item.branch}` : ""}</span>
        {item.from ? <span><Badge variant="muted">From merged profile {item.from}</Badge></span> : null}
        {target ? <Button type="button" variant="ghost" className={cn(TOUCH, "-ml-4 mt-1 justify-self-start")} aria-label={`Edit · History: ${item.label}`} onClick={() => setOpen(true)}><History aria-hidden className="size-4" />Edit · History</Button> : null}
        {open && target ? <Suspense fallback={null}><EditHistory target={target} title={item.label} onClose={() => setOpen(false)} /></Suspense> : null}
      </div>
    </li>
  );
}
