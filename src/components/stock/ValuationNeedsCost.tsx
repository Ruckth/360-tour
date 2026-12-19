import { useMutation, usePaginatedQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { purchaseValue } from "convex/shared/commerce/stock";
import { MAX_MONEY } from "convex/shared/money";
import { useTranslations } from "use-intl";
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
import { formatMoney } from "@/shared/format";
import { formatPackQuantity, formatStockCost, formatValuationUnitCost, packOf, stockUnitOf } from "./purchase-pack";
import { movementReference, parseOptionalSatang, parseStockError, STOCK_PAGE_SIZE } from "./stock-format";
import { useRowDate, useStockWords } from "./stock-words";

type NeedsCostRow = FunctionReturnType<typeof api.commerce.stockValuation.listNeedsCost>["page"][number];
export type ValuationScope = { branchId: Id<"branches">; allBranches?: boolean };

const COST_REASONS = ["invoice", "price", "opening"] as const;
/** The movement kinds Losses already words; the rest are worded here. */
const LOSS_KINDS: ReadonlySet<string> = new Set(["write_off", "adjust", "count", "lot_adjustment", "transfer_short", "correction"]);

/** Where a row's units came from: its movement's document, else its kind, or the balance it restates. */
function useCostRowSource() {
  const t = useTranslations("Commerce.stock.valuation.needsCost");
  const losses = useTranslations("Commerce.stock.losses.kinds");
  return (row: Pick<NeedsCostRow, "balance" | "kind" | "sourceId" | "sourceRef">) => {
    if (row.balance === "seed") return t("seed");
    if (row.balance === "merge") return t("merge");
    // A document reference (a receipt or order number) wins over the kind, as everywhere in Stock.
    return movementReference(row) ?? (LOSS_KINDS.has(row.kind) ? losses(row.kind) : t(`sources.${row.kind}`));
  };
}

export function ValuationNeedsCost({ scope, showBranch, onSaved }: { scope: ValuationScope; showBranch: boolean; onSaved: (message: string) => void }) {
  const t = useTranslations("Commerce.stock.valuation.needsCost");
  const flags = useTranslations("Commerce.stock.costQuality");
  const words = useStockWords();
  const source = useCostRowSource();
  const rowDate = useRowDate();
  const { results, status, loadMore } = usePaginatedQuery(
    api.commerce.stockValuation.listNeedsCost, scope, { initialNumItems: STOCK_PAGE_SIZE },
  );
  const [active, setActive] = useState<NeedsCostRow | null>(null);

  /** What a row's units came to be and what they cost: the line under its source and date. */
  function rowState(row: NeedsCostRow) {
    if (row.usedUp) {
      const quantity = formatPackQuantity(row.unitCost.quantity, row, false, words);
      const key = `${row.returned ? "returned" : "usedUp"}${row.cost === "missing" ? "Missing" : "Estimated"}` as const;
      return t(key, { quantity, cost: formatStockCost(row.unitCost.value) });
    }
    return [
      formatPackQuantity(row.remainingQty, row, false, words),
      row.cost === "missing" ? flags("missing") : `${flags("estimated")} ${formatStockCost(row.remainingValue)}`,
      ...(row.returned ? [t("someReturned")] : []),
    ].join(" · ");
  }

  return (
    <div {...tabPanelProps("valuation-view", "needsCost")} className="grid gap-3">
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <Card className="overflow-hidden">
        {status === "LoadingFirstPage" ? (
          <SkeletonRows label={t("loading")} rows={4} />
        ) : results.length === 0 ? (
          <EmptyState compact>{status === "CanLoadMore" ? t("moreOnPage") : t("allDone")}</EmptyState>
        ) : (
          <ul className="divide-y">
            {results.map((row) => (
              <li key={row.layerId} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 px-3 py-3">
                <div className="grid min-w-0 gap-0.5">
                  <span className="text-sm font-medium wrap-anywhere">{row.itemLabel}</span>
                  {row.sku ? <span className="font-mono text-xs text-muted-foreground wrap-anywhere">{row.sku}</span> : null}
                  <span className="text-xs text-muted-foreground wrap-anywhere">
                    {[showBranch ? row.branchName : null, source(row), rowDate(row.createdAt)].filter(Boolean).join(" · ")}
                  </span>
                  <span className="text-xs">{rowState(row)}</span>
                </div>
                <Button type="button" variant="outline" size="sm" className="max-sm:h-11" onClick={() => setActive(row)}>{t("enter")}</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {status === "CanLoadMore" ? (
        <div className="flex justify-center">
          <Button type="button" variant="outline" className="max-sm:h-11" onClick={() => loadMore(STOCK_PAGE_SIZE)}>{t("loadMore")}</Button>
        </div>
      ) : null}
      {active ? <EnterCostSheet row={active} onClose={() => setActive(null)} onSaved={onSaved} /> : null}
    </div>
  );
}

function EnterCostSheet({ row, onClose, onSaved }: { row: NeedsCostRow; onClose: () => void; onSaved: (message: string) => void }) {
  const t = useTranslations("Commerce.stock.valuation.sheet");
  const start = useTranslations("Commerce.stock.valuation.start");
  const flags = useTranslations("Commerce.stock.costQuality");
  const words = useStockWords();
  const enterCost = useMutation(api.commerce.stockValuation.enterCost);
  const pack = packOf(row);
  const unit = stockUnitOf(row);
  const [per, setPer] = useState<"unit" | "pack">(pack ? "pack" : "unit");
  const [price, setPrice] = useState("");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const parsed = parseOptionalSatang(price);
  const perLabel = per === "pack" && pack ? pack.label : unit ?? words.unit(1);
  // The value the server will give these units: per unit, or per pack rounded half up as purchasing does. Under moving
  // average a cost moves the stock's value by the row's share of the average instead (the other way after a return),
  // so there is no preview of what its units would be worth.
  const preview = !row.averaged && !row.usedUp && !row.returned && parsed.ok && parsed.value !== undefined
    ? purchaseValue(row.remainingQty, { unitCost: parsed.value, pack: per === "pack" ? pack : undefined }).value
    : null;
  const inUse = row.cost === "missing"
    ? t("inUseMissing")
    : t("inUseEstimated", { cost: formatValuationUnitCost(row.unitCost.value, row.unitCost.quantity, row, words) });
  const quantity = (units: number) => formatPackQuantity(units, row, false, words);
  const described = row.usedUp
    ? t(row.returned ? "describeReturned" : "describeUsedUp", { item: row.itemLabel, quantity: quantity(row.unitCost.quantity) })
    : t(row.returned ? "describeInStockReturned" : "describeInStock", { item: row.itemLabel, quantity: quantity(row.remainingQty) });
  const note = row.returned ? "noteReturned" : row.usedUp ? "noteUsedUp" : row.averaged ? "noteAveraged" : "noteInStock";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!parsed.ok || parsed.value === undefined) {
      setError(!parsed.ok ? (parsed.code === "max" ? t("priceMax", { max: formatMoney(MAX_MONEY) }) : t("priceFormat")) : t("priceRequired"));
      return;
    }
    if (!reason.trim()) {
      setError(t("reasonRequired"));
      return;
    }
    setSaving(true);
    setError("");
    try {
      await enterCost({ branchId: row.branchId, layerId: row.layerId, unitCost: parsed.value, per, reason: reason.trim() });
      onSaved(t("saved", { quantity: quantity(row.unitCost.quantity), item: row.itemLabel }));
      onClose();
    } catch (cause) {
      const { message, payload } = parseStockError(cause, t("failed"));
      setError(payload?.code === "STOCK_COST_NOT_NEEDED" ? t("alreadyEntered") : message);
      setSaving(false);
    }
  }

  return (
    <EditorSheet
      open
      onClose={onClose}
      closeLabel={t("close")}
      header={
        <>
          <SheetTitle>{t("title")}</SheetTitle>
          <SheetDescription>{described}</SheetDescription>
        </>
      }
    >
      <SheetForm onSubmit={submit} onCancel={onClose} saving={saving} error={error} submitLabel={t("submit")} cancelLabel={t("cancel")} savingLabel={t("saving")}
        footerSummary={preview !== null ? <span className="text-sm">{t("newValue", { value: formatStockCost(preview) })}</span> : undefined}>
        <p className="text-sm">{inUse}</p>
        {pack ? (
          <div className="grid gap-2">
            <span id="enter-cost-per-label" className="text-sm font-medium">{t("per")}</span>
            <ToggleGroup<"unit" | "pack"> aria-labelledby="enter-cost-per-label" value={per} onValueChange={setPer} sizing="fit">
              <ToggleGroupItem value="pack" className="min-h-11 text-sm">{pack.label}</ToggleGroupItem>
              <ToggleGroupItem value="unit" className="min-h-11 text-sm">{unit ?? t("unitOption")}</ToggleGroupItem>
            </ToggleGroup>
          </div>
        ) : null}
        <div className="grid gap-1">
          <Label htmlFor="enter-cost-price">{t("priceLabel", { per: perLabel })}</Label>
          <NumberField id="enter-cost-price" prefix="฿" inputMode="decimal" value={price} onChange={(event) => setPrice(event.target.value)} />
        </div>
        <p className="text-sm text-muted-foreground">
          {t(note)}{" "}
          {t("noteLeft", { mark: row.cost === "missing" ? flags("missing") : flags("estimated") })}
        </p>
        <ReasonField
          id="enter-cost-reason" value={reason} onChange={setReason} maxLength={500}
          label={start("reasonLabel")} placeholder={start("reasonPlaceholder")} chipsLabel={t("reasonChips")}
          chips={COST_REASONS.map((key) => t(`reasons.${key}`))}
        />
      </SheetForm>
    </EditorSheet>
  );
}
