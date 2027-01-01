import { useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import type { ScanDoubt } from "./scan-past";

/**
 * A code that matches nothing, with digits of it left in a box: a scanner that stopped may have typed them. Names the
 * box and what it says now, and puts the old number back on a tap.
 */
export function ScanDoubtNote({ doubt }: { doubt: ScanDoubt }) {
  const t = useTranslations("Commerce.stock.scan");
  const [done, setDone] = useState<ScanDoubt | null>(null);
  if (done === doubt) return null;
  return (
    <div role="alert" className="grid gap-2">
      <p className="[overflow-wrap:anywhere]">{t("doubt", { box: doubt.box, number: doubt.now })}</p>
      <Button type="button" variant="secondary" className="h-auto min-h-11 justify-self-start whitespace-normal" onClick={() => { doubt.putBack(); setDone(doubt); }}>
        {doubt.before ? t("putBack", { number: doubt.before }) : t("clearBox")}
      </Button>
    </div>
  );
}
