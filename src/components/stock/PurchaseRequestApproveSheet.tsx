import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { EditorSheet } from "@/components/admin/marketing/MarketingBits";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { PurchasingForm } from "./PurchasingForm";
import { PackQuantityField } from "./PackQuantityField";
import { describePack, formatPackQuantity, formatUnitCost, formatUnits, packDraft, packTextChanged, parsePackQuantity, type PackText } from "./purchase-pack";
import { createOperationKey, parseStockError } from "./stock-format";
import { StockStaleBanner, useStockDirtyGuard } from "./StockFormGuard";
import { SheetScanCheck } from "./scan/SheetScanCheck";

type RequestDetail = FunctionReturnType<typeof api.commerce.purchasing.request>;
type RequestRow = RequestDetail["request"];
type RequestLineRow = RequestDetail["lines"][number];

/** What helps decide one line: stock, what is coming, other approved demand and the last cost. */
export function RequestStockContext({ line: { context, item } }: { line: RequestLineRow }) {
  // The last order may have used another pack (or none), so its price names what it priced.
  const last = { pack: context.lastPack, item };
  return (
    <dl className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
      <div className="flex gap-1"><dt>On hand</dt><dd>{formatUnits(context.onHand, { item })}</dd></div>
      <div className="flex gap-1"><dt>On order</dt><dd>{formatUnits(context.onOrder, { item })}</dd></div>
      <div className="flex gap-1"><dt>Other open demand</dt><dd>{formatUnits(context.otherDemand, { item })}</dd></div>
      {context.lastUnitCost !== undefined ? (
        <div className="flex gap-1">
          <dt>Last unit cost</dt>
          <dd>{context.lastUnitCost == null ? "—" : formatUnitCost(context.lastUnitCost, last)}{context.lastPack ? ` (${describePack(context.lastPack, last)})` : ""}</dd>
        </div>
      ) : null}
    </dl>
  );
}

/** Approve a request, whole or less: who asked, every item and its quantity show before the last tap. */
export function ApproveRequestSheet({
  request,
  lines,
  onClose,
  onApproved,
}: {
  request: RequestRow;
  lines: RequestLineRow[];
  onClose: () => void;
  onApproved: () => void;
}) {
  const t = useTranslations("Commerce.stock.purchasing.approve");
  const approve = useMutation(api.commerce.purchasing.approvePurchaseRequest);
  const [reviewedRevision, setReviewedRevision] = useState(request.revision);
  const [initialQtys] = useState<Record<string, PackText>>(() =>
    Object.fromEntries(lines.map((line): [string, PackText] => [line._id, packDraft(line.quantity, line)])),
  );
  const [qtys, setQtys] = useState<Record<string, PackText>>(initialQtys);
  // A line that appears while the sheet is open starts at its requested quantity.
  const savedQty = (line: RequestLineRow) => initialQtys[line._id] ?? packDraft(line.quantity, line);
  const qtyText = (line: RequestLineRow) => qtys[line._id] ?? savedQty(line);
  const [lineErrors, setLineErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [opKey, setOpKey] = useState(() => createOperationKey("pr-approve"));

  const isDirty = lines.some((line) => packTextChanged(qtyText(line), savedQty(line)));
  const { requestClose } = useStockDirtyGuard(isDirty, onClose, saving);
  const isStale = request.revision !== reviewedRevision;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    const nextErrors: Record<string, string> = {};
    let firstInvalidId: string | undefined;
    const lineInputs: { lineId: Id<"purchaseRequestLines">; approvedQuantity: number }[] = [];
    for (const line of lines) {
      const parsed = parsePackQuantity(qtyText(line), line, { allowZero: true, max: line.quantity, label: "Approved quantity" });
      if (!parsed.ok || parsed.value === undefined) {
        nextErrors[line._id] = parsed.ok ? "Enter approved quantity." : parsed.error;
        firstInvalidId ??= `appr-qty-${line._id}`;
      } else {
        lineInputs.push({ lineId: line._id, approvedQuantity: parsed.value });
      }
    }
    setLineErrors(nextErrors);
    if (firstInvalidId) {
      document.getElementById(firstInvalidId)?.focus();
      return;
    }
    if (!lineInputs.some((line) => line.approvedQuantity > 0)) {
      setError("Approve at least one unit, or send back or decline this request.");
      return;
    }
    if (isStale) {
      setError("This request changed while open. Review the updated revision above before approving.");
      return;
    }
    setSaving(true);
    try {
      await approve({
        requestId: request._id,
        expectedRevision: reviewedRevision,
        lines: lineInputs,
        operationKey: opKey,
      });
      onApproved();
    } catch (cause) {
      setError(parseStockError(cause, "Could not approve request.").message);
      setSaving(false);
    }
  }

  return (
    <EditorSheet
      open
      wide
      onClose={requestClose}
      header={
        <>
          <SheetTitle>Approve {request.reference}</SheetTitle>
          <SheetDescription>
            {t(request.needBy ? "askedByFor" : "askedBy", { name: request.requesterLabel, date: request.needBy ?? "" })}
          </SheetDescription>
        </>
      }
    >
      <PurchasingForm
        filledIn
        onSubmit={handleSubmit}
        onCancel={requestClose}
        saving={saving}
        error={error}
        submitLabel="Approve request"
      >
        <SheetScanCheck branchId={request.branchId} />
        {isStale ? (
          <StockStaleBanner
            title="Request changed while reviewing"
            description={`This request moved from revision ${reviewedRevision} to ${request.revision}. Your entered quantities are preserved — review the latest request before approving.`}
            actionLabel="Review updated request"
            onReview={() => {
              // Keep what the approver changed; untouched lines follow the updated request.
              setQtys((current) => Object.fromEntries(lines.map((line): [string, PackText] => {
                const typed = current[line._id];
                return [line._id, typed && packTextChanged(typed, savedQty(line)) ? typed : packDraft(line.quantity, line)];
              })));
              setReviewedRevision(request.revision);
              setError("");
              setOpKey(createOperationKey("pr-approve"));
            }}
          />
        ) : null}
        {request.note ? (
          <div className="grid gap-1 rounded-lg bg-muted p-3 text-sm">
            <strong>Requester note</strong>
            <p className="whitespace-pre-wrap break-words">{request.note}</p>
          </div>
        ) : null}
        <ul className="grid gap-2">
          {lines.map((line) => {
            const err = lineErrors[line._id];
            const inputId = `appr-qty-${line._id}`;
            return (
              <li key={line._id} className={cn("grid gap-2 rounded-lg border border-border p-3.5", err && "border-destructive/60")}>
                <div className="flex justify-between gap-2 text-sm">
                  <span className="font-medium text-foreground">
                    {line.item.productName} · {line.item.variantLabel}
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">Requested: {formatPackQuantity(line.quantity, line)}</span>
                </div>
                <RequestStockContext line={line} />
                <PackQuantityField
                  id={inputId}
                  className="sm:max-w-xs"
                  label={`Approved quantity (0–${formatUnits(line.quantity, line)})`}
                  line={line}
                  value={qtyText(line)}
                  max={line.quantity}
                  error={err}
                  onChange={(patch) => {
                    setQtys((curr) => ({ ...curr, [line._id]: { ...(curr[line._id] ?? savedQty(line)), ...patch } }));
                    setLineErrors((curr) => {
                      if (!curr[line._id]) return curr;
                      const next = { ...curr };
                      delete next[line._id];
                      return next;
                    });
                    setOpKey(createOperationKey("pr-approve"));
                  }}
                />
              </li>
            );
          })}
        </ul>
      </PurchasingForm>
    </EditorSheet>
  );
}
