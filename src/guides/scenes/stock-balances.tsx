import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { StockBalancesView } from "@/components/stock/StockBalancesView";
import { answer, createFakeConvex, write } from "../engine/fake-convex";
import type { SceneMaker } from "./scene";
import { sampleBranch, sampleStockRow } from "../sample/resort";
import { stockAccess, stockPage } from "./stock";

/** Stock › Balances › six resort shop and spa items, with Stock lead access for writing off and adding back. */
type BalanceRow = FunctionReturnType<typeof api.commerce.stock.listBalances>["page"][number];
type OperationId = Id<"stockOperations">;

export const stockBalances: SceneMaker = () => {
  let rows: BalanceRow[] = [
    sampleStockRow("oil", 12),
    sampleStockRow("robe", 18),
    sampleStockRow("aloe", 9),
    sampleStockRow("towel", 24),
    sampleStockRow("candle", 7),
    sampleStockRow("toner", 6),
  ];

  let opSeq = 0;
  const answered = new Map<string, OperationId>();

  const client = createFakeConvex([
    stockAccess({ lead: true }),
    answer(api.commerce.stock.recountSummary)(() => ({ recountCount: 0, lastVerifiedCountAt: null })),
    answer(api.commerce.stockCompare.branches)(() => ({ branches: [{ branchId: sampleBranch().id, name: sampleBranch().name, active: true, canSendFrom: false }], capped: false })),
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
