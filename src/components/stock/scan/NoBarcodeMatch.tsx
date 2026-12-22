import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { looksLikeBarcode } from "convex/shared/commerce/barcode";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { lazySheet } from "../lazy-sheet";
import { ScanDoubtNote } from "./ScanDoubtNote";
import type { ScanDoubt } from "./scan-past";

// It brings the item picker with it, which no page needs for its first load. Here and not in lazy-sheets, whose sheets
// scan and so show this line.
const AddBarcodeDialog = lazySheet(() => import("./AddBarcodeDialog").then((m) => m.AddBarcodeDialog));

/**
 * A code no item has: one line, and for people who may edit products a way to give it to one. A typed name is not
 * offered as a barcode.
 */
export function NoBarcodeMatch({ branchId, code, text, doubt, onAdded }: {
  branchId: Id<"branches">;
  code: string;
  /** The line to say, where the screen has its own words for it. */
  text?: string;
  /** A box was left with digits: the code may be cut off, so it isn't offered as a new barcode. */
  doubt?: ScanDoubt;
  /** The code now belongs to an item: look it up again. */
  onAdded: () => void;
}) {
  const t = useTranslations("Commerce.stock.scan");
  const access = useQuery(api.commerce.stock.access, { branchId });
  const [adding, setAdding] = useState(false);
  const mayAdd = !doubt && Boolean(access?.canManageProducts) && looksLikeBarcode(code);
  // Fetched as the button appears, so the tap opens the dialog itself.
  useEffect(() => { if (mayAdd) void AddBarcodeDialog.preload(); }, [mayAdd]);
  if (doubt) return <ScanDoubtNote doubt={doubt} />;
  return (
    <div className="grid gap-2">
      <p className="[overflow-wrap:anywhere]">{text ?? t("noMatch", { code })}</p>
      {mayAdd ? (
        <Button type="button" variant="outline" className="h-auto min-h-11 justify-self-start whitespace-normal" onClick={() => setAdding(true)}>
          {t("addAction")}
        </Button>
      ) : null}
      {adding ? (
        <AddBarcodeDialog
          branchId={branchId}
          code={code}
          onClose={() => setAdding(false)}
          onAdded={() => {
            setAdding(false);
            onAdded();
          }}
        />
      ) : null}
    </div>
  );
}
