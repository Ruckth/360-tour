import { useConvex } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { ScanDoubtNote } from "./ScanDoubtNote";
import { useScanTarget, type ScanDoubt } from "./use-scan-target";

type Note = { kind: "closeFirst" } | { kind: "doubt"; doubt: ScanDoubt } | { kind: "text"; field: string; undo: () => void };

/**
 * For a window with boxes but nowhere to scan to. It takes a scan only to say so: to close the window first, to name a
 * box a scanner that stopped left digits in, or that a code went into a text field.
 */
export function SheetScanCheck({ branchId }: { branchId: Id<"branches"> }) {
  const t = useTranslations("Commerce.stock.scan");
  const convex = useConvex();
  const [note, setNote] = useState<Note | null>(null);
  const scan = useScanTarget({
    known: async (code) => (await convex.query(api.commerce.stockScan.find, { branchId, code })).length > 0,
    onScan: (_code, { doubt }) => setNote(doubt ? { kind: "doubt", doubt } : { kind: "closeFirst" }),
    onTextScan: (_code, { field, undo }) => setNote({ kind: "text", field, undo }),
  });
  return (
    <>
      {scan.marker}
      {note ? (
        <div role="status" className="grid gap-2 rounded-lg border border-border bg-muted/40 p-3 text-sm" data-testid="sheet-scan-note">
          {note.kind === "closeFirst" ? <p>{t("closeFirst")}</p>
            : note.kind === "doubt" ? <ScanDoubtNote doubt={note.doubt} />
            : (
              <>
                <p className="[overflow-wrap:anywhere]">{t("intoText", { field: note.field })}</p>
                <Button type="button" variant="outline" className="h-auto min-h-11 justify-self-start whitespace-normal" onClick={() => { note.undo(); setNote(null); }}>
                  {t("takeOut")}
                </Button>
              </>
            )}
        </div>
      ) : null}
    </>
  );
}
