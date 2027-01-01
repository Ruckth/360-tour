import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { resortTodayIso } from "convex/shared/time";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ArrowLeft, Check, Pencil, Send, ShoppingCart, Undo2 } from "lucide-react";
import { flushSync } from "react-dom";
import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { PHONE_LIST } from "./phone-list";
import { PurchasingForm } from "./PurchasingForm";
import { STOCK_TABLE } from "./stock-table";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import {
  Callout,
  EditorSheet,
  NoticeBar,
  useNotice,
} from "@/components/admin/marketing/MarketingBits";
import { SegmentedTabs, tabPanelProps } from "@/components/ui/segmented-tabs";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MoreMenu } from "@/components/ui/more-menu";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { staffDateTime } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import Link from "@/platform/link";
import { useRouter, useSearchParams } from "@/platform/navigation";
import { withSearch, type AppHref } from "@/platform/href";
import { PurchaseEventHistory } from "./PurchaseEventHistory";
import {
  createOperationKey,
  ORDER_STATUS_META,
  parseStockError,
  REQUEST_STATUS_META,
  stockReturnLabel,
} from "./stock-format";
import { sanitizeStockReturnTo } from "./stock-return";
import { RequestStockContext } from "./RequestStockContext";
import { formatPackQuantity, packDraft } from "./purchase-pack";
import { orderLinesFromRequest } from "./purchase-request-lines";
import { StockStaleBanner, useStockDirtyGuard } from "./StockFormGuard";
import { ApproveRequestSheet, BranchStockAccessSheet, nearby, OrderEditorSheet, RequestEditorSheet } from "./lazy-sheets";
import { TabTitle } from "@/lib/react/use-tab-title";

