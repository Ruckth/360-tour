import { ApprovalDecisionButtons, useDecision } from "./ApprovalRequest";
import { ApprovalRow } from "./ApprovalRow";
import { Card } from "@/components/ui/card";
import { useNow } from "@/lib/staff-bookings";
import { Spinner } from "@/components/ui/spinner";
import { orderTitle } from "convex/shared/orderMath";
import { resortDateLabel } from "convex/shared/time";
import type { AdjustKind, AdjustTarget, ApprovalDetail, ApprovalId, OrderId } from "./types";
import { targetApproval, type TargetQueueRow } from "./approval-readers";
import { useCommerceCopy } from "./commerce-copy";
import { minutesLeft, personName } from "./staff-approvals";

/**
 * A request about an item rather than an order total (W1·L3's staffApprovals.pendingPage and
 * detail): a return of items, or an edit to a sold or catalogue item (D19). `revisions` is what the
 * cashier saw against what the item is now; any difference makes the request stale.
 */
export type TargetApproval = {
  _id: ApprovalId;
  kind: "returnItems" | "adjustment";
  requesterEmail: string;
  reason: string;
  createdAt: number;
  expiresAt: number;
  status: "pending" | "stale";
  /** An edit's item; null for a return, which is about its receipt. */
  target: AdjustTarget | null;
  adjustmentKind: AdjustKind | null;
  /** The item as staff know it ("Massage 5 · Maya Lin"), from the request's detail; null until read. */
  targetLabel: string | null;
  /** What an edit would change ("until 30 Jan"), from the request's detail; null until read. */
  asked: Extract<ApprovalDetail, { kind: "adjustment" }>["request"]["payload"]["input"] | null;
  orderId: OrderId | null;
  /** A return's total. */
  amount: number | null;
  revisions: { expected: number; current: number | null }[];
};

const isStale = (request: Pick<TargetApproval, "status" | "revisions">) =>
  request.status === "stale" || request.revisions.some((revision) => revision.current !== revision.expected);

/**
 * One target-scoped request in the Approvals panel. Closed (`onSelect` given), it is a compact row
 * from the queue alone; open, it reads its one detail for the reason, title and revisions. A change to a
 * gift voucher or a sold package is decided here; other edits aren't yet.
 */
export default function TargetApprovalItem({ row, detail, onSelect, onResult }: {
  row: TargetQueueRow; detail: ApprovalDetail | null | undefined; onSelect?: () => void; onResult?: (text: string) => void;
}) {
  const copy = useCommerceCopy();
  const now = useNow(10_000);
  const request = targetApproval(row, detail ?? undefined);
  if (!request) return <li data-testid="approval-request" data-approval-scope="target"><Card className="p-4 text-sm text-muted-foreground">No longer waiting.</Card></li>;
  const stale = isStale(request);
  const changed = request.revisions.find((revision) => revision.current !== revision.expected);
  const targetName = request.target ? copy.t(`approvals.targets.${request.target.targetType}`) : null;
  const ask = request.kind === "returnItems"
    ? copy.t("approvals.returnItems", { amount: copy.money(request.amount ?? 0) })
    : copy.t("approvals.edit", { what: copy.t(`approvals.what.${request.adjustmentKind ?? "editCatalogue"}`), target: request.targetLabel ?? targetName ?? "" });
  const soon = request.expiresAt - now <= 2 * 60_000;
  const expiry = now >= request.expiresAt ? "Expired" : `Expires in ${minutesLeft(request.expiresAt, now)} min`;
  if (onSelect) {
    return (
      <li data-testid="approval-request" data-approval-scope="target" data-approval-selected="false">
        <ApprovalRow onSelect={onSelect}>
          <span className="text-[15px] font-semibold text-balance [overflow-wrap:anywhere]">{personName(request.requesterEmail)} {ask}</span>
          <span className="text-xs text-muted-foreground">{row.actionable !== false && now < row.expiresAt ? "Action required · " : "Unavailable · "}{expiry}</span>
        </ApprovalRow>
      </li>
    );
  }
  const { asked } = request;
  const change = typeof asked?.lastDay === "string" ? copy.t("approvals.newLastDay", { date: resortDateLabel(asked.lastDay) })
    : typeof asked?.amount === "number" ? copy.t("approvals.goodwill", { amount: copy.money(asked.amount) })
    : typeof asked?.sessions === "number" ? copy.t("approvals.goodwillSessions", { count: asked.sessions })
    : typeof asked?.name === "string" ? `${copy.t("edits.name")}: ${asked.name || "—"}` : null;
  const what = [request.targetLabel ?? targetName, copy.t(`approvals.what.${request.adjustmentKind ?? "editCatalogue"}`)].filter(Boolean).join(" · ");
  const orderNumber = detail && detail.kind === "returnItems" ? detail.target?.orderNumber : undefined;
  return (
    <li data-testid="approval-request" data-approval-scope="target" data-approval-selected="true">
      <Card className="grid gap-2 p-4">
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {[request.kind === "returnItems" ? copy.t("buttons.returnItems") : targetName, orderNumber === undefined ? null : orderTitle(orderNumber)].filter(Boolean).join(" · ")}
        </p>
        <p className="text-[15px] font-semibold text-balance [overflow-wrap:anywhere]">{personName(request.requesterEmail)} {ask}</p>
        {detail === undefined ? <Spinner label="Loading request" /> : <blockquote data-sentence-budget="ignore" className="border-l-2 border-gold/60 pl-3 text-sm text-muted-foreground italic [overflow-wrap:anywhere]">“{request.reason}”</blockquote>}
        {change ? <p className="text-sm font-medium font-sans tabular-nums [overflow-wrap:anywhere]">{change}</p> : null}
        {stale ? (
          <div className="grid gap-1 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-400/10 dark:text-amber-200" data-testid="approval-stale">
            <p className="font-medium">{copy.t("approvals.stale")}</p>
            <p>{copy.t("approvals.staleHelp")}</p>
            {changed ? <p className="text-xs tabular-nums">{copy.t("approvals.revision", { expected: changed.expected, current: changed.current ?? "–" })}</p> : null}
          </div>
        ) : null}
        <p className={soon ? "text-xs text-amber-800 dark:text-amber-300" : "text-xs text-muted-foreground"}>{expiry}</p>
        {(request.target?.targetType !== "voucher" && request.target?.targetType !== "grant") || !onResult ? <p className="text-xs text-muted-foreground">{copy.t("approvals.notYet")}</p>
          : detail && !stale && now < request.expiresAt ? <Decide requestId={request._id} what={what} stale={copy.t("approvals.staleHelp")} onResult={onResult} /> : null}
      </Card>
    </li>
  );
}

/** "asks to extend · Package sessions": an edit request from its queue row alone. */
export function TargetAsk({ row }: { row: { target: AdjustTarget; summary: { adjustmentKind: AdjustKind } } }) {
  const copy = useCommerceCopy();
  return copy.t("approvals.edit", { what: copy.t(`approvals.what.${row.summary.adjustmentKind}`), target: copy.t(`approvals.targets.${row.target.targetType}`) });
}

function Decide({ requestId, what, stale, onResult }: { requestId: ApprovalId; what: string; stale: string; onResult: (text: string) => void }) {
  const { decide, busy, error } = useDecision(requestId, what, undefined, stale);
  return (
    <>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <ApprovalDecisionButtons busy={busy} onDecide={(choice) => { onResult(""); void decide(choice).then((result) => { if (result) onResult(result); }); }} />
    </>
  );
}
