import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { StockBalancesView } from "@/components/stock/StockBalancesView";
import { answer, createFakeConvex, write } from "../engine/fake-convex";
import type { SceneMaker } from "./scene";
import { BRANCH } from "./people";
import { stockAccess, stockPage } from "./stock";

/** Stock › Balances › six resort shop and spa items, with Stock lead access for writing off and adding back. */
type BalanceRow = FunctionReturnType<typeof api.commerce.stock.listBalances>["page"][number];
type OperationId = Id<"stockOperations">;

export const stockBalances: SceneMaker = () => {
  const item = (id: string, productName: string, label: string, sku: string, onHand: number, price: number): BalanceRow => ({
    variantId: `gvariant-${id}` as BalanceRow["variantId"],
    productId: `gproduct-${id}` as BalanceRow["productId"],
    productName, label, sku, status: "active", price, onHand, onOrder: 0, revision: 1,
    needsRecount: false, hasBalance: true, lotTracked: false,
  });

  let rows: BalanceRow[] = [
    item("oil", "Lemongrass massage oil", "250 ml", "OIL-LG-250", 12, 68000),
    item("robe", "Spa robe", "White / M", "ROBE-WM", 18, 185000),
    item("aloe", "Aloe gel", "200 ml", "ALOE-200", 9, 42000),
    item("towel", "Bamboo towel", "Bath", "TOWEL-B", 24, 59000),
    item("candle", "Sandalwood candle", "180 g", "CANDLE-SW", 7, 75000),
    item("toner", "Rose water toner", "100 ml", "TONER-R100", 6, 52000),
  ];

  let opSeq = 0;
  const answered = new Map<string, OperationId>();

  const client = createFakeConvex([
    stockAccess({ lead: true }),
    answer(api.commerce.stock.recountSummary)(() => ({ recountCount: 0, lastVerifiedCountAt: null })),
    answer(api.commerce.stockCompare.branches)(() => ({ branches: [{ branchId: BRANCH.id, name: BRANCH.name, active: true, canSendFrom: false }], capped: false })),
    answer(api.commerce.stockLots.expiredLotsReview)(() => ({ lots: [], more: false, canWriteOff: true })),
    answer(api.commerce.stock.listBalances)(({ search, lowOnly, recountOnly }) => {
      if (recountOnly) return rows.filter((row) => row.needsRecount);
      if (lowOnly) return rows.filter((row) => row.reorderPoint !== undefined && row.onHand <= row.reorderPoint);
      const q = search?.trim().toLowerCase();
      if (!q) return rows;
      return rows.filter((row) => `${row.productName} ${row.label} ${row.sku ?? ""}`.toLowerCase().includes(q));
    }),
    answer(api.commerce.stock.previewOperation)(({ kind, lines, reason, reasonCode }) => {
      const preview = lines.map(({ variantId, quantity }) => {
        const current = rows.find((row) => row.variantId === variantId)!;
        const before = current.onHand;
        const delta = kind === "count" ? quantity - before : quantity;
        return { variantId, quantity, before, after: before + delta, delta, revision: current.revision, needsRecount: current.needsRecount };
      });
      return {
        lines: preview, reason, reasonCode,
        requiresReason: (kind === "adjust" && reasonCode === "other") || (kind === "count" && preview.some((line) => line.delta !== 0)),
      };
    }),
  ], [
    write(api.commerce.stock.postOperation)(({ operationKey, kind, lines }) => {
      const previous = answered.get(operationKey);
      if (previous) return previous;
      const byVariant = new Map(lines.map((line) => [line.variantId, line.quantity]));
      rows = rows.map((row) => {
        const qty = byVariant.get(row.variantId);
        if (qty === undefined) return row;
        return { ...row, onHand: kind === "count" ? qty : row.onHand + qty, revision: row.revision + 1 };
      });
      const id = `gop-${++opSeq}` as OperationId;
      answered.set(operationKey, id);
      return id;
    }),
  ]);

  return {
    client, role: "manager", start: "/admin/stock/balances",
    pages: {
      "/admin/stock/balances": stockPage(<StockBalancesView />),
    },
  };
};
