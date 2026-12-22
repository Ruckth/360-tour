import { extraApprovalReason, orderApprovalReason } from "convex/shared/commerce/orderLimit";
import { describe, expect, it } from "vitest";
import { lastSupplier } from "@/components/stock/last-purchase";
import { awaitsDelivery, requestRowAction } from "@/components/stock/PurchasingRowActions";
import { validatePurchasingSearch } from "@/components/stock/purchasing-location";
import { opensPlain, startingTab, workTab, type PurchasingJobs } from "@/components/stock/purchasing-start";
import { totalUnitsText } from "@/components/stock/purchasing-words";
import { DIRECT_RECEIPT_REASON_CHIPS } from "@/components/stock/stock-format";

// Stock › Purchasing quick tasks: the rules behind the row buttons, the opening tab and the buttons' words.
const TODAY = "2026-11-07";
const one = { count: 1, more: false };
const jobs = (waiting: Partial<PurchasingJobs> = {}): PurchasingJobs =>
  ({ requestsToApprove: undefined, requestsToOrder: undefined, deliveriesDue: undefined, heldDeliveries: undefined, ...waiting });

describe("where Purchasing opens", () => {
  it("opens where the person has work: approvals, then orders to raise, deliveries due and held goods", () => {
    expect(workTab(jobs({ requestsToApprove: one, requestsToOrder: one, deliveriesDue: one, heldDeliveries: one }))).toEqual({ tab: "requests", requestFilter: "awaiting_approval" });
    expect(workTab(jobs({ requestsToOrder: one, deliveriesDue: one }))).toEqual({ tab: "requests", requestFilter: "approved" });
    expect(workTab(jobs({ deliveriesDue: one, heldDeliveries: one }))).toEqual({ tab: "orders", orderFilter: "due" });
    expect(workTab(jobs({ heldDeliveries: one }))).toEqual({ tab: "holds", holdStatus: "open" });
    expect(workTab(jobs())).toBeNull();
  });

  it("keeps today's chosen tab, and an older one only when nothing waits", () => {
    expect(startingTab({ tab: "receipts", day: TODAY }, TODAY, undefined)).toEqual({ tab: "receipts" });
    expect(startingTab({ tab: "receipts", day: "2026-11-06" }, TODAY, undefined)).toBeUndefined();
    expect(startingTab({ tab: "receipts", day: "2026-11-06" }, TODAY, jobs({ deliveriesDue: one }))).toEqual({ tab: "orders", orderFilter: "due" });
    expect(startingTab({ tab: "receipts", day: "2026-11-06" }, TODAY, jobs())).toEqual({ tab: "receipts" });
    expect(startingTab(null, TODAY, jobs())).toEqual({ tab: "orders" });
  });

  it("leaves every link that says something about the queue alone", () => {
    const plain = (search: Record<string, string>) => opensPlain(validatePurchasingSearch(search));
    expect(plain({})).toBe(true);
    expect(plain({ returnTo: "/admin/stock/balances" })).toBe(true);
    for (const search of [{ tab: "orders" }, { orderFilter: "due" }, { requestFilter: "approved" }, { holdStatus: "open" }, { reference: "PO-1" }, { receive: "1" }, { new: "1" }]) {
      expect(plain(search as unknown as Record<string, string>), JSON.stringify(search)).toBe(false);
    }
    expect(validatePurchasingSearch({ tab: "orders", orderFilter: "due" }).orderFilter).toBe("due");
  });
});

describe("row actions", () => {
  it("offers approval only for someone else's waiting request, and an order only for what is left", () => {
    const approver = { approver: true, buyer: false }, buyer = { approver: false, buyer: true };
    const request = (status: "awaiting_approval" | "approved" | "draft", rest = {}) => ({ status, mine: false, fullyOrdered: false, ...rest });
    expect(requestRowAction(request("awaiting_approval"), approver)).toBe("approve");
    expect(requestRowAction(request("awaiting_approval", { mine: true }), approver)).toBe("someoneElse");
    expect(requestRowAction(request("awaiting_approval", { mine: true }), buyer)).toBeNull();
    expect(requestRowAction(request("awaiting_approval"), buyer)).toBeNull();
    expect(requestRowAction(request("approved"), buyer)).toBe("order");
    expect(requestRowAction(request("approved"), approver)).toBeNull();
    expect(requestRowAction(request("approved", { fullyOrdered: true }), buyer)).toBeNull();
    expect(requestRowAction(request("draft"), { approver: true, buyer: true })).toBeNull();
  });

  it("offers receiving for issued orders with units still due", () => {
    expect(awaitsDelivery({ status: "ordered", dueUnits: 4 })).toBe(true);
    expect(awaitsDelivery({ status: "partially_received", dueUnits: 1 })).toBe(true);
    expect(awaitsDelivery({ status: "ordered", dueUnits: 0 })).toBe(false);
    for (const status of ["draft", "awaiting_approval", "received", "closed_short", "cancelled"] as const) expect(awaitsDelivery({ status, dueUnits: 4 }), status).toBe(false);
  });

  it("no longer offers Opening stock as the reason for a delivery without an order", () => {
    expect(DIRECT_RECEIPT_REASON_CHIPS.length).toBeGreaterThan(0);
    expect(DIRECT_RECEIPT_REASON_CHIPS.some((chip) => /opening/i.test(chip))).toBe(false);
  });
});

