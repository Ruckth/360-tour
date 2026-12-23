import { barcodeCheckDigitOk, BARCODE_MAX_LENGTH } from "convex/shared/commerce/barcode";
import { useTranslations } from "use-intl";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { ScanButton } from "./ScanButton";
import { useScanTarget } from "./use-scan-target";

/** One variant's barcode in the product editor: typed, scanned into the box, or read with the camera. */
export function BarcodeField({ id, value, onChange }: { id: string; value: string; onChange: (barcode: string) => void }) {
  const t = useTranslations("Commerce.stock.scan");
  const scan = useScanTarget({ ownField: true, onScan: onChange });
  // A warning only: shop labels and some suppliers' codes don't follow the rule.
  const doubtful = !barcodeCheckDigitOk(value);
  return (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={id}>{t("label")}</Label>
      <div className="flex items-center gap-2" {...scan.ownProps}>
        {scan.marker}
        <Input
          id={id} className="min-h-11 min-w-0 flex-1" value={value} maxLength={BARCODE_MAX_LENGTH} autoComplete="off" aria-describedby={`${id}-hint`}
          // A second scan replaces the first rather than adding to it.
          onFocus={(event) => event.target.select()}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
        />
        <ScanButton onCode={onChange} />
      </div>
      <p id={`${id}-hint`} role="status" className={cn("text-xs", doubtful ? "font-medium text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>
        {doubtful ? t("checkDigit") : t("hint")}
      </p>
    </div>
  );
}
