import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";

/** A code went into a text field, which keeps it: names the field, with one button (`action`) to do something about it. */
export function TextScanNote({ field, action, onAction }: { field: string; action: "takeOut" | "findInstead"; onAction: () => void }) {
  const t = useTranslations("Commerce.stock.scan");
  return (
    <>
      <p className="[overflow-wrap:anywhere]">{t("intoText", { field })}</p>
      <Button type="button" variant="outline" className="h-auto min-h-11 justify-self-start whitespace-normal" onClick={onAction}>
        {t(action)}
      </Button>
    </>
  );
}
