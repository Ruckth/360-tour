import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { purchaseValue } from "convex/shared/commerce/stock";
import { StockValuationView } from "@/components/stock/StockValuationView";
import { answer, createFakeConvex, write } from "../engine/fake-convex";
import { DAY, sampleBranch } from "../sample/resort";
import type { SceneMaker } from "./scene";
import { stockAccess, stockPage } from "./stock";

/** Stock › Valuation as a buyer sees it: six spa items, one without a cost and one at an estimate. */
type ItemRow = FunctionReturnType<typeof api.commerce.stockValuation.listItems>["page"][number];
type NeedsCostRow = FunctionReturnType<typeof api.commerce.stockValuation.listNeedsCost>["page"][number];

export const stockValuation: SceneMaker = () => {
  const now = Date.now(), BRANCH = sampleBranch();
  const item = (
    id: string,
    itemLabel: string,
    sku: string,
    quantity: number,
    value: number,
    extra: Partial<Pick<ItemRow, "stockUnit" | "purchasePack" | "missingQty" | "missingRows" | "estimatedQty" | "estimatedRows">> = {},
  ): ItemRow => ({
    id: `gval-${id}` as ItemRow["id"],
    branchId: BRANCH.id,
    branchName: BRANCH.name,
    variantId: `gvariant-${id}` as Id<"productVariants">,
    itemLabel, sku, stockUnit: undefined, purchasePack: undefined, quantity, value,
    estimatedQty: 0, missingQty: 0, estimatedRows: 0, missingRows: 0,
    ...extra,
  });

  let items: ItemRow[] = [
    item("oil", "Lemongrass massage oil · 250 ml", "OIL-LG-250", 12, 264_000),
    item("robe", "Spa robe · White / M", "ROBE-WM", 10, 650_000),
    item("salt", "Himalayan bath salt · Fine", "SALT-F", 10, 0, {
      stockUnit: "kg",
      purchasePack: { label: "Bag", size: 5 },
      missingQty: 10,
      missingRows: 1,
    }),
    item("towel", "Bamboo towel · Bath", "TOWEL-B", 24, 384_000),
    item("candle", "Sandalwood candle · 180 g", "CANDLE-SW", 8, 192_000),
    item("toner", "Rose water toner · 100 ml", "TONER-R100", 6, 108_000, { estimatedQty: 6, estimatedRows: 1 }),
  ];

  let needsCost: NeedsCostRow[] = [{
    layerId: "glayer-salt" as NeedsCostRow["layerId"],
    branchId: BRANCH.id,
    branchName: BRANCH.name,
    variantId: "gvariant-salt" as Id<"productVariants">,
    itemLabel: "Himalayan bath salt · Fine",
    sku: "SALT-F",
    stockUnit: "kg",
    purchasePack: { label: "Bag", size: 5 },
    balance: null,
    kind: "opening",
    sourceId: undefined,
    sourceRef: undefined,
    createdAt: now - 6 * DAY,
    remainingQty: 10,
    remainingValue: 0,
    cost: "missing",
    usedUp: false,
    returned: false,
    averaged: false,
    unitCost: { value: 0, quantity: 10 },
  }, {
    layerId: "glayer-toner" as NeedsCostRow["layerId"],
    branchId: BRANCH.id,
    branchName: BRANCH.name,
    variantId: "gvariant-toner" as Id<"productVariants">,
    itemLabel: "Rose water toner · 100 ml",
    sku: "TONER-R100",
    stockUnit: undefined,
    purchasePack: undefined,
    balance: null,
    kind: "purchase_receipt",
    sourceId: undefined,
    sourceRef: undefined,
    createdAt: now - 2 * DAY,
    remainingQty: 6,
    remainingValue: 108_000,
    cost: "estimated",
    usedUp: false,
    returned: false,
    averaged: false,
    unitCost: { value: 108_000, quantity: 6 },
  }];

  const client = createFakeConvex([
    stockAccess({ buyer: true, canReadCost: true }),
    answer(api.commerce.stockValuation.overview)(() => ({
      canRead: true as const,
      isOwner: false,
      settingsRevision: 1,
      method: "fifo" as const,
      since: now - 45 * DAY,
      pendingChange: null,
      backfill: { state: "done" as const, variantsDone: items.length, oversized: 0, stopped: false, doneAt: now - 45 * DAY },
    })),
    answer(api.commerce.stockValuation.totalsPage)(() => [{
      rows: items.length,
      value: items.reduce((sum, row) => sum + row.value, 0),
      items: items.filter((row) => row.quantity > 0).length,
      needsCost: items.filter((row) => row.missingRows > 0 || row.estimatedRows > 0).length,
      belowZero: items.filter((row) => row.quantity < 0).length,
    }]),
    answer(api.commerce.stockMargins.margins)(() => ({
      started: true as const,
      method: "fifo" as const,
      valuing: false,
      filling: false,
      stalled: false,
      rows: [],
      items: 5,
      hidden: 0,
      totals: {
        revenue: 1_840_000, cost: 680_000, estimated: 0, missing: 0,
        margin: 1_160_000, marginBp: 6304, incomplete: false, incompleteItems: 0,
      },
      partial: false,
      covered: null,
      limit: 8000,
    })),
    answer(api.commerce.stockMargins.losses)(() => ({
      started: true as const,
      method: "fifo" as const,
      valuing: false,
      rows: [],
      totals: {
        lostUnits: 2, lostValue: 44_000, foundUnits: 0, foundValue: 0,
        movements: 1, estimated: 0, missing: 0, net: 44_000, incomplete: false,
      },
      partial: false,
      counted: [],
    })),
    answer(api.commerce.stockMargins.used)(() => ({
      started: true as const, valuing: false, rows: [], hidden: 0, total: 0, estimated: false, noCost: [], partial: false, counted: [],
    })),
    answer(api.commerce.stockValuation.listItems)(({ search, flag }) => {
      const q = search?.trim().toLowerCase();
      return items.filter((row) =>
        (!flag || (flag === "needsCost" ? row.missingRows > 0 || row.estimatedRows > 0 : row.quantity < 0)) &&
        (!q || `${row.itemLabel} ${row.sku ?? ""}`.toLowerCase().includes(q)),
      );
    }),
    answer(api.commerce.stockValuation.listNeedsCost)(() => needsCost),
  ], [
    write(api.commerce.stockValuation.enterCost)(({ layerId, unitCost, per }) => {
      const row = needsCost.find((entry) => entry.layerId === layerId);
      if (!row) return { revaluation: 0, units: 0 };
      const { value } = purchaseValue(row.remainingQty, { unitCost, pack: per === "pack" ? row.purchasePack : undefined });
      const revaluation = value - row.remainingValue;
      needsCost = needsCost.filter((entry) => entry.layerId !== layerId);
      items = items.map((entry) => (entry.variantId === row.variantId ? {
        ...entry,
        value: entry.value + revaluation,
        missingQty: Math.max(0, entry.missingQty - row.remainingQty),
        missingRows: Math.max(0, entry.missingRows - 1),
      } : entry));
      return { revaluation, units: row.remainingQty };
    }),
  ]);

  return {
    client, role: "manager", start: "/admin/stock/valuation",
    pages: {
      "/admin/stock/valuation": stockPage(<StockValuationView />),
    },
  };
};
