import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { AlertTriangle } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Callout, EditorSheet, NumberField } from "@/components/admin/marketing/MarketingBits";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ReasonField } from "@/components/ui/reason-field";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { PurchasingForm } from "./PurchasingForm";
import { PostWarning } from "./PostWarning";
import { useKeptPost } from "./use-kept-post";
import { StockStaleBanner, useStockDirtyGuard } from "./StockFormGuard";
import {
  CORRECTION_REASON_CHIPS, parseStockError, parseWholeQuantity, RETURN_OUTCOME_OPTIONS, SUPPLIER_RETURN_REASON_CHIPS,
  type ReturnOutcomeValue,
} from "./stock-format";
import { PackQuantityField } from "./PackQuantityField";
import { BLANK_PACK_TEXT as BLANK, formatPackQuantity, formatUnits, packTextChanged, parsePackQuantity, type PackText } from "./purchase-pack";
import { SheetScanCheck } from "./scan/SheetScanCheck";
import { useQueryStatus } from "@/shared/convex/use-query-status";

type ReceiptLineRow = FunctionReturnType<typeof api.commerce.purchasing.receipt>["lines"][number];
type AdjustmentRow = FunctionReturnType<typeof api.commerce.purchasing.receiptAdjustments>["page"][number];

export function CorrectReceiptLineSheet({
  branchId,
  line,
  onClose,
  onCloseAutoFocus,
  onDone,
  onSwitchToReturn,
}: {
  branchId: Id<"branches">;
  line: ReceiptLineRow;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
  onDone: (resolvedReport: boolean) => void;
  /** Damaged goods leave through a supplier return, not a correction. */
  onSwitchToReturn?: () => void;
}) {
  const correctReceipt = useMutation(api.commerce.purchasing.correctReceipt);
  const [qty, setQty] = useState<PackText>(BLANK);
  const [reason, setReason] = useState("");
  const [report, setReport] = useState<{ id: Id<"stockProblemReports">; revision: number; quantity: number } | null>(null);
  const [blockedMessage, setBlockedMessage] = useState("");
  const [countedText, setCountedText] = useState("");
  const [confirmNegative, setConfirmNegative] = useState(false);
  const [reviewedSnapshot, setReviewedSnapshot] = useState<{ eligible: number; onHand: number; stockRevision: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // The report is part of what is posted: the correction made after one was opened is a post of its own.
  const posting = useKeptPost({ prefix: "gr-corr", entry: [qty, reason, countedText, confirmNegative, report?.id ?? null], saving, setSaving });

  const isDirty =
    packTextChanged(qty, BLANK) ||
    reason.trim() !== "" ||
    countedText.trim() !== "" ||
    confirmNegative ||
    report !== null;
  const { requestClose } = useStockDirtyGuard(isDirty, onClose, saving);

  const parsedQty = parsePackQuantity(qty, line, { max: line.eligible });
  const quantity = parsedQty.ok ? parsedQty.value : undefined;
  const previewResult = useQueryStatus(api.commerce.purchasing.correctionPreview, quantity ? { receiptLineId: line._id, quantity } : "skip");
  const previewError = previewResult.error ?? null;
  const preview = previewResult.data ?? undefined;

  if (preview && reviewedSnapshot === null) {
    setReviewedSnapshot({ eligible: preview.eligible, onHand: preview.onHand, stockRevision: preview.stockRevision });
  }

  const isStale = Boolean(
    reviewedSnapshot &&
      (line.eligible !== reviewedSnapshot.eligible ||
        (preview !== undefined && (preview.stockRevision !== reviewedSnapshot.stockRevision || preview.eligible !== reviewedSnapshot.eligible))),
  );
  const inlineQtyError = packTextChanged(qty, BLANK) && !parsedQty.ok ? parsedQty.error : undefined;
  const currentReport = report && preview?.stockRevision === report.revision && quantity === report.quantity ? report : null;
  const mayConfirmNegative = preview?.blockedBy === "negative_stock" && currentReport !== null;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (posting.resend()) return;
    if (!parsedQty.ok || !parsedQty.value) {
      setError(parsedQty.ok ? "Enter how many units to remove." : parsedQty.error);
      document.getElementById("gr-corr-qty")?.focus();
      return;
    }
    if (!reason.trim()) {
      setError("Enter a reason for this correction.");
      document.getElementById("gr-corr-reason")?.focus();
      return;
    }
    if (previewError) {
      setError(parseStockError(previewError, "Cannot preview this receipt correction.").message);
      document.getElementById("gr-corr-qty")?.focus();
      return;
    }
    if (isStale || !preview) {
      setError("Balance or eligible quantity changed while reviewing. Click Review updated balance above before posting.");
      return;
    }

    let negativeOverride: { countedOnHand: number; stockRevision: number } | undefined;
    if (mayConfirmNegative && currentReport) {
      if (!confirmNegative) {
        setError("Record the physical count and check the confirmation box to post a negative-balance correction.");
        document.getElementById("gr-corr-confirm-neg")?.focus();
        return;
      }
      const parsedCount = parseWholeQuantity(countedText, { allowZero: true, label: "Physical count" });
      if (!parsedCount.ok || parsedCount.value === undefined) {
        setError(parsedCount.ok ? "Enter the physical count." : parsedCount.error);
        document.getElementById("gr-corr-count")?.focus();
        return;
      }
      negativeOverride = { countedOnHand: parsedCount.value, stockRevision: currentReport.revision };
    }

    const args = {
      receiptLineId: line._id,
      quantity: parsedQty.value,
      reason: reason.trim(),
      ...(currentReport ? { reportId: currentReport.id } : {}),
      negativeOverride,
    };
    await posting.send({
      post: (operationKey) => correctReceipt({ ...args, operationKey }),
      done: (result) => {
        if (result.outcome !== "reported") return onDone(Boolean(result.resolvedReportId));
        setReport({ id: result.reportId, revision: result.stockRevision, quantity: result.requestedQuantity });
        setBlockedMessage(result.blockedBy === "lot_reconciliation"
          ? "Count or adjust the affected lots under Transfers & Lots, then review this correction again."
          : "Record the shelf count and confirm the negative-balance correction.");
        setSaving(false);
      },
      refused: (cause) => setError(parseStockError(cause, "Could not post receipt correction.").message),
    });
  }

  return (
    <EditorSheet
      open
      onClose={requestClose}
      onCloseAutoFocus={onCloseAutoFocus}
      header={
        <>
          <SheetTitle>Correct quantity</SheetTitle>
          <SheetDescription>
            {line.item.productName} · {line.item.variantLabel} · Up to {formatPackQuantity(line.eligible, line)} eligible. For counting or posting errors: the units become due again on the order.
          </SheetDescription>
        </>
      }
    >
      <PurchasingForm
        onSubmit={handleSubmit}
        onCancel={requestClose}
        saving={saving}
        error={error}
        submitLabel={
          preview?.blockedBy
            ? mayConfirmNegative
              ? "Confirm negative correction"
              : "Open reconciliation report"
            : "Post correction"
        }
        footerSummary={posting.warning ? <PostWarning>{posting.warning}</PostWarning> : undefined}
      >
        <SheetScanCheck branchId={branchId} />
        {isStale && reviewedSnapshot ? (
          <StockStaleBanner
            title="Balance or eligible quantity changed"
            description={`Observed On hand ${reviewedSnapshot.onHand} / eligible ${reviewedSnapshot.eligible} changed to On hand ${preview?.onHand ?? reviewedSnapshot.onHand} / eligible ${preview?.eligible ?? line.eligible}. Your typed correction is preserved — review before posting.`}
            actionLabel="Review updated balance"
            onReview={() => {
              setReviewedSnapshot({
                eligible: preview?.eligible ?? line.eligible,
                onHand: preview?.onHand ?? reviewedSnapshot.onHand,
                stockRevision: preview?.stockRevision ?? reviewedSnapshot.stockRevision,
              });
              setError("");
              // An unanswered post goes again only as it was entered. A new one can't use this count: it was for the balance before.
              if (posting.unanswered) return;
              setConfirmNegative(false);
              setCountedText("");
            }}
          />
        ) : null}

        {blockedMessage ? (
          <Callout tone="info" role="status" title="Reconciliation report opened">
            {blockedMessage}
          </Callout>
        ) : null}

        <PackQuantityField
          id="gr-corr-qty"
          label={`Units to remove (max ${formatUnits(line.eligible, line)})`}
          line={line}
          value={qty}
          max={line.eligible}
          error={inlineQtyError}
          onChange={(patch) => setQty((current) => ({ ...current, ...patch }))}
        />

        {previewError ? (
          <Callout tone="warning" role="alert" title="Cannot preview correction">
            {parseStockError(previewError, "Check the quantity and try again.").message}
          </Callout>
        ) : preview ? (
          <Callout
            tone={preview.blockedBy ? "warning" : "info"}
            title={preview.blockedBy === "lot_reconciliation" ? "Review the affected lots" : preview.negative ? "Balance would become negative" : "Effect preview"}
          >
            <p className="tabular-nums">
              On hand: <strong>{formatUnits(preview.onHand, line)}</strong> → <strong>{formatUnits(preview.onHandAfter, line)}</strong>
            </p>
            {preview.dueBefore !== null && preview.dueAfter !== null ? (
              <p className="tabular-nums">
                Order still due: <strong>{formatUnits(preview.dueBefore, line)}</strong> → <strong>{formatUnits(preview.dueAfter, line)}</strong>
                {preview.remainderClosed ? " (corrected units stay closed)" : ""}
              </p>
            ) : null}
          </Callout>
        ) : null}

        <ReasonField
          id="gr-corr-reason"
          label="Reason"
          value={reason}
          onChange={setReason}
          chips={CORRECTION_REASON_CHIPS}
        />
        {onSwitchToReturn ? (
          <p className="text-xs text-muted-foreground">
            Goods damaged, expired or the wrong item?{" "}
            <button type="button" className="font-medium text-foreground underline underline-offset-4" onClick={onSwitchToReturn}>
              Return them to the supplier instead
            </button>
          </p>
        ) : null}

        {mayConfirmNegative ? (
          <div className="grid gap-3 rounded-lg border border-amber-300/60 bg-amber-50/60 p-3.5 dark:border-amber-500/30 dark:bg-amber-950/20">
            <div className="flex items-start gap-2 text-xs font-medium text-amber-900 dark:text-amber-200">
              <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span>Reconciliation report opened. Record physical shelf count to confirm negative override (sets Needs recount).</span>
            </div>
            <div className="grid gap-1">
              <Label htmlFor="gr-corr-count">Physical count on shelf{line.item.stockUnit ? ` (${line.item.stockUnit})` : ""}</Label>
              <NumberField
                id="gr-corr-count"
                value={countedText}
                onChange={(e) => setCountedText(e.target.value)}
                placeholder="0"
              />
            </div>
            <label className="flex items-start gap-2 text-xs text-foreground">
              <input
                id="gr-corr-confirm-neg"
                type="checkbox"
                checked={confirmNegative}
                onChange={(e) => setConfirmNegative(e.target.checked)}
                className="mt-0.5 size-4 accent-foreground"
              />
              <span>Confirm negative-balance correction after verifying shelf count.</span>
            </label>
          </div>
        ) : null}
      </PurchasingForm>
    </EditorSheet>
  );
}