describe("what the buttons say", () => {
  const words = { unit: (count: number) => (count === 1 ? "unit" : "units"), per: (price: string, unit: string) => `${price} per ${unit}` };
  it("adds up pieces, keeps a measure's own name and never adds ml to pieces", () => {
    expect(totalUnitsText([[24, { stockUnit: "piece" }], [24, { stockUnit: "pcs" }]], words)).toBe("48 units");
    expect(totalUnitsText([[6, { stockUnit: "bag" }]], words)).toBe("6 units");
    expect(totalUnitsText([[1, {}]], words)).toBe("1 unit");
    expect(totalUnitsText([[1000, { stockUnit: "ml" }], [500, { stockUnit: "ml", pack: { label: "Bottle", size: 500 } }]], words)).toBe("1,500 ml");
    expect(totalUnitsText([[1000, { stockUnit: "ml" }], [6, {}]], words)).toBeUndefined();
  });

  it("suggests the supplier all the items last came from, and names them when there are several", () => {
    const item = (variantId: string, supplier: { id: string; name: string } | null) =>
      ({ variantId, supplier, price: null }) as unknown as Parameters<typeof lastSupplier>[0][number];
    const linen = { id: "s1", name: "Linen Co" }, spa = { id: "s2", name: "Spa Co" };
    expect(lastSupplier([item("a", linen), item("b", linen), item("c", null)])).toEqual({ supplier: linen, choices: [] });
    expect(lastSupplier([item("a", linen), item("b", spa)])).toEqual({ supplier: null, choices: ["Linen Co", "Spa Co"] });
    expect(lastSupplier([item("a", null)])).toEqual({ supplier: null, choices: [] });
  });

  it("says up front when an order needs another approver", () => {
    const direct = { fromRequest: false, pricesOptional: false };
    expect(orderApprovalReason(100_000, direct, [{ quantity: 10, unitCost: 10_000 }])).toBeNull();
    expect(orderApprovalReason(100_000, direct, [{ quantity: 10, unitCost: 10_001 }])).toBe("over_limit");
    // The price is per pack of 12.
    expect(orderApprovalReason(100_000, direct, [{ quantity: 24, unitCost: 50_000, pack: { label: "Case", size: 12 } }])).toBeNull();
    expect(orderApprovalReason(100_000, direct, [{ quantity: 1 }])).toBe("unpriced");
    expect(orderApprovalReason(100_000, { fromRequest: false, pricesOptional: true }, [{ quantity: 1 }])).toBeNull();
    expect(orderApprovalReason(100_000, { fromRequest: true, pricesOptional: false }, [{ quantity: 99, unitCost: 10_000 }])).toBeNull();
    expect(orderApprovalReason(null, direct, [{ quantity: 99, unitCost: 10_000 }])).toBeNull();
  });

  it("counts held units on top of what their order already commits", () => {
    const limit = { limit: 100_000, value: 60_000, unpriced: false, exempt: false };
    expect(extraApprovalReason(null, { quantity: 6, unitCost: 99_999 })).toBeNull();
    expect(extraApprovalReason(limit, { quantity: 4, unitCost: 10_000 })).toBeNull();
    expect(extraApprovalReason(limit, { quantity: 5, unitCost: 10_000 })).toBe("over_limit");
    expect(extraApprovalReason({ ...limit, unpriced: true }, { quantity: 1, unitCost: 1 })).toBe("unpriced");
    expect(extraApprovalReason(limit, { quantity: 1 })).toBe("unpriced");
    expect(extraApprovalReason({ ...limit, exempt: true }, { quantity: 1 })).toBeNull();
  });
});