export function PurchaseRequestDetailView({ requestId }: { requestId: string }) {
  const { current: branch, branches, select: selectBranch } = useAdminBranch();
  const t = useTranslations("Commerce.stock.purchasing.request");
  const router = useRouter();
  const searchParams = useSearchParams();
  const returnTo = sanitizeStockReturnTo(searchParams.get("returnTo"));
  const confirm = useConfirm();
  const { notice, show, clear } = useNotice();

  const id = requestId as Id<"purchaseRequests">;
  const detail = useQuery(api.commerce.purchasing.request, { requestId: id });
  const coverage = useQuery(api.commerce.purchasing.requestApproverCoverage,
    detail?.request.mine && branch?.id === detail.request.branchId &&
    (detail.request.status === "draft" || detail.request.status === "needs_changes" || detail.request.status === "awaiting_approval")
      ? { branchId: detail.request.branchId } : "skip");
  const copyRequest = useMutation(api.commerce.purchasing.copyPurchaseRequest);
  const [copyKey, setCopyKey] = useState(() => createOperationKey("pr-copy"));
  const [accessOpen, setAccessOpen] = useState(false);
  const [tab, setTab] = useState<"overview" | "history">("overview");

  const { results: events, status: historyStatus, loadMore: loadMoreHistory } = usePaginatedQuery(
    api.commerce.purchasing.history,
    branch && detail && tab === "history"
      ? { branchId: detail.request.branchId, entity: "request", entityId: detail.request._id }
      : "skip",
    { initialNumItems: 20 },
  );

  const submitReq = useMutation(api.commerce.purchasing.submitRequestForApproval);
  const withdrawReq = useMutation(api.commerce.purchasing.withdrawPendingRequest);
  const removeReq = useMutation(api.commerce.purchasing.removeRequest);
  const sendBackReq = useMutation(api.commerce.purchasing.sendBackPurchaseRequest);
  const declineReq = useMutation(api.commerce.purchasing.declinePurchaseRequest);
  const closeReq = useMutation(api.commerce.purchasing.closePurchaseRequest);

  const [editOpen, setEditOpen] = useState(searchParams.get("edit") === "1");
  const [createOrderOpen, setCreateOrderOpen] = useState(false);
  const [approveOpen, setApproveOpen] = useState(false);
  const [reasonAction, setReasonAction] = useState<{
    action: "send_back" | "decline" | "discard" | "close";
    revision: number;
  } | null>(null);
  const [submitWarning, setSubmitWarning] = useState<string>();
  const [busy, setBusy] = useState(false);

  if (!branch) return null;
  if (detail === undefined) return <SkeletonRows label="Loading purchase request" rows={5} />;

  const { request, lines, orders, permissions } = detail;
  const requestPath: AppHref = `/admin/stock/purchasing/requests/${request._id}`;

  if (request.branchId !== branch.id) {
    const targetBranch = branches.find((b) => b.id === request.branchId);
    return (
      <Callout
        tone="warning"
        title="Different branch selected"
        action={
          <div className="flex flex-wrap gap-2">
            {targetBranch ? (
              <Button type="button" size="sm" onClick={() => void selectBranch(targetBranch.id)}>
                Switch to {targetBranch.name}
              </Button>
            ) : null}
            <ButtonLink href={returnTo ?? "/admin/stock/purchasing?tab=requests"} variant={targetBranch ? "ghost" : "default"} size="sm">
              Back to {stockReturnLabel(returnTo, "Requests")}
            </ButtonLink>
          </div>
        }
      >
        This purchase request ({request.reference}) belongs to {targetBranch ? targetBranch.name : "another branch"}. Switch to its branch to review or act on it, or return to the list.
      </Callout>
    );
  }

  const canEdit = permissions.requester && request.mine && (request.status === "draft" || request.status === "needs_changes");
  const requestedUnits = lines.reduce((total, line) => total + line.quantity, 0);
  const canWithdraw = request.mine && request.status === "awaiting_approval";
  const canDecide = permissions.approver && !request.mine && request.status === "awaiting_approval";
  const hasAvailableForOrder = request.status === "approved" && lines.some((l) => l.available > 0);
  const canCreateOrder = permissions.buyer && hasAvailableForOrder;
  const fullyOrdered = request.status === "approved" && lines.length > 0 && !hasAvailableForOrder;
  const canCloseDemand = permissions.lead && hasAvailableForOrder;
  const canCopy = permissions.requester && request.mine &&
    (request.status === "declined" || request.status === "closed" || request.status === "needs_changes");

  async function handleCopy() {
    setBusy(true);
    try {
      const result = await copyRequest({ requestId: request._id, operationKey: copyKey });
      const search = new URLSearchParams({ edit: "1" });
      if (result.skipped) search.set("skipped", String(result.skipped));
      if (returnTo) search.set("returnTo", returnTo);
      setCopyKey(createOperationKey("pr-copy"));
      router.push(`/admin/stock/purchasing/requests/${result.id}?${search}`);
    } catch (cause) {
      show(parseStockError(cause, "Could not copy request.").message, "danger");
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitNow() {
    if (request.needBy && request.needBy < resortTodayIso()) {
      show("Update or clear the past need-by date before submitting.", "danger");
      setEditOpen(true);
      return;
    }
    setBusy(true);
    try {
      const result = await submitReq({
        requestId: request._id,
        expectedRevision: request.revision,
        operationKey: createOperationKey("pr-submit"),
      });
      setSubmitWarning(result.warning);
      show(t("submitted"), "success");
    } catch (cause) {
      show(parseStockError(cause, "Could not submit request.").message, "danger");
    } finally {
      setBusy(false);
    }
  }

  async function handleWithdraw() {
    setBusy(true);
    try {
      await withdrawReq({
        requestId: request._id,
        expectedRevision: request.revision,
        operationKey: createOperationKey("pr-withdraw"),
      });
      show("Request withdrawn to draft.", "success");
    } catch (cause) {
      show(parseStockError(cause, "Could not withdraw request.").message, "danger");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteDraft() {
    const ok = await confirm({
      title: `Delete draft ${request.reference}?`,
      description: "This hides the draft from normal lists. History retains who deleted it and when.",
      confirmLabel: "Delete draft",
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await removeReq({
        requestId: request._id,
        expectedRevision: request.revision,
        operationKey: createOperationKey("pr-del"),
      });
      router.push("/admin/stock/purchasing?tab=requests");
    } catch (cause) {
      show(parseStockError(cause, "Could not delete draft.").message, "danger");
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-5">
      <NoticeBar notice={notice} onClose={clear} />

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="grid gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <ButtonLink href={returnTo ?? "/admin/stock/purchasing?tab=requests"} variant="ghost" size="sm" className="-ml-2">
              <ArrowLeft aria-hidden className="size-4" />
              {stockReturnLabel(returnTo, "Requests")}
            </ButtonLink>
            <span className="text-xs text-muted-foreground">· {branch.name}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="font-mono text-xl font-semibold text-foreground">{request.reference}</h2>
            <TabTitle record={request.reference} />
            <StatusBadge {...(fullyOrdered ? { ...REQUEST_STATUS_META.approved, label: "Fully ordered" } : REQUEST_STATUS_META[request.status])} />
          </div>
          <p className="text-xs text-muted-foreground">
            Requested by {request.requesterLabel}
            {` · ${requestedUnits.toLocaleString("en-US")} ${requestedUnits === 1 ? "unit" : "units"}`}
            {request.needBy ? ` · Need by ${request.needBy}` : ""}
            {" · Updated "}
            {staffDateTime(request.updatedAt)}
          </p>
          {request.note ? (
            <p className="mt-0.5 whitespace-pre-wrap wrap-anywhere text-sm text-muted-foreground">
              <strong className="text-foreground">Requester note:</strong> {request.note}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canEdit ? (
            <Button type="button" disabled={busy} onClick={() => void handleSubmitNow()}>
              <Send aria-hidden className="size-4" />
              {request.status === "needs_changes" ? "Resubmit" : "Submit for approval"}
            </Button>
          ) : null}
          {canEdit ? (
            <Button type="button" variant="ghost" disabled={busy} {...nearby(RequestEditorSheet)} onClick={() => setEditOpen(true)}>
              <Pencil aria-hidden className="size-4" />
              Edit
            </Button>
          ) : null}
          {canCopy ? (
            <Button type="button" variant="ghost" disabled={busy} onClick={() => void handleCopy()}>
              Copy to new request
            </Button>
          ) : null}
          {canWithdraw ? (
            <Button type="button" variant="ghost" disabled={busy} onClick={() => void handleWithdraw()}>
              <Undo2 aria-hidden className="size-4" />
              Withdraw to draft
            </Button>
          ) : null}
          {canDecide ? (
            <>
              <Button type="button" disabled={busy} {...nearby(ApproveRequestSheet)} onClick={() => setApproveOpen(true)}>
                <Check aria-hidden className="size-4" />
                Approve
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => setReasonAction({ action: "send_back", revision: request.revision })}
              >
                Send back
              </Button>
            </>
          ) : null}
          {canCreateOrder ? (
            <Button type="button" {...nearby(OrderEditorSheet)} onClick={() => setCreateOrderOpen(true)}>
              <ShoppingCart aria-hidden className="size-4" />
              Create order
            </Button>
          ) : null}

          <MoreMenu
            label="More request actions"
            items={[
              {
                label: "Decline request",
                hidden: !canDecide,
                destructive: true,
                onSelect: () => setReasonAction({ action: "decline", revision: request.revision }),
              },
              {
                label: "Close uncommitted demand",
                hidden: !canCloseDemand,
                destructive: true,
                onSelect: () => setReasonAction({ action: "close", revision: request.revision }),
              },
              {
                label: request.status === "needs_changes" ? "Discard request" : "Delete draft",
                hidden: !canEdit,
                destructive: true,
                onSelect: () => {
                  if (request.status === "needs_changes") {
                    setReasonAction({ action: "discard", revision: request.revision });
                  } else {
                    void handleDeleteDraft();
                  }
                },
              },
            ]}
          />
        </div>
      </div>

      {coverage?.otherApprovers === 0 ? (
        <Callout tone="warning" action={coverage.canManageAccess ? (
          <Button type="button" size="sm" variant="ghost" {...nearby(BranchStockAccessSheet)} onClick={() => setAccessOpen(true)}>Branch stock access</Button>
        ) : undefined}>
          No other stock approver at {coverage.branchName}. Ask the owner to assign one in Branch stock access.
        </Callout>
      ) : submitWarning && coverage === undefined && request.status === "awaiting_approval" ? (
        <Callout tone="warning">{submitWarning}</Callout>
      ) : request.mine && request.status === "awaiting_approval" && permissions.approver ? (
        <Callout tone="info">
          Self-approval is disabled. Another branch approver must review this request.
        </Callout>
      ) : null}

      {request.lastReason ? (
        <Callout tone={request.status === "declined" ? "danger" : "warning"} title="Latest decision note">
          {request.lastReason}
          {request.decidedByLabel ? ` — ${request.decidedByLabel}` : ""}
        </Callout>
      ) : null}

      {request.copiedFromId ? (
        <Callout tone="info">
          Copied from <Link className="underline" href={`/admin/stock/purchasing/requests/${request.copiedFromId}`}>{request.copiedFromReference}</Link>.
        </Callout>
      ) : null}

      <SegmentedTabs
        id="pr-detail"
        label="Purchase request tabs"
        value={tab}
        onValueChange={setTab}
        tabs={[
          { value: "overview", label: "Overview" },
          { value: "history", label: "History" },
        ]}
      />

      {tab === "overview" ? (
        <div {...tabPanelProps("pr-detail", "overview")} className="grid gap-5">
          <Card className={cn("overflow-hidden", PHONE_LIST)}>
            <table className={STOCK_TABLE.table}>
              <thead className={STOCK_TABLE.head}>
                <tr>
                  <th scope="col" className={STOCK_TABLE.th}>Item</th>
                  <th scope="col" className={cn(STOCK_TABLE.th, "text-right")}>Requested</th>
                  <th scope="col" className={cn(STOCK_TABLE.th, "text-right")}>Approved</th>
                  <th scope="col" className={cn(STOCK_TABLE.th, "text-right")}>Committed</th>
                  <th scope="col" className={cn(STOCK_TABLE.th, "text-right")}>Available</th>
                </tr>
              </thead>
              <tbody className={STOCK_TABLE.body}>
                {lines.map((line) => (
                  <tr key={line._id} className={STOCK_TABLE.row}>
                    <td data-label="Item" className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled)}>
                      <span className="block font-medium text-foreground">{line.item.productName}</span>
                      <span className="text-xs text-muted-foreground">
                        {line.item.variantLabel}
                        {line.item.sku ? ` · ${line.item.sku}` : ""}
                      </span>
                      <RequestStockContext line={line} />
                    </td>
                    <td data-label="Requested" className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled, "font-mono tabular-nums lg:text-right")}>
                      {formatPackQuantity(line.quantity, line)}
                    </td>
                    <td data-label="Approved" className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled, "font-mono tabular-nums lg:text-right")}>
                      {formatPackQuantity(line.approvedQuantity, line)}
                    </td>
                    <td data-label="Committed" className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled, "font-mono tabular-nums lg:text-right", line.committedQuantity === 0 && "max-lg:hidden")}>
                      {formatPackQuantity(line.committedQuantity, line)}
                    </td>
                    <td data-label="Available" className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled, "font-mono font-semibold tabular-nums lg:text-right")}>
                      {formatPackQuantity(line.available, line)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          <section aria-label="Linked purchase orders" className="grid gap-3">
            <h3 className="text-sm font-semibold text-foreground">Linked orders ({orders.length})</h3>
            <Card className={cn("overflow-hidden", PHONE_LIST)}>
              {orders.length === 0 ? (
                <EmptyState compact>No purchase orders have been created from this request yet.</EmptyState>
              ) : (
                <ul className="divide-y divide-border">
                  {orders.map((po) => (
                    <li key={po._id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                      <div>
                        <Link
                          href={`/admin/stock/purchasing/orders/${po._id}`}
                          className="font-mono text-sm font-semibold text-foreground hover:underline"
                        >
                          {po.reference}
                        </Link>
                        <p className="text-xs text-muted-foreground">
                          {po.supplier.name} · Ordered {po.orderedUnits} · Accepted {po.acceptedUnits} · Due {po.dueUnits}
                        </p>
                      </div>
                      <StatusBadge {...ORDER_STATUS_META[po.status]} />
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </section>
        </div>
      ) : (
        <div {...tabPanelProps("pr-detail", "history")}>
          <div>
            <PurchaseEventHistory
              events={events}
              loading={historyStatus === "LoadingFirstPage"}
              hasMore={historyStatus === "CanLoadMore"}
              loadingMore={historyStatus === "LoadingMore"}
              onLoadMore={() => loadMoreHistory(20)}
            />
          </div>
        </div>
      )}

      {accessOpen && coverage?.canManageAccess ? (
        <BranchStockAccessSheet branchId={branch.id} branchName={branch.name}
          onClose={() => setAccessOpen(false)} onSaved={(message) => show(message, "success")} />
      ) : null}

      {editOpen && canEdit ? (
        <RequestEditorSheet
          branchId={branch.id}
          branchName={branch.name}
          canSetReorderPoint={permissions.lead}
          copySkipped={request.copiedFromId ? Number(searchParams.get("skipped")) : 0}
          liveRevision={request.revision}
          existing={{
            requestId: request._id,
            revision: request.revision,
            needBy: request.needBy,
            note: request.note,
            lines: lines.map((line) => ({
              variantId: line.variantId,
              productName: line.item.productName,
              variantLabel: line.item.variantLabel,
              sku: line.item.sku,
              ...packDraft(line.quantity, line),
            })),
          }}
          // The sheet asks before it closes, and a save keeps the inputs: dropping ?edit=1 never asks again.
          onClose={() => {
            setEditOpen(false);
            if (searchParams.get("edit") === "1") router.replace(withSearch(requestPath, returnTo ? `returnTo=${encodeURIComponent(returnTo)}` : ""), { ignoreBlocker: true });
          }}
          onSaved={(_, { submitted, warning }) => {
            // Saved: the sheet closes first, so only other unsaved work asks.
            flushSync(() => setEditOpen(false));
            if (searchParams.get("edit") === "1") router.replace(withSearch(requestPath, returnTo ? `returnTo=${encodeURIComponent(returnTo)}` : ""), { onlyWhileOn: requestPath });
            setSubmitWarning(warning);
            show(submitted ? t("submitted") : "Request updated.", "success");
          }}
        />
      ) : null}

      {createOrderOpen ? (
        <OrderEditorSheet
          branchId={branch.id}
          branchName={branch.name}
          canAddSupplier={permissions.buyer}
          fromRequest={{
            requestId: request._id,
            reference: request.reference,
            lines: orderLinesFromRequest(lines),
          }}
          onClose={() => setCreateOrderOpen(false)}
          onSaved={(orderId) => {
            // Saved: the sheet closes first, so only other unsaved work asks, and a save that
            // finishes after staff left this request doesn't move them.
            flushSync(() => setCreateOrderOpen(false));
            router.push(`/admin/stock/purchasing/orders/${orderId}?returnTo=${encodeURIComponent(requestPath)}`, { onlyWhileOn: requestPath });
          }}
        />
      ) : null}

      {approveOpen ? (
        <ApproveRequestSheet
          request={request}
          lines={lines}
          onClose={() => setApproveOpen(false)}
          onApproved={() => {
            setApproveOpen(false);
            show("Purchase request approved.", "success");
          }}
        />
      ) : null}

      {reasonAction ? (
        <RequestReasonActionSheet
          action={reasonAction.action}
          reference={request.reference}
          initialRevision={reasonAction.revision}
          liveRevision={request.revision}
          onClose={() => setReasonAction(null)}
          onConfirm={async (reason, expectedRevision) => {
            const opKey = createOperationKey(`pr-${reasonAction.action}`);
            if (reasonAction.action === "send_back") {
              await sendBackReq({ requestId: request._id, expectedRevision, reason, operationKey: opKey });
              show("Request sent back for changes.", "success");
            } else if (reasonAction.action === "decline") {
              await declineReq({ requestId: request._id, expectedRevision, reason, operationKey: opKey });
              show("Request declined.", "success");
            } else if (reasonAction.action === "close") {
              await closeReq({ requestId: request._id, expectedRevision, reason, operationKey: opKey });
              show("Uncommitted demand closed.", "success");
            } else {
              await removeReq({ requestId: request._id, expectedRevision, reason, operationKey: opKey });
              // Deleted with the typed reason: the sheet closes first, so only other unsaved work asks.
              flushSync(() => setReasonAction(null));
              router.push("/admin/stock/purchasing?tab=requests", { onlyWhileOn: requestPath });
              return;
            }
            setReasonAction(null);
          }}
        />
      ) : null}
    </div>
  );
}

function RequestReasonActionSheet({
  action,
  reference,
  initialRevision,
  liveRevision,
  onClose,
  onConfirm,
}: {
  action: "send_back" | "decline" | "discard" | "close";
  reference: string;
  initialRevision: number;
  liveRevision: number;
  onClose: () => void;
  onConfirm: (reason: string, expectedRevision: number) => Promise<void>;
}) {
  const [reviewedRevision, setReviewedRevision] = useState(initialRevision);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const { requestClose } = useStockDirtyGuard(reason.trim() !== "", onClose, saving);
  const isStale = liveRevision !== reviewedRevision;

  const copy = {
    send_back: { title: `Send ${reference} back for changes`, submit: "Send back", hint: "The requester can revise and resubmit it." },
    decline: { title: `Decline ${reference}`, submit: "Decline request", hint: "Declined requests cannot be reopened." },
    discard: { title: `Discard ${reference}`, submit: "Discard request", hint: "Hides this request and records the reason in History." },
    close: { title: `Close uncommitted demand on ${reference}`, submit: "Close demand", hint: "Prevents new orders from allocating remaining approved units. Linked orders stay intact." },
  }[action];

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (!reason.trim()) {
      setError("A reason is required.");
      document.getElementById("pr-action-reason")?.focus();
      return;
    }
    if (isStale) {
      setError("This request changed while open. Review the updated revision above before confirming.");
      return;
    }
    setSaving(true);
    try {
      await onConfirm(reason.trim(), reviewedRevision);
    } catch (cause) {
      setError(parseStockError(cause, "Action failed. Review the latest state and try again.").message);
      setSaving(false);
    }
  }

  return (
    <EditorSheet
      open
      onClose={requestClose}
      header={
        <>
          <SheetTitle>{copy.title}</SheetTitle>
          <SheetDescription>{copy.hint}</SheetDescription>
        </>
      }
    >
      <PurchasingForm
        onSubmit={handleSubmit}
        onCancel={requestClose}
        saving={saving}
        error={error}
        submitLabel={copy.submit}
      >
        {isStale ? (
          <StockStaleBanner
            title="Request changed while open"
            description={`This request moved from revision ${reviewedRevision} to ${liveRevision}. Your reason is preserved — review the latest state before confirming.`}
            actionLabel="Review updated request"
            onReview={() => {
              setReviewedRevision(liveRevision);
              setError("");
            }}
          />
        ) : null}
        <div className="grid gap-1.5">
          <Label htmlFor="pr-action-reason">Reason</Label>
          <Input
            id="pr-action-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Enter reason…"
          />
        </div>
      </PurchasingForm>
    </EditorSheet>
  );
}
