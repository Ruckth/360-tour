import { useConvex } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { STOCK_MAX_LINES } from "../stock-format";
import type { BalancePickerRow } from "../StockVariantPicker";
import { NoBarcodeMatch } from "./NoBarcodeMatch";
import { ScanFindField } from "./ScanFindField";
import { useLatest } from "./use-latest";
import { useScanTarget } from "./use-scan-target";

type Match = FunctionReturnType<typeof api.commerce.stockScan.find>[number];
type Order = FunctionReturnType<typeof api.commerce.purchasing.order>;
type Note = { code: string } & (
  | { kind: "none" } | { kind: "failed" } | { kind: "full" }
  | { kind: "choose"; matches: Match[] }
  | { kind: "notOnOrder" | "chooseOrder" | "noOpenOrder"; match: Match }
);
/** The box to go to once it is on the sheet. */
type Wanted = { variantId: Id<"productVariants">; code: string; match: Match; in: "order" | "direct" };

/**
 * Scanning on the receive sheet: it finds the item's line and puts the cursor in its quantity box, adding a blank line
 * to a delivery without an order. It never types, adds up or changes a quantity, and it never posts.
 */
export function useReceiveScan(sheet: {
  branchId: Id<"branches">;
  mode: "po" | "direct";
  selectedOrderId: Id<"purchaseOrders"> | null;
  orderDetail: Order | undefined;
  /** Opened from one order: the sheet stays on it. */
  fixedOrder: boolean;
  allowDirectReceipt: boolean;
  lineIds: readonly Id<"productVariants">[];
  saving: boolean;
  /** Snapshot of everything a quantity box can change, put back when the keys in it were a scan. */
  mark: () => () => void;
  switchToOrder: (orderId: Id<"purchaseOrders">) => void;
  receiveWithoutOrder: () => void;
  addLine: (row: BalancePickerRow) => void;
}) {
  const t = useTranslations("Commerce.stock.scan");
  const convex = useConvex();
  const lookups = useLatest();
  const [note, setNote] = useState<Note | null>(null);
  const [wanted, setWanted] = useState<Wanted | null>(null);
  const answered = useRef<HTMLDivElement>(null);
  const { branchId, mode, selectedOrderId, orderDetail, lineIds } = sheet;

  /** Forgets the last scan: the person has gone on by hand. */
  function drop() {
    lookups.cancel();
    setNote(null);
    setWanted(null);
  }

  async function take(match: Match, code: string) {
    setNote(null);
    const want = { variantId: match.variantId, code, match };
    if (mode === "po" && selectedOrderId) return setWanted({ ...want, in: "order" });
    if (mode === "po") {
      const answer = await lookups.run(() => convex.query(api.commerce.purchasing.orders, {
        branchId, view: { kind: "item", variantId: match.variantId, openOnly: true }, paginationOpts: { cursor: null, numItems: 2 },
      }));
      if (!answer) return;
      if ("error" in answer) return setNote({ code, kind: "failed" });
      const orders = answer.value.page;
      if (orders.length > 1) return setNote({ code, kind: "chooseOrder", match });
      if (orders.length === 1) {
        sheet.switchToOrder(orders[0]._id);
        return setWanted({ ...want, in: "order" });
      }
      if (!sheet.allowDirectReceipt || sheet.fixedOrder) return setNote({ code, kind: "noOpenOrder", match });
      sheet.receiveWithoutOrder();
    }
    if (lineIds.includes(match.variantId)) return setWanted({ ...want, in: "direct" });
    if (lineIds.length >= STOCK_MAX_LINES) return setNote({ code, kind: "full" });
    const answer = await lookups.run(() => convex.query(api.commerce.stock.selectedBalances, { branchId, variantIds: [match.variantId] }));
    if (!answer) return;
    if ("error" in answer || !answer.value[0]) return setNote({ code, kind: "failed" });
    sheet.addLine(answer.value[0]);
    setWanted({ ...want, in: "direct" });
  }

  async function lookUp(code: string) {
    if (sheet.saving) return;
    drop();
    const answer = await lookups.run(() => convex.query(api.commerce.stockScan.find, { branchId, code }));
    if (!answer) return;
    if ("error" in answer) return setNote({ code, kind: "failed" });
    if (!answer.value.length) return setNote({ code, kind: "none" });
    if (answer.value.length > 1) return setNote({ code, kind: "choose", matches: answer.value });
    await take(answer.value[0], code);
  }

  const scan = useScanTarget({
    onScan: (code) => {
      // What is typed next must not go into the box the scan left.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      void lookUp(code);
    },
    mark: sheet.mark,
  });

  useEffect(() => {
    if (!wanted || (wanted.in === "order" ? "po" : "direct") !== mode) return;
    let id: string | undefined;
    if (wanted.in === "order") {
      // The order may still be loading, or the sheet switching to it.
      if (!orderDetail || orderDetail.order._id !== selectedOrderId) return;
      const lines = orderDetail.lines.filter((line) => line.variantId === wanted.variantId);
      const line = lines.find((row) => row.due > 0) ?? lines[0];
      id = line && `po-acc-${line._id}`;
    } else {
      if (!lineIds.includes(wanted.variantId)) return;
      id = `direct-line-qty-${wanted.variantId}`;
    }
    // After whatever opened or closed meanwhile has handed the focus on.
    const timer = window.setTimeout(() => {
      setWanted(null);
      if (!id) return setNote({ code: wanted.code, kind: "notOnOrder", match: wanted.match });
      const box = document.getElementById(id);
      const active = document.activeElement;
      // Someone typing elsewhere meanwhile keeps the focus.
      if (box instanceof HTMLInputElement && (!(active instanceof HTMLInputElement) || active.closest("[data-scan-find]"))) {
        box.scrollIntoView?.({ block: "center" });
        box.focus();
        box.select();
      }
    });
    return () => window.clearTimeout(timer);
  }, [wanted, mode, selectedOrderId, orderDetail, lineIds]);

  useEffect(() => { answered.current?.scrollIntoView?.({ block: "nearest" }); }, [note]);

  const name = (match: Match) => `${match.productName} · ${match.label}`;
  const field = (
    <ScanFindField onFind={(code) => void lookUp(code)}>
      {note ? (
        <div ref={answered} role="status" className="grid gap-2 rounded-lg border border-border bg-muted/40 p-3 text-sm [overflow-wrap:anywhere]" data-testid="receive-scan-note">
          {note.kind === "none" ? <NoBarcodeMatch branchId={branchId} code={note.code} onAdded={() => void lookUp(note.code)} />
            : note.kind === "failed" ? <p className="text-destructive">{t("lookupFailed")}</p>
            : note.kind === "full" ? <p>{t("full")}</p>
            : note.kind === "choose" ? (
              <>
                <p className="font-medium">{t("pickOne", { count: note.matches.length })}</p>
                {note.matches.map((match) => (
                  <Button key={match.variantId} type="button" variant="outline" className="h-auto min-h-11 justify-start whitespace-normal text-start" onClick={() => void take(match, note.code)}>
                    {name(match)}
                  </Button>
                ))}
              </>
            ) : <p>{t(note.kind, { item: name(note.match) })}</p>}
        </div>
      ) : null}
    </ScanFindField>
  );

  return { field, marker: scan.marker, drop };
}
