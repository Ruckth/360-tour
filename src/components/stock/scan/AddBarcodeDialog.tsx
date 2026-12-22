import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { useOpeningGuard } from "../use-opening-guard";
import { parseStockError } from "../stock-format";
import { StockVariantPickerDialog } from "../StockVariantPicker";

/**
 * "Add this barcode to an item": pick the item, then one button that says exactly what changes. Stock is not touched.
 * The server checks the same permission and duplicate rule as the product editor.
 */
export function AddBarcodeDialog({ branchId, code, onClose, onAdded }: {
  branchId: Id<"branches">;
  code: string;
  onClose: () => void;
  onAdded: () => void;
}) {
  const t = useTranslations("Commerce.stock.scan.add");
  const [variantId, setVariantId] = useState<Id<"productVariants"> | null>(null);
  // The picker closes itself after a pick, which must not close the whole flow.
  const picked = useRef(false);
  if (!variantId) {
    return (
      <StockVariantPickerDialog
        open
        branchId={branchId}
        title={t("title")}
        description={t("pick", { code })}
        onOpenChange={(open) => { if (!open && !picked.current) onClose(); }}
        onSelect={(row) => {
          picked.current = true;
          setVariantId(row.variantId);
        }}
      />
    );
  }
  return <Confirm branchId={branchId} code={code} variantId={variantId} onClose={onClose} onAdded={onAdded} />;
}

function Confirm({ branchId, code, variantId, onClose, onAdded }: {
  branchId: Id<"branches">; code: string; variantId: Id<"productVariants">; onClose: () => void; onAdded: () => void;
}) {
  const t = useTranslations("Commerce.stock.scan.add");
  const item = useQuery(api.commerce.stockScan.barcodeOf, { branchId, variantId });
  const setBarcode = useMutation(api.commerce.stockScan.setBarcode);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // The button stands where the picker's row was: the second tap of a double tap must not add.
  const justOpened = useOpeningGuard(item !== undefined);
  const name = item ? `${item.productName} · ${item.label}` : "";

  async function add() {
    if (!item || saving || justOpened()) return;
    setSaving(true);
    setError("");
    try {
      await setBarcode({ branchId, variantId, barcode: code, expected: item.barcode });
      onAdded();
    } catch (cause) {
      const { message, payload } = parseStockError(cause, t("failed"));
      const data = payload as { code?: string; item?: string } | null;
      setError(data?.code === "DUPLICATE_STOCK_BARCODE" && data.item ? t("duplicate", { item: data.item }) : message);
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent className="max-w-md" data-testid="add-barcode">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            {item === undefined ? t("loading") : item === null ? t("failed") : item.barcode ? t("has", { item: name, code: item.barcode }) : name}
          </DialogDescription>
        </DialogHeader>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <DialogFooter>
          <Button type="button" variant="outline" className="min-h-11" disabled={saving} onClick={onClose}>{t("cancel")}</Button>
          <Button type="button" className="h-auto min-h-11 whitespace-normal [overflow-wrap:anywhere]" disabled={!item || saving} onClick={() => void add()}>
            {saving ? <Spinner label={t("loading")} className="text-current" /> : null}
            {item?.barcode ? t("replace", { before: item.barcode, after: code }) : t("confirm", { code })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
