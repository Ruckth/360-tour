import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { isSellerLine } from "convex/shared/staffPay/lines";
import { rateText } from "convex/shared/staffPay/programme";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { formatMoney } from "@/shared/format";
import { CommissionLineEditor } from "./CommissionLineEditor";
import { InlineErrorBoundary } from "./ErrorBoundary";
import type { OrderLine } from "./types";

type ForOrder = FunctionReturnType<typeof api.services.pay.commission.forOrder>;
/** One bill's commission (pay.commission.forOrder) while staff pay is on. */
export type BillCommission = Extract<ForOrder, { enabled: true }>;
export type BillCommissionLine = BillCommission["lines"][number];

/** Reports the query's answer; a failed read reports nothing, so commission can never take checkout down with it. */
function Watch({ orderId, onChange }: { orderId: Id<"orders">; onChange: (data: BillCommission | null) => void }) {
  const data = useQuery(api.services.pay.commission.forOrder, { orderId });
  useEffect(() => { if (data !== undefined) onChange(data.enabled ? data : null); }, [data, onChange]);
  return null;
}
function Cleared({ onChange }: { onChange: (data: null) => void }) {
  useEffect(() => onChange(null), [onChange]);
  return null;
}

/**
 * The bill's commission for managers and the owner (`approve`), only while staff pay is on (`on`: the
 * till's or receipt's `sellerEnabled`). Cashiers never ask for it. Render `probe` once anywhere: it
 * holds the subscription inside its own error boundary.
 */
export function useBillCommission(orderId: Id<"orders"> | undefined, on: boolean | undefined): { commission: BillCommission | null; probe: ReactNode } {
  const approve = useStaffAccess().capabilities.approve;
  const [state, setState] = useState<{ orderId: Id<"orders">; data: BillCommission | null } | null>(null);
  const active = Boolean(on && approve && orderId);
  // Each answer is kept with its order: one for another order is never shown.
  const report = useCallback((data: BillCommission | null) => {
    if (orderId) setState((prev) => (prev?.orderId === orderId && prev.data === data ? prev : { orderId, data }));
  }, [orderId]);
  const probe = active && orderId ? (
    <InlineErrorBoundary message="" resetKey={orderId} renderFallback={() => <Cleared onChange={report} />}>
      <Watch orderId={orderId} onChange={report} />
    </InlineErrorBoundary>
  ) : null;
  return { commission: active && state && state.orderId === orderId ? state.data : null, probe };
}

/**
 * "Commission on this bill": each person and what they earn on it. On an open bill it is a preview,
 * with unpicked sellers credited to the person signed in at this till "(default)".
 */
export function CommissionAside({ commission, lines }: { commission: BillCommission | null; lines: readonly OrderLine[] }) {
  if (!commission || !commission.lines.length) return null;
  // People credited only because nobody was picked as the seller.
  const unpicked = new Set(lines.filter((line) => isSellerLine(line) && !line.sellerId).map((line) => line._id as string));
  const picked = new Set<string>();
  const byDefault = new Set<string>();
  for (const line of commission.lines) {
    for (const person of line.people) (unpicked.has(line.lineId) ? byDefault : picked).add(person.staffId);
  }
  return (
    <section aria-label="Commission on this bill" data-testid="commission-aside" className="mx-3 my-3 grid gap-1 rounded-lg border border-border/70 px-3 py-2.5 text-sm">
      <h3 className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
        Commission on this bill
        <InfoTip label="Who sees this">Managers and the owner only. Counted when the bill is paid, on prices excluding VAT.</InfoTip>
      </h3>
      {commission.totals.length ? (
        <ul className="grid gap-0.5">
          {commission.totals.map((person) => (
            <li key={person.staffId} className="flex justify-between gap-3">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {person.name}
                {byDefault.has(person.staffId) && !picked.has(person.staffId) ? <span className="text-muted-foreground"> (default)</span> : null}
              </span>
              <span className="shrink-0 font-sans tabular-nums">{formatMoney(person.amount)}</span>
            </li>
          ))}
        </ul>
      ) : <p className="text-xs text-muted-foreground">No one earns commission on this bill yet.</p>}
    </section>
  );
}

/**
 * A paid receipt line's commission for managers and the owner: who earns what, at which rate, with
 * the same rate and split editors (a reason is always kept). Screen only: the printed receipt never shows it.
 */
export function ReceiptCommission({ line, bill, editable }: { line: OrderLine; bill: BillCommissionLine; editable: boolean }) {
  const [editing, setEditing] = useState(false);
  const team = useQuery(api.pos.catalog.stableCatalog, editing ? {} : "skip")?.staff;
  // A voided or fully returned line credits no one, and there is nothing to change.
  if (!bill.people.length && !editable) return null;
  return (
    <div data-screen-only="" data-testid="receipt-commission" className="mt-1 grid gap-2 font-sans text-xs text-muted-foreground print:hidden">
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        <span>Commission</span>
        <span className="text-foreground">
          {bill.people.length ? bill.people.map((p) => `${p.name.split(" ")[0]} ${formatMoney(p.amount)} (${p.scope === "override" ? "set for this line" : rateText(p.rate)})`).join(" · ") : "Nobody"}
        </span>
        {editable && !editing ? (
          <Button variant="ghost" size="sm" aria-label={`Change commission on ${line.name}`} onClick={() => setEditing(true)}>Change</Button>
        ) : null}
      </div>
      {editing ? (
        <div className="rounded-lg border border-border p-3 text-sm text-foreground">
          <CommissionLineEditor line={line} bill={bill} team={team} paid initiallyOpen onDone={() => setEditing(false)} />
        </div>
      ) : null}
    </div>
  );
}
