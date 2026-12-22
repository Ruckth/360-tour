import { useId, useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScanButton } from "./ScanButton";

/** Where a sheet without a search box of its own takes a barcode or SKU. Enter finds; it never submits the form around it. */
export function ScanFindField({ onFind, children }: { onFind: (code: string) => void; children?: ReactNode }) {
  const t = useTranslations("Commerce.stock.scan");
  const id = useId();
  const [text, setText] = useState("");

  function find(code: string) {
    setText("");
    onFind(code);
  }

  return (
    <div className="grid gap-1.5" data-scan-find="" data-no-autofocus="">
      <Label htmlFor={id}>{t("findLabel")}</Label>
      <div className="flex items-center gap-2">
        <Input
          id={id} className="min-h-11 min-w-0 flex-1" value={text} placeholder={t("findPlaceholder")} autoComplete="off" enterKeyHint="search"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (text.trim()) find(text.trim());
          }}
        />
        <ScanButton onCode={find} />
      </div>
      {children}
    </div>
  );
}
