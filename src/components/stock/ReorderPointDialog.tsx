import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { COVER_DAYS, suggestReorderPoint } from "convex/shared/commerce/reorderUse";
import { useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { FieldError, NumberField } from "@/components/admin/marketing/MarketingBits";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { formatNumber } from "@/shared/format";
import type { BalanceRow } from "./StockBalanceRow";
import { ShelfBar } from "./ShelfBar";
import { StockStaleBanner, useStockDirtyGuard } from "./StockFormGuard";
import { parseStockError, parseWholeQuantity } from "./stock-format";
import { SheetScanCheck } from "./scan/SheetScanCheck";

export type ReorderPointSaved = {
  before: number | undefined;
  after: number | undefined;
  /** Puts the old point back. Absent when this save changed nothing. */
  restore?: () => Promise<unknown>;
};

/** Sets the branch's reorder point for one item. Posts no stock. */
export function ReorderPointDialog({ branchId, item, liveItem, onClose, onSaved }: {
  branchId: Id<"branches">;
  item: BalanceRow;
  liveItem?: BalanceRow;
  onClose: () => void;
  onSaved: (saved: ReorderPointSaved) => void;
}) {
  const t = useTranslations("Commerce.stock.balances.reorder");
  const save = useMutation(api.commerce.stock.setReorderPoint);
  const [reviewed, setReviewed] = useState({ point: item.reorderPoint, revision: item.reorderPointRevision ?? 0 });
  const [text, setText] = useState(item.reorderPoint?.toString() ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const parsed = parseWholeQuantity(text, { allowBlank: true, allowZero: true, label: t("title") });
  const next = parsed.ok ? parsed.value : undefined;
  const unchanged = parsed.ok && next === reviewed.point;
  const live = liveItem ?? item;
  const stale = (live.reorderPointRevision ?? 0) !== reviewed.revision && !saving;
  const use = useQuery(api.commerce.stock.itemUse, { branchId, variantId: item.variantId });
  const suggested = use ? suggestReorderPoint(use) : null;
  const { requestClose } = useStockDirtyGuard(text.trim() !== (reviewed.point?.toString() ?? ""), onClose, saving);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || stale || unchanged) return;
    if (!parsed.ok) {
      setError(parsed.error);
      document.getElementById("reorder-point")?.focus();
      return;
    }
    void write(next);
  }

  async function write(next: number | undefined) {
    setSaving(true);
    setError("");
    const scope = { branchId, variantId: item.variantId };
    try {
      // Nothing comes back when the point already was this (someone else saved it first): there is nothing to undo.
      const written = await save({ ...scope, quantity: next ?? null, expectedRevision: reviewed.revision });
      onSaved({
        before: reviewed.point, after: next,
        restore: typeof written === "number"
          ? () => save({ ...scope, quantity: reviewed.point ?? null, expectedRevision: written })
          : undefined,
      });
    } catch (cause) {
      setError(parseStockError(cause, t("failed")).message);
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && requestClose()}>
      <DialogContent className="sm:max-w-md" onOpenAutoFocus={(event) => {
        event.preventDefault();
        document.querySelector<HTMLInputElement>("#reorder-point")?.select();
      }}>
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{item.productName} · {item.label}</DialogDescription>
        </DialogHeader>
        {/* No stock is posted here, so a typed Enter saves; a scanner's still doesn't. */}
        <form noValidate onSubmit={submit} className="grid gap-4" data-enter-submits>
          <SheetScanCheck branchId={branchId} />
          {stale ? (
            <StockStaleBanner title={t("stale")} description={live.reorderPoint === undefined ? t("staleNone") : t("staleNow", { quantity: formatNumber(live.reorderPoint) })}
              actionLabel={t("review")} onReview={() => {
                setReviewed({ point: live.reorderPoint, revision: live.reorderPointRevision ?? 0 });
                setError("");
              }} />
          ) : null}
          <div className="grid gap-1.5">
            <Label htmlFor="reorder-point">{t("label")}</Label>
            <NumberField id="reorder-point" value={text} className="min-h-11" aria-invalid={error || !parsed.ok ? true : undefined}
              aria-describedby="reorder-point-hint reorder-point-error" onChange={(event) => { setText(event.target.value); setError(""); }} />
            <p id="reorder-point-hint" className="text-xs text-muted-foreground">{t("hint")}</p>
            <FieldError id="reorder-point-error">{error || (parsed.ok ? "" : parsed.error)}</FieldError>
          </div>
          <ShelfBar onHand={live.onHand} onOrder={live.onOrder} reorderPoint={parsed.ok ? next : reviewed.point} line={live} words />
          {use && use.days > 0 ? (
            <p className="flex flex-wrap items-center gap-x-2 text-sm">
              <span className="tabular-nums">{t(use.used > 0 ? "used" : "notUsed", { used: use.used, days: use.days })}</span>
              {suggested !== null && suggested !== reviewed.point ? (
                <Button type="button" variant="ghost" size="sm" className="max-sm:min-h-11 pointer-coarse:min-h-11" disabled={saving || stale}
                  onClick={() => { setText(String(suggested)); void write(suggested); }}>{t("useSuggested", { quantity: formatNumber(suggested), cover: COVER_DAYS })}</Button>
              ) : null}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={requestClose}>{t("cancel")}</Button>
            <Button type="submit" disabled={saving || stale || unchanged}>
              {saving ? <Spinner label={t("saving")} className="text-current" /> : null}
              {next !== undefined ? t("save", { quantity: formatNumber(next) }) : parsed.ok && reviewed.point !== undefined ? t("clear") : t("set")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
