import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { StockActivityView } from "@/components/stock/StockActivityView";
import { answer, createFakeConvex } from "../engine/fake-convex";
import type { SceneMaker } from "./scene";
import { BRANCH } from "./people";
import { stockAccess, stockPage } from "./stock";

/** Stock › Activity › six recent movements across resort shop items, with a damaged write-off to trace. */
type BalanceRow = FunctionReturnType<typeof api.commerce.stock.listBalances>["page"][number];
type ActivityRow = FunctionReturnType<typeof api.commerce.stock.listActivity>["page"][number];
type OperationDetail = FunctionReturnType<typeof api.commerce.stock.getOperation>;

const OP_WRITE_OFF = "gop-writeoff" as Id<"stockOperations">;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const stockActivity: SceneMaker = () => {
  const now = Date.now();
  const item = (id: string, productName: string, label: string, sku: string, onHand: number, price: number): BalanceRow => ({
    variantId: `gvariant-${id}` as BalanceRow["variantId"],
    productId: `gproduct-${id}` as BalanceRow["productId"],
    productName, label, sku, status: "active", price, onHand, onOrder: 0, revision: 1,
    needsRecount: false, hasBalance: true, lotTracked: false,
  });

  const items: BalanceRow[] = [
    item("oil", "Lemongrass massage oil", "250 ml", "OIL-LG-250", 12, 68000),
    item("robe", "Spa robe", "White / M", "ROBE-WM", 18, 185000),
    item("aloe", "Aloe gel", "200 ml", "ALOE-200", 9, 42000),
    item("towel", "Bamboo towel", "Bath", "TOWEL-B", 24, 59000),
    item("candle", "Sandalwood candle", "180 g", "CANDLE-SW", 7, 75000),
  ];

  const byId = Object.fromEntries(items.map((row) => [row.sku!, row]));
  const move = (
    id: string,
    sku: string,
    kind: ActivityRow["kind"],
    delta: number,
    before: number,
    actorLabel: string,
    agoMs: number,
    extra: { reasonCode?: string; reason?: string; sourceId?: string; sourceRef?: string } = {},
  ): ActivityRow => {
    const target = byId[sku];
    const createdAt = now - agoMs;
    return {
      _id: `gmove-${id}` as ActivityRow["_id"],
      _creationTime: createdAt,
      branchId: BRANCH.id,
      variantId: target.variantId,
      kind, delta, before, after: before + delta, createdAt,
      sourceKey: `stock:${extra.sourceId ?? id}:${target.variantId}`,
      itemLabel: `${target.productName} · ${target.label}`,
      sku: target.sku,
      actorLabel,
      fingerprint: undefined, actor: undefined, actorSearch: undefined, reversibleQuantity: undefined,
      ...extra,
    };
  };

  const movements: ActivityRow[] = [
    move("1", "ROBE-WM", "sale", -1, 19, "ploy@example.com", 20 * MINUTE),
    move("2", "OIL-LG-250", "sale", -1, 13, "mali@example.com", 55 * MINUTE),
    move("3", "OIL-LG-250", "write_off", -2, 15, "narin@example.com", 2 * HOUR, {
      reasonCode: "damaged",
      reason: "Damaged: Two bottles slipped in storeroom",
      sourceId: OP_WRITE_OFF,
      sourceRef: OP_WRITE_OFF,
    }),
    move("4", "ALOE-200", "service_use", -1, 10, "ploy@example.com", 3 * HOUR),
    move("5", "TOWEL-B", "count", 2, 22, "somchai@example.com", 5 * HOUR, { reasonCode: "count_variance", reason: "Shelf recount" }),
    move("6", "OIL-LG-250", "purchase_receipt", 12, 3, "somchai@example.com", 24 * HOUR, { sourceRef: "RCV-104" }),
  ];

  const writeOffMove = movements.find((row) => row.sourceId === OP_WRITE_OFF)!;
  const writeOffOperation: OperationDetail = {
    _id: OP_WRITE_OFF,
    _creationTime: writeOffMove.createdAt,
    branchId: BRANCH.id,
    kind: "adjust",
    createdAt: writeOffMove.createdAt,
    actor: undefined,
    actorLabel: writeOffMove.actorLabel,
    reason: writeOffMove.reason,
    reasonCode: writeOffMove.reasonCode,
    lines: [{
      variantId: writeOffMove.variantId,
      quantity: -2,
      before: 15,
      after: 13,
      delta: -2,
      revision: 1,
      needsRecount: false,
      movementId: writeOffMove._id,
      unitCost: undefined,
    }],
  };

  const client = createFakeConvex([
    stockAccess(),
    answer(api.commerce.stock.openReportCount)(() => null),
    answer(api.commerce.stock.listBalances)(({ search }) => {
      const q = search?.trim().toLowerCase();
      if (!q) return items;
      return items.filter((row) => `${row.productName} ${row.label} ${row.sku ?? ""}`.toLowerCase().includes(q));
    }),
    answer(api.commerce.stock.listActivity)(({ variantId, kind, actor, reasonCode, from, to }) => {
      const staff = actor?.trim().toLowerCase();
      const reason = reasonCode?.trim().toLowerCase();
      return movements.filter((row) =>
        (!variantId || row.variantId === variantId) &&
        (!kind || row.kind === kind) &&
        (!staff || row.actorLabel.toLowerCase().includes(staff)) &&
        (!reason || row.reasonCode?.toLowerCase() === reason) &&
        (from === undefined || row.createdAt >= from) &&
        (to === undefined || row.createdAt <= to),
      );
    }),
    answer(api.commerce.stock.getMovement)(({ movementId }) => {
      const row = movements.find((item) => item._id === movementId)!;
      const reversibleQuantity = row.kind === "write_off" ? Math.abs(row.delta) : 0;
      return {
        ...row,
        canCorrect: false,
        reversibleQuantity,
        correctableKind: row.kind === "write_off" || row.kind === "adjust" || row.kind === "opening" || row.kind === "return",
        operationId: row.sourceId === OP_WRITE_OFF ? OP_WRITE_OFF : undefined,
        receiptId: undefined,
        orderId: undefined,
        reports: [],
      };
    }),
    answer(api.commerce.stock.getOperation)(() => writeOffOperation),
    answer(api.commerce.stockExpansion.movementLots)(() => null),
    answer(api.commerce.stock.sourceActivity)(({ sourceId }) => movements.filter((row) => row.sourceId === sourceId)),
    answer(api.commerce.stock.correctionHistory)(() => []),
  ]);

  return {
    client, role: "manager", start: "/admin/stock/activity",
    pages: {
      "/admin/stock/activity": stockPage(<StockActivityView />),
    },
  };
};
