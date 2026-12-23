import { useConvex } from "convex/react";
import type { Id } from "convex/_generated/dataModel";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { isItemCode } from "./item-code";
import { ScanDoubtNote } from "./ScanDoubtNote";
import { TextScanNote } from "./TextScanNote";
import { useScanTarget, type ScanDoubt } from "./use-scan-target";

type Note = { kind: "closeFirst" } | { kind: "doubt"; doubt: ScanDoubt } | { kind: "text"; field: string; undo: () => void };

/**
 * For a window with boxes but nowhere to scan to. It takes a scan only to say so: to close the window first, to name a
 * box a scanner that stopped left digits in, or that a code went into a text field.
 *
 * `page`: the boxes are on the page itself, so there is nothing to close. A whole code is only left out of them.
 */
export function SheetScanCheck({ branchId, page = false }: { branchId: Id<"branches">; page?: boolean }) {
  const t = useTranslations("Commerce.stock.scan");
  const convex = useConvex();
  const [note, setNote] = useState<Note | null>(null);
  const said = useRef<HTMLDivElement>(null);
  useEffect(() => { said.current?.scrollIntoView?.({ block: "nearest" }); }, [note]);
  const scan = useScanTarget({
    known: (code) => isItemCode(convex, branchId, code),
    onScan: (_code, { doubt, from }) => {
      if (doubt) return setNote({ kind: "doubt", doubt });
      if (!page) return setNote({ kind: "closeFirst" });
      // What is typed next must not go into the box the scan left.
      from?.blur();
    },
    onTextScan: (_code, { field, undo }) => setNote({ kind: "text", field, undo }),
  });
  return (
    <>
      {scan.marker}
      {note ? (
        <div ref={said} role="status" className="grid gap-2 rounded-lg border border-border bg-muted/40 p-3 text-sm" data-testid="sheet-scan-note">
          {note.kind === "closeFirst" ? <p>{t("closeFirst")}</p>
            : note.kind === "doubt" ? <ScanDoubtNote doubt={note.doubt} />
            : <TextScanNote field={note.field} action="takeOut" onAction={() => { note.undo(); setNote(null); }} />}
        </div>
      ) : null}
    </>
  );
}
