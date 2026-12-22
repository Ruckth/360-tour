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
import { useScanParticipant } from "./scan-run";
import { useScanTarget, type ScanDoubt } from "./use-scan-target";

type Match = FunctionReturnType<typeof api.commerce.stockScan.find>[number];
type Order = FunctionReturnType<typeof api.commerce.purchasing.order>;
type Note = { code: string } & (
  | { kind: "none"; doubt?: ScanDoubt } | { kind: "failed" } | { kind: "full" }
  | { kind: "text"; field: string; undo: () => void }
  | { kind: "choose"; matches: Match[] }
  | { kind: "notOnOrder" | "chooseOrder" | "noOpenOrder"; match: Match }
);
/** The box to go to once it is on the sheet. */
type Wanted = { variantId: Id<"productVariants">; code: string; match: Match; in: "order" | "direct" };
const name = (match: Match) => `${match.productName} · ${match.label}`;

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
  // Codes still to look up. They go one at a time, so each sees the sheet the one before it left.
  const [queue, setQueue] = useState<readonly { code: string; doubt?: ScanDoubt }[]>([]);
  const working = useRef<{ code: string } | null>(null);
  // One for each code of a quick run of scans that needs the person.
  const [notes, setNotes] = useState<readonly Note[]>([]);
  const [wanted, setWanted] = useState<Wanted | null>(null);
  const [said, setSaid] = useState("");
  const answered = useRef<HTMLDivElement>(null);
  const { branchId, mode, selectedOrderId, orderDetail, lineIds } = sheet;

  const addNote = (note: Note) => setNotes((current) => [...current, note]);
  const removeNote = (note: Note) => setNotes((current) => current.filter((other) => other !== note));

  /** Forgets the scans: the person has gone on by hand. */
  function drop() {
    lookups.cancel();
    setQueue([]);
    setNotes([]);
    setWanted(null);
    setSaid("");
  }

  async function take(match: Match, code: string) {
    const want = { variantId: match.variantId, code, match };
    if (mode === "po" && selectedOrderId) return setWanted({ ...want, in: "order" });
    if (mode === "po") {
      const answer = await lookups.run(() => convex.query(api.commerce.purchasing.orders, {
        branchId, view: { kind: "item", variantId: match.variantId, openOnly: true }, paginationOpts: { cursor: null, numItems: 2 },
      }));
      if (!answer) return;
      if ("error" in answer) return addNote({ code, kind: "failed" });
      const orders = answer.value.page;
      if (orders.length > 1) return addNote({ code, kind: "chooseOrder", match });
      if (orders.length === 1) {
        sheet.switchToOrder(orders[0]._id);
        return setWanted({ ...want, in: "order" });
      }
      if (!sheet.allowDirectReceipt || sheet.fixedOrder) return addNote({ code, kind: "noOpenOrder", match });
      sheet.receiveWithoutOrder();
    }
    if (lineIds.includes(match.variantId)) return setWanted({ ...want, in: "direct" });
    if (lineIds.length >= STOCK_MAX_LINES) return addNote({ code, kind: "full" });
    const answer = await lookups.run(() => convex.query(api.commerce.stock.selectedBalances, { branchId, variantIds: [match.variantId] }));
    if (!answer) return;
    if ("error" in answer || !answer.value[0]) return addNote({ code, kind: "failed" });
    sheet.addLine(answer.value[0]);
    setWanted({ ...want, in: "direct" });
  }

  async function lookUp(code: string, doubt?: ScanDoubt) {
    const answer = await lookups.run(() => convex.query(api.commerce.stockScan.find, { branchId, code }));
    if (!answer) return;
    if ("error" in answer) return addNote({ code, kind: "failed" });
    if (!answer.value.length) return addNote({ code, kind: "none", doubt });
    if (answer.value.length > 1) return addNote({ code, kind: "choose", matches: answer.value });
    await take(answer.value[0], code);
  }

  function enqueue(code: string, doubt?: ScanDoubt) {
    if (sheet.saving) return;
    // A code on its own starts clean; one that follows another keeps what the other has to say.
    if (!queue.length) setNotes([]);
    setSaid("");
    setQueue((current) => [...current, { code, doubt }]);
  }

  // After the render, so the next code sees what the last one put on the sheet.
  useEffect(() => {
    const turn = queue[0];
    if (!turn || working.current === turn) return;
    working.current = turn;
    void lookUp(turn.code, turn.doubt).finally(() => setQueue((current) => current.filter((other) => other !== turn)));
  });

  const scan = useScanTarget({
    onScan: (code, { doubt }) => {
      // What is typed next must not go into the box the scan left.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      enqueue(code, doubt);
    },
    known: async (code) => (await convex.query(api.commerce.stockScan.find, { branchId, code })).length > 0,
    onTextScan: (code, { field, undo }) => addNote({ code, kind: "text", field, undo }),
  });
  useScanParticipant((_, into) => {
    if (into === "text") return;
    const restore = sheet.mark();
    // Late, other lines may have been typed since: only the box itself is put back then, by the listener.
    return (late) => { if (!late) restore(); };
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
      if (!id) {
        setWanted(null);
        return addNote({ code: wanted.code, kind: "notOnOrder", match: wanted.match });
      }
      // More scans are waiting: the cursor goes to the last item that turns up.
      if (queue.length) return;
      setWanted(null);
      setSaid(t("found", { item: name(wanted.match) }));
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
  }, [wanted, queue.length, mode, selectedOrderId, orderDetail, lineIds, t]);

  useEffect(() => { answered.current?.scrollIntoView?.({ block: "nearest" }); }, [notes]);

  const field = (
    <ScanFindField onFind={enqueue}>
      <p className="sr-only" aria-live="polite">{said}</p>
      {notes.length ? (
        <div ref={answered} role="status" className="grid gap-2 rounded-lg border border-border bg-muted/40 p-3 text-sm [overflow-wrap:anywhere]" data-testid="receive-scan-note">
          {notes.map((note, index) => (
            <div key={`${index}:${note.code}`} className="grid gap-2">
              {note.kind === "none" ? <NoBarcodeMatch branchId={branchId} code={note.code} doubt={note.doubt} onAdded={() => { removeNote(note); enqueue(note.code); }} />
                : note.kind === "text" ? (
                  <>
                    <p>{t("intoText", { field: note.field })}</p>
                    <Button type="button" variant="outline" className="h-auto min-h-11 justify-self-start whitespace-normal" onClick={() => { note.undo(); removeNote(note); enqueue(note.code); }}>
                      {t("findInstead")}
                    </Button>
                  </>
                )
                : note.kind === "failed" ? <p className="text-destructive">{t("lookupFailed")}</p>
                : note.kind === "full" ? <p>{t("full")}</p>
                : note.kind === "choose" ? (
                  <>
                    <p className="font-medium">{t("pickOne", { count: note.matches.length })}</p>
                    {note.matches.map((match) => (
                      <Button key={match.variantId} type="button" variant="outline" className="h-auto min-h-11 justify-start whitespace-normal text-start" onClick={() => { removeNote(note); void take(match, note.code); }}>
                        {name(match)}
                      </Button>
                    ))}
                  </>
                ) : <p>{t(note.kind, { item: name(note.match) })}</p>}
            </div>
          ))}
        </div>
      ) : null}
    </ScanFindField>
  );

  return { field, marker: scan.marker, drop };
}