export function ReturnToSupplierSheet({
  branchId,
  line,
  onClose,
  onCloseAutoFocus,
  onDone,
}: {
  branchId: Id<"branches">;
  line: ReceiptLineRow;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
  onDone: (result: { adjustmentId: Id<"supplierReceiptAdjustments">; outcome: ReturnOutcomeValue; quantity: number }) => void;
}) {
  const submitReturn = useMutation(api.commerce.purchasing.supplierReturn);
  const [qty, setQty] = useState<PackText>(BLANK);
  const [reason, setReason] = useState("");
  const [outcome, setOutcome] = useState<ReturnOutcomeValue | null>(null);
  const [supplierReference, setSupplierReference] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const posting = useKeptPost({ prefix: "gr-ret", entry: [qty, reason, outcome, supplierReference], saving, setSaving });

  const isDirty = packTextChanged(qty, BLANK) || reason.trim() !== "" || supplierReference.trim() !== "" || outcome !== null;
  const { requestClose } = useStockDirtyGuard(isDirty, onClose, saving);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (posting.resend()) return;
    const parsed = parsePackQuantity(qty, line, { max: line.eligible });
    if (!parsed.ok || !parsed.value) {
      setError(parsed.ok ? "Enter return quantity." : parsed.error);
      document.getElementById("ret-qty")?.focus();
      return;
    }
    if (!reason.trim()) {
      setError("Enter a return reason.");
      document.getElementById("ret-reason")?.focus();
      return;
    }
    if (!outcome) {
      setError("Choose what the supplier will do.");
      document.getElementById("ret-outcome-credit_expected")?.focus();
      return;
    }
    const args = {
      receiptLineId: line._id,
      quantity: parsed.value,
      reason: reason.trim(),
      outcome,
      supplierReference: supplierReference.trim() || undefined,
    };
    await posting.send({
      post: (operationKey) => submitReturn({ ...args, operationKey }),
      done: (result) => onDone({ adjustmentId: result.id as Id<"supplierReceiptAdjustments">, outcome, quantity: args.quantity }),
      refused: (cause) => setError(parseStockError(cause, "Could not post supplier return.").message),
    });
  }

  return (
    <EditorSheet
      open
      onClose={requestClose}
      onCloseAutoFocus={onCloseAutoFocus}
      header={
        <>
          <SheetTitle>Return to supplier</SheetTitle>
          <SheetDescription>
            {line.item.productName} · {line.item.variantLabel} · Up to {formatPackQuantity(line.eligible, line)} eligible. Order accepted quantities stay unchanged.
          </SheetDescription>
        </>
      }
    >
      <PurchasingForm onSubmit={handleSubmit} onCancel={requestClose} saving={saving} error={error} submitLabel="Post supplier return"
        footerSummary={posting.warning ? <PostWarning>{posting.warning}</PostWarning> : undefined}>
        <SheetScanCheck branchId={branchId} />
        <PackQuantityField
          id="ret-qty"
          label={`Quantity leaving stock (max ${formatUnits(line.eligible, line)})`}
          line={line}
          value={qty}
          max={line.eligible}
          onChange={(patch) => setQty((current) => ({ ...current, ...patch }))}
        />
        <ReasonField
          id="ret-reason"
          label="Reason"
          value={reason}
          onChange={setReason}
          chips={SUPPLIER_RETURN_REASON_CHIPS}
        />
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium text-foreground">Outcome (required)</legend>
          {RETURN_OUTCOME_OPTIONS.map((option) => (
            <label key={option.value} className="flex items-start gap-2.5 rounded-md border border-border p-2.5 text-sm has-[:checked]:border-foreground">
              <input
                id={`ret-outcome-${option.value}`}
                type="radio"
                name="ret-outcome"
                value={option.value}
                checked={outcome === option.value}
                onChange={() => setOutcome(option.value)}
                className="mt-0.5 size-4 accent-foreground"
              />
              <span className="grid gap-0.5">
                <span className="font-medium text-foreground">{option.label}</span>
                <span className="text-xs text-muted-foreground">{option.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <div className="grid gap-1.5">
          <Label htmlFor="ret-ref">Supplier return / RMA reference (optional)</Label>
          <Input id="ret-ref" value={supplierReference} onChange={(e) => setSupplierReference(e.target.value)} />
        </div>
      </PurchasingForm>
    </EditorSheet>
  );
}

export function ReverseReturnSheet({
  branchId,
  adjustment,
  onClose,
  onCloseAutoFocus,
  onDone,
}: {
  branchId: Id<"branches">;
  adjustment: AdjustmentRow;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
  onDone: () => void;
}) {
  const reverseReturn = useMutation(api.commerce.purchasing.reverseReturn);
  const maxQty = adjustment.quantity - adjustment.reversedQuantity;
  const [qtyText, setQtyText] = useState(String(maxQty));
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const posting = useKeptPost({ prefix: "gr-revret", entry: [qtyText, reason], saving, setSaving });

  const isDirty = qtyText !== String(maxQty) || reason.trim() !== "";
  const { requestClose } = useStockDirtyGuard(isDirty, onClose, saving);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (posting.resend()) return;
    const parsed = parseWholeQuantity(qtyText, { allowZero: false, max: maxQty });
    if (!parsed.ok || !parsed.value) {
      setError(parsed.ok ? "Enter quantity to reverse." : parsed.error);
      document.getElementById("rev-ret-qty")?.focus();
      return;
    }
    if (!reason.trim()) {
      setError("Enter a reason for reversing this supplier return.");
      document.getElementById("rev-ret-reason")?.focus();
      return;
    }
    const args = { adjustmentId: adjustment._id, quantity: parsed.value, reason: reason.trim() };
    await posting.send({
      post: (operationKey) => reverseReturn({ ...args, operationKey }),
      done: onDone,
      refused: (cause) => setError(parseStockError(cause, "Could not reverse supplier return.").message),
    });
  }

  return (
    <EditorSheet
      open
      onClose={requestClose}
      onCloseAutoFocus={onCloseAutoFocus}
      header={
        <>
          <SheetTitle>Reverse supplier return</SheetTitle>
          <SheetDescription>
            {adjustment.item.productName} · {adjustment.item.variantLabel} (up to {maxQty} reversible)
          </SheetDescription>
        </>
      }
    >
      <PurchasingForm onSubmit={handleSubmit} onCancel={requestClose} saving={saving} error={error} submitLabel="Post reversal"
        footerSummary={posting.warning ? <PostWarning>{posting.warning}</PostWarning> : undefined}>
        <SheetScanCheck branchId={branchId} />
        <div className="grid gap-1.5">
          <Label htmlFor="rev-ret-qty">Quantity to restore (max {maxQty})</Label>
          <NumberField id="rev-ret-qty" value={qtyText} onChange={(e) => setQtyText(e.target.value)} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="rev-ret-reason">Reason</Label>
          <Input id="rev-ret-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
      </PurchasingForm>
    </EditorSheet>
  );
}
