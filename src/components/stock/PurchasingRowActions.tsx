import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useEffect, useEffectEvent, useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { orderLinesFromRequest } from "./purchase-request-lines";
import type { OrderOutcome } from "./PurchasingEditorSheets";
import { ApproveRequestSheet, nearby, OrderEditorSheet, ReceiveDeliverySheet } from "./lazy-sheets";

type OrderRow = FunctionReturnType<typeof api.commerce.purchasing.orders>["page"][number];
type RequestRow = FunctionReturnType<typeof api.commerce.purchasing.requests>["page"][number];
type RequestDetail = FunctionReturnType<typeof api.commerce.purchasing.request>;

/** An issued order that still expects goods. */
export const awaitsDelivery = (order: Pick<OrderRow, "status" | "dueUnits">) =>
  (order.status === "ordered" || order.status === "partially_received") && order.dueUnits > 0;

/** Receive this order. Where a branch separates ordering from receiving, whoever issued it reads who must do it instead. */
export function ReceiveRowAction({ order, onReceive }: { order: OrderRow; onReceive: () => void }) {
  const t = useTranslations("Commerce.stock.purchasing.receive");
  if (!awaitsDelivery(order)) return null;
  if (order.selfReceiptBlocked) return <p className="text-xs text-muted-foreground lg:max-w-40">{t("selfReceipt")}</p>;
  return (
    <Button type="button" size="sm" className="max-sm:w-full" aria-label={t("actionFor", { reference: order.reference })} {...nearby(ReceiveDeliverySheet)} onClick={onReceive}>
      {t("action")}
    </Button>
  );
}

export type RequestJob = { requestId: Id<"purchaseRequests">; reference: string; action: "approve" | "order" };

/** What this person can do next with a request: approve it, or order what was approved. Nobody approves their own. */
export function requestRowAction(request: Pick<RequestRow, "status" | "mine" | "fullyOrdered">, access: { approver: boolean; buyer: boolean }) {
  if (request.status === "awaiting_approval" && access.approver) return request.mine ? "someoneElse" : "approve";
  if (request.status === "approved" && !request.fullyOrdered && access.buyer) return "order";
  return null;
}

export function RequestRowAction({ request, access, job, onStart }: {
  request: RequestRow;
  access: { approver: boolean; buyer: boolean };
  /** The request being opened, from any row. */
  job: RequestJob | null;
  onStart: (job: RequestJob) => void;
}) {
  const t = useTranslations("Commerce.stock.purchasing");
  const action = requestRowAction(request, access);
  if (!action) return null;
  if (action === "someoneElse") return <p className="text-xs text-muted-foreground lg:max-w-40">{t("approve.someoneElse")}</p>;
  const { reference } = request;
  const opening = job?.requestId === request._id;
  return (
    <Button type="button" size="sm" className="max-sm:w-full" aria-busy={opening}
      aria-label={action === "approve" ? t("approve.actionFor", { reference }) : t("order.createFor", { reference })}
      {...nearby(action === "approve" ? ApproveRequestSheet : OrderEditorSheet)}
      onClick={() => { if (!job) onStart({ requestId: request._id, reference, action }); }}>
      {opening ? <Spinner className="text-current" /> : null}
      {action === "approve" ? t("approve.action") : t("order.create")}
    </Button>
  );
}

const stillWaits = ({ request, lines, permissions }: RequestDetail, action: RequestJob["action"]) => action === "approve"
  ? request.status === "awaiting_approval" && permissions.approver && !request.mine
  : request.status === "approved" && permissions.buyer && lines.some((line) => line.available > 0);

/** Loads the request a row button named and opens its sheet, or says that someone else got there first. */
export function RequestJobSheet({ job, branch, onClose, onUnavailable, onApproved, onOrdered }: {
  job: RequestJob;
  branch: { id: Id<"branches">; name: string };
  onClose: () => void;
  onUnavailable: (message: string) => void;
  onApproved: (message: string) => void;
  onOrdered: (orderId: Id<"purchaseOrders">, outcome: OrderOutcome) => void;
}) {
  const t = useTranslations("Commerce.stock.purchasing");
  const detail = useQuery(api.commerce.purchasing.request, { requestId: job.requestId });
  const { reference } = job;
  // Decided once, as the request loads: saving changes it while the sheet is still open.
  const [open, setOpen] = useState<boolean>();
  if (detail && open === undefined) setOpen(stillWaits(detail, job.action));
  const unavailable = useEffectEvent(() => onUnavailable(job.action === "approve" ? t("approve.gone", { reference }) : t("order.nothingLeft", { reference })));
  useEffect(() => {
    if (open === false) unavailable();
  }, [open]);

  if (!detail || !open) return null;
  return job.action === "approve" ? (
    <ApproveRequestSheet request={detail.request} lines={detail.lines} onClose={onClose} onApproved={() => onApproved(t("approve.done", { reference }))} />
  ) : (
    <OrderEditorSheet
      branchId={branch.id}
      branchName={branch.name}
      canAddSupplier={detail.permissions.buyer}
      fromRequest={{ requestId: job.requestId, reference, lines: orderLinesFromRequest(detail.lines) }}
      onClose={onClose}
      onSaved={onOrdered}
    />
  );
}
