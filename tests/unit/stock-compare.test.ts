import type { Id } from "convex/_generated/dataModel";
import { balanceAlert, balanceStatus } from "convex/shared/commerce/stock";
import { COMPARE_VIEW, itemAtBranchHref, STOCK_BALANCES_PATH, transferHref } from "convex/shared/commerce/stockLinks";
import { describe, expect, it } from "vitest";
import {
  cellIncoming, cellSpare, cellStatuses, suggestedTransferQuantity, transferOrigins, type CompareBranch, type CompareCell,
} from "@/components/stock/stock-compare";

const id = (name: string) => name as Id<"branches">;
const cell = (branch: string, over: Partial<CompareCell> = {}): CompareCell => ({
  branchId: id(branch), onHand: 0, onOrder: 0, inTransit: 0, hasBalance: true, needsRecount: false, alert: null, ...over,
});
const branch = (name: string, canSendFrom = true): CompareBranch => ({ branchId: id(name), name, active: true, canSendFrom });

describe("compare branches cells", () => {
  it("counts open orders and transfers in transit as incoming", () => {
    expect(cellIncoming({ onOrder: 6, inTransit: 3 })).toBe(9);
  });

  it("reads status the way Balances does", () => {
    expect(cellStatuses(cell("a", { onHand: -1 }))).toEqual(["negative"]);
    expect(cellStatuses(cell("a", { onHand: 0 }))).toEqual(["out"]);
    expect(cellStatuses(cell("a", { onHand: 3, reorderPoint: 3 }))).toEqual(["low"]);
    expect(cellStatuses(cell("a", { onHand: 4, reorderPoint: 3 }))).toEqual([]);
    expect(cellStatuses(cell("a", { onHand: 3 }))).toEqual([]);
    expect(cellStatuses(cell("a", { onHand: 0, hasBalance: false }))).toEqual([]);
    expect(cellStatuses(cell("a", { onHand: 0, hasBalance: false, reorderPoint: 5 }))).toEqual([]);
    expect(cellStatuses(cell("a", { onHand: 5, needsRecount: true }))).toEqual(["recount"]);
  });

  it("treats what is above a branch's own reorder point as spare", () => {
    expect(cellSpare({ onHand: 9, reorderPoint: 4 })).toBe(5);
    expect(cellSpare({ onHand: 9 })).toBe(9);
    expect(cellSpare({ onHand: 2, reorderPoint: 4 })).toBe(0);
    expect(cellSpare({ onHand: -3 })).toBe(0);
  });
});

describe("balance status", () => {
  it("reads nothing for an item never stocked, even with a reorder point", () => {
    expect(balanceStatus({ hasBalance: false, onHand: 0, reorderPoint: 5 })).toBeNull();
    expect(balanceAlert({ hasBalance: false, onHand: 0, reorderPoint: 5 })).toBeNull();
  });

  it("alerts only with a reorder point, the same way reorderAlert does", () => {
    expect(balanceAlert({ hasBalance: true, onHand: 0, reorderPoint: 5 })).toBe("out");
    expect(balanceAlert({ hasBalance: true, onHand: -2, reorderPoint: 5 })).toBe("out");
    expect(balanceAlert({ hasBalance: true, onHand: 5, reorderPoint: 5 })).toBe("low");
    expect(balanceAlert({ hasBalance: true, onHand: 6, reorderPoint: 5 })).toBeNull();
    expect(balanceAlert({ hasBalance: true, onHand: 0 })).toBeNull();
    expect(balanceStatus({ hasBalance: true, onHand: 0 })).toBe("out");
  });
});

describe("request a transfer from a cell", () => {
  const branches = [branch("beach"), branch("hills"), branch("market"), branch("quay", false)];
  const row = {
    cells: [cell("beach", { onHand: 9, reorderPoint: 4 }), cell("hills", { onHand: 0 }), cell("market", { onHand: 20 }), cell("quay", { onHand: 50 })],
  };

  it("offers only branches the viewer may send from, with spare stock, most spare first", () => {
    expect(transferOrigins(row, id("hills"), branches)).toEqual([
      { branchId: id("market"), name: "market", spare: 20 }, { branchId: id("beach"), name: "beach", spare: 5 },
    ]);
  });

  it("never offers the branch itself, and offers nothing when the viewer can't send", () => {
    expect(transferOrigins(row, id("market"), branches).map((origin) => origin.name)).toEqual(["beach"]);
    expect(transferOrigins(row, id("hills"), branches.map((entry) => ({ ...entry, canSendFrom: false })))).toEqual([]);
  });

  it("starts at what takes the destination above its reorder point, within the origin's spare", () => {
    expect(suggestedTransferQuantity({ onHand: 1, onOrder: 0, inTransit: 0, reorderPoint: 6 }, 20)).toBe(6);
    expect(suggestedTransferQuantity({ onHand: 1, onOrder: 2, inTransit: 1, reorderPoint: 6 }, 20)).toBe(3);
    expect(suggestedTransferQuantity({ onHand: 1, onOrder: 0, inTransit: 0, reorderPoint: 6 }, 3)).toBe(3);
    expect(suggestedTransferQuantity({ onHand: 9, onOrder: 0, inTransit: 0, reorderPoint: 6 }, 3)).toBe(1);
    expect(suggestedTransferQuantity({ onHand: 0, onOrder: 0, inTransit: 0 }, 8)).toBe(1);
  });
});

describe("compare links", () => {
  it("opens the item at the branch, and a transfer at its sending branch", () => {
    const item = new URL(itemAtBranchHref("ALOE 1", "b1"), "https://x.test");
    expect(item.pathname).toBe(STOCK_BALANCES_PATH);
    expect(item.searchParams.get("q")).toBe("ALOE 1");
    expect(item.searchParams.get("branch")).toBe("b1");
    const transfer = new URL(transferHref("t1", "b2"), "https://x.test");
    expect(transfer.pathname).toBe("/admin/stock/expansion");
    expect(Object.fromEntries(transfer.searchParams)).toMatchObject({ view: "transfers", transferId: "t1", branch: "b2" });
    expect(COMPARE_VIEW).toBe("all-branches");
  });
});
