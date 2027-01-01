import { purchaseValue } from "convex/shared/commerce/stock";
import { Plus, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { FieldError, NumberField } from "@/components/admin/marketing/MarketingBits";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import { PackQuantityField } from "./PackQuantityField";
import { formatPackQuantity, formatTotalUnits, formatUnits, packOf, parsePackQuantity, unitCostLabel as priceLabel } from "./purchase-pack";
import { ShelfBar } from "./ShelfBar";
import { parseOptionalSatang, STOCK_MAX_LINES } from "./stock-format";
import type { StockLineDraft } from "./stock-types";

export type StockLineFieldErrors = Record<
  string,
  { quantity?: string; unitCost?: string; lotCode?: string; lotExpiry?: string; general?: string }
>;

/**
 * Shared multi-line item + quantity (+ optional unit cost) table/card editor
 * reused across Purchase Requests, Purchase Orders, and Direct Receiving.
 * Preserves typed values on errors and enforces the document line limit.
 */
export function StockLineEditor({
  lines,
  maxLines = STOCK_MAX_LINES,
  onChange,
  showUnitCost = false,
  quantityLabel = "Quantity",
  unitCostLabel = "Unit cost (THB)",
  lineErrors = {},
  disabled = false,
  onAddClick,
  addLabel = "Add item",
  headerSlot,
  allowRemove = true,
  idPrefix = "stock-line",
  renderLineBadge,
  renderLineExtra,
  nameBoxes = false,
  shelf = false,
}: {
  lines: readonly StockLineDraft[];
  maxLines?: number;
  onChange: (next: StockLineDraft[]) => void;
  showUnitCost?: boolean;
  quantityLabel?: string;
  unitCostLabel?: string;
  lineErrors?: StockLineFieldErrors;
  disabled?: boolean;
  onAddClick?: () => void;
  addLabel?: string;
  headerSlot?: ReactNode;
  allowRemove?: boolean;
  idPrefix?: string;
  renderLineBadge?: (line: StockLineDraft, index: number) => ReactNode;
  renderLineExtra?: (line: StockLineDraft, index: number) => ReactNode;
  /** Each quantity box's accessible name says its item, for a sheet where a scan moves to a box. */
  nameBoxes?: boolean;
  /** Lines that order more: draw what the shelf has, what is coming and what this line adds, against the reorder point. */
  shelf?: boolean;
}) {
  const atCap = lines.length >= maxLines;

  function updateLine(index: number, patch: Partial<StockLineDraft>) {
    onChange(lines.map((line, i) => (i === index ? { ...line, ...patch } : line)));
  }

  function removeLine(index: number) {
    onChange(lines.filter((_, i) => i !== index));
  }

  return (
    <section aria-label="Line items" className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-foreground">
          Items ({lines.length}/{maxLines})
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          {headerSlot}
          {onAddClick ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="max-sm:min-h-11 pointer-coarse:min-h-11"
              disabled={disabled || atCap}
              onClick={onAddClick}
            >
              <Plus aria-hidden className="size-4" />
              {addLabel}
            </Button>
          ) : null}
        </div>
      </div>

      {lines.length === 0 ? (
        <p className="border-y border-border py-6 text-center text-sm text-muted-foreground">No items yet.</p>
      ) : (
        <ul className="grid divide-y divide-border border-y border-border">
          {lines.map((line, index) => {
            const err = lineErrors[line.variantId];
            const qtyId = `${idPrefix}-qty-${line.variantId}`;
            const costId = `${idPrefix}-cost-${line.variantId}`;
            const costErrorId = `${costId}-err`;
            const typed = shelf ? parsePackQuantity(line, line, { max: line.maxQuantity }) : null;
            const drawn = typed !== null && line.onHand !== undefined;
            return (
              <li key={line.variantId} className="grid gap-3 py-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="min-w-0 wrap-anywhere text-sm font-medium text-foreground">
                        {line.productName}
                      </p>
                      {renderLineBadge?.(line, index)}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {line.variantLabel}
                      {line.sku ? ` · SKU ${line.sku}` : ""}
                      {line.onHand !== undefined && !drawn ? ` · On hand ${formatUnits(line.onHand, line)}` : ""}
                      {line.onOrder !== undefined && line.onOrder > 0 && !drawn ? ` · On order ${formatUnits(line.onOrder, line)}` : ""}
                    </p>
                    {line.availableQuantity !== undefined ? (
                      <p className="mt-0.5 text-xs font-medium text-amber-700 dark:text-amber-300">
                        Available to allocate: {formatPackQuantity(line.availableQuantity, line)}
                      </p>
                    ) : null}
                  </div>
                  {allowRemove ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      disabled={disabled}
                      aria-label={`Remove ${line.productName} ${line.variantLabel}`}
                      onClick={() => removeLine(index)}
                      className="size-9 shrink-0 text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 aria-hidden className="size-4" />
                    </Button>
                  ) : null}
                </div>

                <div className={cn("grid gap-3", showUnitCost ? "sm:grid-cols-2" : "sm:max-w-xs")}>
                  <PackQuantityField
                    id={qtyId}
                    name={`${line.productName} · ${line.variantLabel}`}
                    sayName={nameBoxes}
                    label={quantityLabel + (line.maxQuantity !== undefined ? ` (max ${formatUnits(line.maxQuantity, line)})`
                      : !packOf(line) && line.stockUnit ? ` (${line.stockUnit})` : "")}
                    line={line}
                    value={line}
                    max={line.maxQuantity}
                    disabled={disabled}
                    error={err?.quantity}
                    hint={line.quantityHint}
                    onChange={(patch) => updateLine(index, patch)}
                  />

                  {showUnitCost ? (
                    <div className="grid gap-1.5">
                      <Label htmlFor={costId}>{priceLabel(line, unitCostLabel)}</Label>
                      <NumberField
                        id={costId}
                        prefix="฿"
                        inputMode="decimal"
                        value={line.unitCostText ?? ""}
                        disabled={disabled}
                        placeholder="Optional"
                        aria-invalid={err?.unitCost ? true : undefined}
                        aria-describedby={err?.unitCost ? costErrorId : undefined}
                        onChange={(event) => updateLine(index, { unitCostText: event.target.value })}
                      />
                      <FieldError id={costErrorId}>{err?.unitCost}</FieldError>
                    </div>
                  ) : null}
                </div>

                {drawn && line.onHand !== undefined ? (
                  <ShelfBar onHand={line.onHand} onOrder={line.onOrder} thisOrder={typed.ok ? typed.value : undefined} reorderPoint={line.reorderPoint} line={line} words />
                ) : null}

                {renderLineExtra?.(line, index)}

                {err?.general ? (
                  <p role="alert" className="text-xs font-medium text-destructive">
                    {err.general}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {showUnitCost && lines.length > 0 ? (
        <LineCostSummary lines={lines} />
      ) : null}
    </section>
  );
}

function LineCostSummary({ lines }: { lines: readonly StockLineDraft[] }) {
  let totalSatang = 0;
  let hasAnyCost = false;
  const quantities: [number, StockLineDraft][] = [];
  for (const line of lines) {
    const qty = parsePackQuantity(line, line, { max: line.maxQuantity });
    if (!qty.ok || !qty.value) continue;
    quantities.push([qty.value, line]);
    const price = parseOptionalSatang(line.unitCostText ?? "");
    if (price.ok && price.value !== undefined) {
      hasAnyCost = true;
      totalSatang += purchaseValue(qty.value, { pack: line.pack, unitCost: price.value }).value;
    }
  }
  // Items counted in different units (ml and pieces) have no meaningful sum.
  const totalUnits = quantities.length ? formatTotalUnits(quantities) : "0";
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      {totalUnits ? (
        <span className="text-muted-foreground">
          Total quantity: <strong className="tabular-nums text-foreground">{totalUnits}</strong>
        </span>
      ) : null}
      <span className="text-muted-foreground">
        Estimated total:{" "}
        <strong className="tabular-nums text-foreground">
          {hasAnyCost ? formatMoney(totalSatang) : "—"}
        </strong>
      </span>
    </div>
  );
}
