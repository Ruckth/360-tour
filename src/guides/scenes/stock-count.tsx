import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { CountSheet } from "@/components/stock/CountSheet";
import { StockCountsView } from "@/components/stock/StockCountsView";
import { answer, createFakeConvex, write } from "../engine/fake-convex";
import type { SceneMaker } from "./scene";
import { stockAccess, stockPage } from "./stock";

/** Stock › Counts › one blind round on the count sheet, half counted, with one branch-wide round open. */
type Line = FunctionReturnType<typeof api.commerce.stockCount.countLines>["page"][number];
type Saved = FunctionReturnType<typeof api.commerce.stockCount.saveCounts>["results"][number];
const SESSION = "gsession" as Id<"stockCountSessions">;

export const stockCount: SceneMaker = () => {
  const started = Date.now() - 24 * 60_000;
  const line = (id: string, label: string, sku: string, countedQty?: number): Line => ({
    _id: `gline-${id}` as Line["_id"], variantId: `gvariant-${id}` as Line["variantId"], label, sku,
    barcode: undefined, lotCode: undefined, lotExpiresAt: undefined, lotId: undefined, binId: undefined, foundLot: undefined, unidentified: false,
    addedAfterStart: undefined, newStockPending: undefined, recountAssignee: undefined, canCount: true, countedByYou: countedQty !== undefined,
    status: countedQty === undefined ? "pending" : "counted", recountRound: 0, revision: 0,
    countedQty, countedAt: countedQty === undefined ? undefined : started + 9 * 60_000,
  });
  let lines = [
    line("robe", "Spa robe · White / M", "ROBE-WM"),
    line("oil", "Lemongrass massage oil 250 ml", "OIL-LG-250"),
    line("aloe", "Aloe gel 200 ml", "ALOE-200", 8),
    line("towel", "Bamboo towel", "TOWEL-B", 24),
    line("candle", "Sandalwood candle", "CANDLE-SW", 15),
    line("toner", "Rose water toner 100 ml", "TONER-R100"),
  ];
  let state: "counting" | "review" = "counting", submittedAt: number | undefined, partial = false;
  const answered = new Map<string, Saved>();
  const totals = () => ({ lines: lines.length, counted: lines.filter((item) => item.status === "counted").length });

  const client = createFakeConvex([
    stockAccess({ receiver: true, canCount: true }),
    answer(api.commerce.stockCount.listCounts)(() => [{
      _id: SESSION, state, scope: { kind: "branch" }, scopeLabel: "Whole branch", submittedAt, cancelReason: undefined, blind: true, partial: false,
      selfApproved: false, salesMode: "keep", createdByLabel: "Ploy", startedAt: started, lastActivityAt: Date.now(), totals: totals(),
    }]),
    answer(api.commerce.stockCount.countSession)(() => ({
      _id: SESSION, state, scope: { kind: "branch" }, scopeLabel: "Whole branch", blind: true, salesMode: "keep", partial, recountUnits: 4, counters: [],
      createdByLabel: "Ploy", startedAt: started, lastActivityAt: Date.now(), submittedAt, selfApproved: false, lineCapReached: false, prepareFailed: false,
      revision: 1, recountRound: 0, recountForYou: null, cancelReason: undefined, totals: { ...totals(), newStock: 0 },
      permissions: { canCount: state === "counting", notCounter: false, canLead: false, canSend: state === "counting", canCancel: false, canAddItems: false },
    })),
    answer(api.commerce.stockCount.countLines)(({ status }) => lines.filter((item) => !status || item.status === status)),
    answer(api.commerce.stockCount.countItemLines)(({ variantId }) => lines.filter((item) => item.variantId === variantId)),
    answer(api.commerce.stockCount.findCountItem)(() => ({ kind: "none" })),
  ], [
    write(api.commerce.stockCount.saveCounts)(({ entries }) => ({
      revision: 2,
      results: entries.map(({ lineId, quantity, clientKey }) => {
        const before = answered.get(clientKey);
        if (before) return before;
        lines = lines.map((item) => (item._id === lineId ? { ...item, countedQty: quantity, status: "counted", countedAt: Date.now(), revision: item.revision + 1 } : item));
        const result: Saved = { kind: "saved", lineId, clientKey, countedQty: quantity, revision: lines.find((item) => item._id === lineId)!.revision };
        answered.set(clientKey, result);
        return result;
      }),
    })),
    write(api.commerce.stockCount.sendCountForReview)(({ asPartial }) => {
      state = "review"; partial = asPartial === true; submittedAt = Date.now();
      return { kind: "sent" };
    }),
  ]);

  return {
    client, role: "manager", start: `/admin/stock/counts/${SESSION}`,
    pages: {
      "/admin/stock/counts": stockPage(<StockCountsView />),
      [`/admin/stock/counts/${SESSION}`]: stockPage(<CountSheet sessionId={SESSION} />),
    },
  };
};
