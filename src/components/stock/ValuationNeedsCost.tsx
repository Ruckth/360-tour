import { useMutation, usePaginatedQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { purchaseValue } from "convex/shared/commerce/stock";
import { useState, type FormEvent } from "react";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { EditorSheet, NumberField, SheetForm } from "@/components/admin/marketing/MarketingBits";
import { tabPanelProps } from "@/components/ui/segmented-tabs";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { ReasonField } from "@/components/ui/reason-field";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { staffDate } from "@/shared/format/dates";
import { formatPackQuantity, formatStockCost, formatValuationUnitCost, packOf, stockUnitOf } from "./purchase-pack";
import { operationLabel, parseOptionalSatang, parseStockError, STOCK_PAGE_SIZE } from "./stock-format";

type NeedsCostRow = FunctionReturnType<typeof api.commerce.stockValuation.listNeedsCost>["page"][number];
export type ValuationScope = { branchId: Id<"branches">; allBranches?: boolean };

const COST_REASONS = ["Supplier invoice arrived", "Price confirmed by supplier", "Opening stock cost found"] as const;

/** Where a row's units came from: its movement's document or kind, or the balance it restates. */
function costRowSource(row: Pick<NeedsCostRow, "balance" | "kind" | "sourceId" | "sourceRef">) {
  if (row.balance === "seed") return "Stock from before valuation";
  if (row.balance === "merge") return "Merged at a method change";
  return operationLabel(row);
}

export function ValuationNeedsCost({ scope, showBranch, onSaved }: { scope: ValuationScope; showBranch: boolean; onSaved: (message: string) => void }) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.commerce.stockValuation.listNeedsCost, scope, { initialNumItems: STOCK_PAGE_SIZE },
  );
  const [active, setActive] = useState<NeedsCostRow | null>(null);

  return (
    <div {...tabPanelProps("valuation-view", "needsCost")} className="grid gap-3">
      <p className="text-sm text-muted-foreground">
        Units with an estimated or missing cost, and under moving average estimates already used up or returned that still
        count in the average. Enter what they cost; units already sold keep the cost they left at.
      </p>
      <Card className="overflow-hidden">
        {status === "LoadingFirstPage" ? (
          <SkeletonRows label="Loading costs to enter" rows={4} />
        ) : results.length === 0 ? (
          <EmptyState compact>
            {status === "CanLoadMore" ? "Nothing to enter on this page. Load more to keep looking." : "Every unit in stock has a cost."}
          </EmptyState>
        ) : (
          <ul className="divide-y">
            {results.map((row) => (
              <li key={row.layerId} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 px-3 py-3">
                <div className="grid min-w-0 gap-0.5">
                  <span className="text-sm font-medium wrap-anywhere">{row.itemLabel}</span>
                  {row.sku ? <span className="font-mono text-xs text-muted-foreground wrap-anywhere">{row.sku}</span> : null}
                  <span className="text-xs text-muted-foreground wrap-anywhere">
                    {[showBranch ? row.branchName : null, costRowSource(row), staffDate(row.createdAt)].filter(Boolean).join(" · ")}
                  </span>
                  <span className="text-xs">
                    {row.usedUp
                      ? `${row.returned ? "Returned to supplier, still affects the average" : "Used up, still in the average"} · ${formatPackQuantity(row.unitCost.quantity, row)} came in ${row.cost === "missing" ? "with no cost" : `estimated at ${formatStockCost(row.unitCost.value)}`}`
                      : `${formatPackQuantity(row.remainingQty, row)} · ${row.cost === "missing" ? "No cost" : `Estimated ${formatStockCost(row.remainingValue)}`}${row.returned ? " · Some returned to supplier, still affects the average" : ""}`}
                  </span>
                </div>
                <Button type="button" variant="outline" size="sm" className="max-sm:h-11" onClick={() => setActive(row)}>Enter cost</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {status === "CanLoadMore" ? (
        <div className="flex justify-center">
          <Button type="button" variant="outline" className="max-sm:h-11" onClick={() => loadMore(STOCK_PAGE_SIZE)}>Load more costs</Button>
        </div>
      ) : null}
      {active ? <EnterCostSheet row={active} onClose={() => setActive(null)} onSaved={onSaved} /> : null}
    </div>
  );
}

function EnterCostSheet({ row, onClose, onSaved }: { row: NeedsCostRow; onClose: () => void; onSaved: (message: string) => void }) {
  const enterCost = useMutation(api.commerce.stockValuation.enterCost);
  const pack = packOf(row);
  const unit = stockUnitOf(row);
  const [per, setPer] = useState<"unit" | "pack">(pack ? "pack" : "unit");
  const [price, setPrice] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const parsed = parseOptionalSatang(price);
  const perLabel = per === "pack" && pack ? pack.label : unit ?? "unit";
  // The value the server will give these units: per unit, or per pack rounded half up as purchasing does. Under moving
  // average a cost moves the stock's value by the row's share of the average instead (the other way after a return),
  // so there is no preview of what its units would be worth.
  const preview = !row.averaged && !row.usedUp && !row.returned && parsed.ok && parsed.value !== undefined
    ? purchaseValue(row.remainingQty, { unitCost: parsed.value, pack: per === "pack" ? pack : undefined }).value
    : null;
  const inUse = row.cost === "missing"
    ? "No cost yet"
    : `Cost in use: ${formatValuationUnitCost(row.unitCost.value, row.unitCost.quantity, row)} (estimated)`;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!parsed.ok || parsed.value === undefined) {
      setError(parsed.ok ? "Enter the price." : parsed.error);
      return;
    }
    if (!reason.trim()) {
      setError("Enter where the cost comes from.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await enterCost({ branchId: row.branchId, layerId: row.layerId, unitCost: parsed.value, per, reason: reason.trim() });
      onSaved(`Cost entered for ${formatPackQuantity(row.unitCost.quantity, row)} of ${row.itemLabel}.`);
      onClose();
    } catch (cause) {
      const { message, payload } = parseStockError(cause, "Could not save the cost. Try again.");
      setError(payload?.code === "STOCK_COST_NOT_NEEDED" ? "This cost was already entered. The list has updated." : message);
      setSaving(false);
    }
  }

  return (
    <EditorSheet
      open
      onClose={onClose}
      header={
        <>
          <SheetTitle>Enter cost</SheetTitle>
          <SheetDescription>
            {row.itemLabel} · {row.usedUp
              ? `${formatPackQuantity(row.unitCost.quantity, row)}, ${row.returned ? "returned to supplier" : "used up"}`
              : `${formatPackQuantity(row.remainingQty, row)} in stock${row.returned ? ", some returned to supplier" : ""}`}
          </SheetDescription>
        </>
      }
    >
      <SheetForm onSubmit={submit} onCancel={onClose} saving={saving} error={error} submitLabel="Save cost"
        footerSummary={preview !== null ? <span className="text-sm">New value {formatStockCost(preview)}</span> : undefined}>
        <p className="text-sm">{inUse}</p>
        {pack ? (
          <div className="grid gap-2">
            <span id="enter-cost-per-label" className="text-sm font-medium">Price per</span>
            <ToggleGroup<"unit" | "pack"> aria-labelledby="enter-cost-per-label" value={per} onValueChange={setPer} sizing="fit">
              <ToggleGroupItem value="pack" className="min-h-11 text-sm">{pack.label}</ToggleGroupItem>
              <ToggleGroupItem value="unit" className="min-h-11 text-sm">{unit ?? "Unit"}</ToggleGroupItem>
            </ToggleGroup>
          </div>
        ) : null}
        <div className="grid gap-1">
          <Label htmlFor="enter-cost-price">Price per {perLabel} (THB)</Label>
          <NumberField id="enter-cost-price" prefix="฿" inputMode="decimal" value={price} onChange={(event) => setPrice(event.target.value)} />
        </div>
        <p className="text-sm text-muted-foreground">
          {row.returned
            ? "Units of this receipt went back to the supplier at its estimate, more than it still had in the average, so entering its cost moves the stock's value the other way."
            : row.usedUp
              ? "These units are used up but their estimate is still part of the average, so the stock's value moves by their share."
              : row.averaged
                ? "The stock's value moves by these units' share of the average, not to what its units in stock would be worth."
                : "Only units still in stock change value."}{" "}
          Units that already left keep the cost they left at, marked {row.cost === "missing" ? "No cost" : "Estimated"}.
        </p>
        <ReasonField id="enter-cost-reason" value={reason} onChange={setReason} chips={COST_REASONS} maxLength={500} />
      </SheetForm>
    </EditorSheet>
  );
}
