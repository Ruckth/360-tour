import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { looksLikeBarcode } from "convex/shared/commerce/barcode";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { AddBarcodeDialog } from "./AddBarcodeDialog";

/**
 * A code no item has: one line, and for people who may edit products a way to give it to one. A typed name is not
 * offered as a barcode.
 */
export function NoBarcodeMatch({ branchId, code, text, onAdded }: {
  branchId: Id<"branches">;
  code: string;
  /** The line to say, where the screen has its own words for it. */
  text?: string;
  /** The code now belongs to an item: look it up again. */
  onAdded: () => void;
}) {
  const t = useTranslations("Commerce.stock.scan");
  const access = useQuery(api.commerce.stock.access, { branchId });
  const [adding, setAdding] = useState(false);
  return (
    <div className="grid gap-2">
      <p className="[overflow-wrap:anywhere]">{text ?? t("noMatch", { code })}</p>
      {access?.canManageProducts && looksLikeBarcode(code) ? (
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
