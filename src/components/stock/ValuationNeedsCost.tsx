import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { purchaseValue } from "convex/shared/commerce/stock";
import { MAX_MONEY } from "convex/shared/money";
import { useTranslations } from "use-intl";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { EditorSheet, NumberField, SheetForm } from "@/components/admin/marketing/MarketingBits";
import { tabPanelProps } from "@/components/ui/segmented-tabs";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { InfoTip } from "@/components/ui/info-tip";
import { Label } from "@/components/ui/label";
import { ReasonField } from "@/components/ui/reason-field";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatMoney } from "@/shared/format";
import { PHONE_LIST } from "./phone-list";
import { formatPackQuantity, formatStockCost, formatValuationUnitCost, packOf, stockUnitOf } from "./purchase-pack";
import { extendQueue, nextInQueue } from "./needs-cost-queue";
import { useStockDirtyGuard } from "./StockFormGuard";
import { movementReference, parseOptionalSatang, parseStockError, STOCK_PAGE_SIZE } from "./stock-format";
import { useRowDate, useStockWords } from "./stock-words";
import { useKeptPaginatedQuery } from "@/shared/convex/kept-queries";
import { cn } from "@/lib/utils";

type NeedsCostRow = FunctionReturnType<typeof api.commerce.stockValuation.listNeedsCost>["page"][number];
export type ValuationScope = { branchId: Id<"branches">; allBranches?: boolean };

const COST_REASONS = ["invoice", "price", "opening"] as const;
/** Rows left in the queue below which the sheet loads the next page, so Save and next knows what comes next. */
const LOAD_AHEAD = 3;
/** Pages in a row it loads that way with nothing to enter on them. */
const LOAD_AHEAD_PAGES = 5;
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
  const { results, status, loadMore } = useKeptPaginatedQuery(
    api.commerce.stockValuation.listNeedsCost, scope, { initialNumItems: STOCK_PAGE_SIZE },
  );
  const [active, setActive] = useState<NeedsCostRow | null>(null);
  const [queue, setQueue] = useState<readonly string[]>([]);
  const extended = extendQueue(queue, results);
  if (extended !== queue) setQueue(extended);
  const upNext = active ? nextInQueue(extended, results, active.layerId) : null;

  // The list moves on while a cost is being saved, so what comes next is read when the save ends.
  const latest = useRef({ queue: extended, results, status });
  useEffect(() => {
    latest.current = { queue: extended, results, status };
  }, [extended, results, status]);

  /** Rows with nothing left to enter that the sheet passed on its way to the one it shows. */
  const [passed, setPassed] = useState(0);
  /** The sheet's row needs nothing more, and what comes after it hasn't arrived. */
  const [held, setHeld] = useState<{ layerId: string; alreadyPassed: number } | null>(null);

  const ahead = active ? extended.length - extended.indexOf(active.layerId) - 1 : 0;
  // Nothing after this row has arrived, but the list hasn't ended: it isn't known to be the last.
  const waiting = Boolean(active) && !upNext?.next && status !== "Exhausted";
  const emptyPages = useRef({ rows: 0, pages: 0 });
  useEffect(() => {
    if (!active || status !== "CanLoadMore" || (!waiting && ahead >= LOAD_AHEAD)) return;
    if (emptyPages.current.rows !== extended.length) emptyPages.current = { rows: extended.length, pages: 0 };
    // Loading ahead gives up after some empty pages; finding out what comes next goes on to the end of the list.
    if (++emptyPages.current.pages <= LOAD_AHEAD_PAGES || waiting) loadMore(STOCK_PAGE_SIZE);
  }, [active, status, ahead, waiting, extended.length, loadMore]);

  if (held && held.layerId === active?.layerId && !waiting) {
    setHeld(null);
    if (upNext?.next) {
      setActive(upNext.next);
      setPassed(held.alreadyPassed + upNext.skipped);
    } else setActive(null);
  }

  function open(row: NeedsCostRow | null) {
    setActive(row);
    setPassed(0);
    setHeld(null);
  }

  /**
   * Moves the sheet to the next row that still needs a cost, saying how many it passed. `held` when the list hasn't
   * ended and that row is still to arrive: the sheet stays on this one until it does.
   */
  function advance(after: NeedsCostRow, alreadyPassed: number) {
    const { queue: ids, results: rows, status: listStatus } = latest.current;
    const { next, skipped } = nextInQueue(ids, rows, after.layerId);
    if (next) {
      setActive(next);
      setPassed(alreadyPassed + skipped);
      return { opened: true, held: false, skipped };
    }
    if (listStatus === "Exhausted") return { opened: false, held: false, skipped };
    setHeld({ layerId: after.layerId, alreadyPassed });
    return { opened: false, held: true, skipped };
  }

  function context(row: NeedsCostRow) {
    return [showBranch ? row.branchName : null, source(row), rowDate(row.createdAt)].filter(Boolean).join(" · ");
  }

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
      <p className="text-sm text-muted-foreground">{t("intro")} <InfoTip label={t("aboutIntro")}>{t("introInfo")}</InfoTip></p>
      <Card className={cn("overflow-hidden", PHONE_LIST)}>
        {status === "LoadingFirstPage" ? (
          <SkeletonRows label={t("loading")} rows={4} />
        ) : results.length === 0 ? (
          <EmptyState compact>{status === "CanLoadMore" ? t("moreOnPage") : t("allDone")}</EmptyState>
        ) : (
          <ul className="divide-y divide-border">
            {results.map((row) => (
              <li key={row.layerId} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 px-3 py-3">
                <div className="grid min-w-0 gap-0.5">
                  <span className="text-sm font-medium wrap-anywhere">{row.itemLabel}</span>
                  {row.sku ? <span className="font-mono text-xs text-muted-foreground wrap-anywhere">{row.sku}</span> : null}
                  <span className="text-xs text-muted-foreground wrap-anywhere">
                    {context(row)}
                  </span>
                  <span className="text-xs">{rowState(row)}</span>
                </div>
                <Button type="button" variant="ghost" size="sm" className="max-sm:h-11" aria-label={t("enterFor", { item: row.itemLabel })} onClick={() => open(row)}>{t("enter")}</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {status === "CanLoadMore" ? (
        <div className="flex justify-center">
          <Button type="button" variant="ghost" className="max-sm:h-11" onClick={() => loadMore(STOCK_PAGE_SIZE)}>{t("loadMore")}</Button>
        </div>
      ) : null}
      {active ? (
        <EnterCostSheet row={active} context={context(active)} hasNext={Boolean(upNext?.next) || waiting} waiting={waiting}
          held={held?.layerId === active.layerId} passed={passed} onAdvance={(alreadyPassed) => advance(active, alreadyPassed)}
          onClose={() => open(null)} onSaved={onSaved} />
      ) : null}
    </div>
  );
}

/**
 * One row's cost. A cost can't be entered twice or taken back, so the button names it. With another row after this one
 * it saves and opens that one, keeping the reason but never the price.
 */
function EnterCostSheet({ row, context, hasNext, waiting, held, passed, onAdvance, onClose, onSaved }: {
  row: NeedsCostRow; context: string; hasNext: boolean;
  /** What comes next is still loading, so the save waits for it. */
  waiting: boolean;
  /** This row is done with and the sheet only waits for the next one. */
  held: boolean; passed: number;
  onAdvance: (alreadyPassed: number) => { opened: boolean; held: boolean; skipped: number };
  onClose: () => void; onSaved: (message: string) => void;
}) {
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
  const [keptReason, setKeptReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // The next row can open long after the save that asked for it, so it takes its own unit and price field here.
  const [shownRow, setShownRow] = useState(row.layerId);
  if (shownRow !== row.layerId) {
    setShownRow(row.layerId);
    setPer(pack ? "pack" : "unit");
    setPrice("");
    setError("");
  }
  const focusedRow = useRef(row.layerId);
  useEffect(() => {
    if (focusedRow.current === row.layerId) return;
    focusedRow.current = row.layerId;
    requestAnimationFrame(() => document.getElementById("enter-cost-price")?.focus());
  }, [row.layerId]);
  const parsed = parseOptionalSatang(price);
  const { requestClose } = useStockDirtyGuard(price.trim() !== "" || reason.trim() !== keptReason, onClose, saving);
  const cost = parsed.ok && parsed.value !== undefined ? formatMoney(parsed.value) : null;
  const submitLabel = hasNext ? (cost ? t("submitNext", { cost }) : t("submitNextEmpty")) : cost ? t("submitCost", { cost }) : t("submit");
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
    if (waiting) return;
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
    } catch (cause) {
      const { message, payload } = parseStockError(cause, t("failed"));
      const entered = payload?.code === "STOCK_COST_NOT_NEEDED";
      // This row got a cost meanwhile: it is skipped like any other, and the price typed for it goes with it.
      if (!entered || !hasNext || !moveOn(1).stays) setError(entered ? t("alreadyEntered") : message);
      setSaving(false);
      return;
    }
    const moved = hasNext ? moveOn(0) : { stays: false, opened: false, skipped: 0 };
    const saved = t("saved", { quantity: quantity(row.unitCost.quantity), item: row.itemLabel });
    onSaved(moved.opened || !moved.skipped ? saved : `${saved} ${t("skipped", { count: moved.skipped })}`);
    if (moved.stays) setSaving(false);
    else onClose();
  }

  /** `stays` when the sheet goes on, to the next row or to wait for it; not when no row after this one needs a cost. */
  function moveOn(alreadyPassed: number) {
    const moved = onAdvance(alreadyPassed);
    const stays = moved.opened || moved.held;
    if (stays) {
      setPrice("");
      setKeptReason(reason.trim());
    }
    return { ...moved, stays };
  }

  return (
    <EditorSheet
      open
      onClose={requestClose}
      closeLabel={t("close")}
      header={
        <>
          <SheetTitle>{t("title")}</SheetTitle>
          <SheetDescription>{described}</SheetDescription>
        </>
      }
    >
      <SheetForm onSubmit={submit} onCancel={requestClose} saving={saving} error={error} submitLabel={submitLabel} cancelLabel={t("cancel")} savingLabel={t("saving")}
        submitDisabled={waiting} footerSummary={waiting ? <span role="status">{t("loadingNext")}</span>
          : preview !== null ? <span className="text-sm">{t("newValue", { value: formatStockCost(preview) })}</span> : undefined}>
        {passed > 0 ? <p role="status" className="text-sm">{t("skipped", { count: passed })}</p> : null}
        <div className="grid gap-1 text-sm">
          <p className="text-muted-foreground wrap-anywhere">{context}</p>
          <p>{inUse}</p>
        </div>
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
          <NumberField id="enter-cost-price" prefix="฿" inputMode="decimal" value={price} disabled={held} onChange={(event) => setPrice(event.target.value)} />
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
