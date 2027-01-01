// @vitest-environment happy-dom
import { unsafeHref } from "@/platform/href";
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resortTodayIso } from "convex/shared/time";
import english from "../../messages/commerce/en.json";
import thai from "../../messages/commerce/th.json";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { HeldGoodsPanel, type HeldGoodsRow } from "@/components/stock/HeldGoodsPanel";
import { buildOrderReceiptLines, overReceiptErrors } from "@/components/stock/receive-order-lines";
import type { ReceiveOrderDetail } from "@/components/stock/ReceiveDeliverySections";
import { CorrectReceiptLineSheet, ReturnToSupplierSheet } from "@/components/stock/SupplierReceiptAdjustmentSheets";
import { SupplierReceiptDetailView } from "@/components/stock/SupplierReceiptDetailView";
import {
  CORRECTION_REASON_CHIPS, expiredLotRefusal, holdAge, invoiceVariance, overReceiptAllowance, REJECT_REASON_OPTIONS, rejectReasonLabel,
} from "@/components/stock/stock-format";
import { preloadStockSheets } from "../support/preload-stock-sheets";

preloadStockSheets();

// Receiving UI regressions: P26–P34 and T23–T25.
const mockConvex = vi.hoisted(() => ({
  query: vi.fn<(name: string, args: unknown) => unknown>(() => undefined),
  paginated: vi.fn<(name: string, args: unknown) => { results: unknown[]; status: string; loadMore: () => void }>(() => ({
    results: [], status: "Exhausted", loadMore: () => undefined,
  })),
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
}));
const mockBranch = vi.hoisted(() => ({
  current: { id: "branch_1" as Id<"branches">, key: "samui", name: "Koh Samui", slug: "koh-samui", state: "active" as const },
  others: [] as { id: Id<"branches">; name: string; state: "active" }[],
}));

// These tests press a sheet's button the moment it opens; the double-tap guard has its own tests.
vi.mock("@/components/stock/use-opening-guard", () => ({ useOpeningGuard: () => () => false }));
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: () => Promise.resolve([]) }),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => (args === "skip" ? undefined : mockConvex.query(getFunctionName(ref), args)),
  useQueries: (requests: Record<string, { query: FunctionReference<"query">; args: unknown }>) =>
    Object.fromEntries(Object.entries(requests).map(([key, { query, args }]) => [key, mockConvex.query(getFunctionName(query), args)])),
  usePaginatedQuery: (ref: FunctionReference<"query">, args: unknown) =>
    args === "skip" ? { results: [], status: "Exhausted", loadMore: vi.fn() } : mockConvex.paginated(getFunctionName(ref), args),
  useMutation: (ref: FunctionReference<"mutation">) => mutation(ref),
}));
vi.mock("@/platform/navigation", () => ({
  useSelectedLayoutSegment: () => "purchasing",
  usePathname: () => "/admin/stock/purchasing",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
// A plain date input stands in for the calendar popover.
vi.mock("@/components/ui/date-picker", async () => {
  const { createElement: h } = await import("react");
  return {
    DatePicker: ({ id, value, onValueChange, yearSelect }: { id?: string; value?: string; onValueChange: (value: string) => void; yearSelect?: boolean }) =>
      h("input", { id, value: value ?? "", "data-year-list": yearSelect || undefined, onChange: (event: { target: { value: string } }) => onValueChange(event.target.value) }),
  };
});
vi.mock("@/components/admin/branch/branch-context", () => ({
  useAdminBranch: () => ({ current: mockBranch.current, branches: [mockBranch.current, ...mockBranch.others], select: vi.fn() }),
}));

function mutation(ref: FunctionReference<"mutation">) {
  const name = getFunctionName(ref);
  let fn = mockConvex.mutations.get(name);
  if (!fn) {
    fn = vi.fn();
    mockConvex.mutations.set(name, fn);
  }
  return fn;
}

function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}
const button = (label: string | RegExp) =>
  [...document.querySelectorAll("button")].find((item) => (typeof label === "string" ? item.textContent?.trim() === label : label.test(item.textContent ?? "")));
const text = () => document.body.textContent ?? "";

const DAY = 86_400_000;
const line = {
  _id: "line_1" as Id<"supplierReceiptLines">, _creationTime: 1, receiptId: "receipt_1" as Id<"supplierReceipts">,
  branchId: "branch_1" as Id<"branches">, variantId: "variant_1" as Id<"productVariants">,
  item: { productName: "Sunscreen", variantLabel: "50 ml" }, accepted: 5, rejected: 1, rejectReasonCode: "damaged" as const,
  rejectReason: "Crushed", corrected: 0, returned: 0, unitCost: 5_000, eligible: 5, movementId: "movement_1" as Id<"stockMovements">,
};

describe("receiving helpers", () => {
  it("keeps damage out of correction reasons and labels fixed rejection codes", () => {
    expect(CORRECTION_REASON_CHIPS.some((chip) => /damage/i.test(chip))).toBe(false);
    expect(REJECT_REASON_OPTIONS.map((option) => option.code)).toEqual(["damaged", "expired", "wrong_item", "not_ordered", "quality"]);
    expect(rejectReasonLabel("expired")).toBe("Expired / short dated");
  });

  it("previews tolerance, invoice variance and hold age thresholds", () => {
    expect(overReceiptAllowance({ ordered: 12, cancelled: 0, accepted: 0, due: 12 }, 10)).toBe(1);
    expect(overReceiptAllowance({ ordered: 12, cancelled: 0, accepted: 0, due: 12 }, 0)).toBe(0);
    expect(invoiceVariance(20_000, 20_000)).toEqual({ difference: 0, flagged: false });
    expect(invoiceVariance(20_100, 20_000)).toEqual({ difference: 100, flagged: false });
    expect(invoiceVariance(21_000, 20_000)).toEqual({ difference: 1_000, flagged: true });
    expect(invoiceVariance(undefined, 20_000)).toBeNull();
    const now = 100 * DAY;
    expect(holdAge(now - 2 * DAY, now)).toMatchObject({ label: "Held 2 d", tone: "neutral" });
    expect(holdAge(now - 4 * DAY, now)).toMatchObject({ label: "Held 4 d", tone: "warning" });
    expect(holdAge(now - 8 * DAY, now)).toMatchObject({ label: "Held 8 d", tone: "danger" });
  });
});

describe("order receipt line builder", () => {
  const detail = {
    overReceiptTolerancePct: 10,
    lines: [{ _id: "ol_1", variantId: "variant_1", ordered: 12, cancelled: 0, accepted: 0, due: 12, item: { productName: "Sunscreen", variantLabel: "50 ml" } }],
  } as unknown as ReceiveOrderDetail;
  const inputs = (accepted: string, rejected = "", code?: "damaged") => ({
    acceptedByLine: { ol_1: { quantityText: accepted } }, rejectedByLine: { ol_1: { quantityText: rejected } }, rejectReasonByLine: {}, rejectCodeByLine: { ol_1: code },
    selectedHoldByLine: {}, lotCodeByKey: {}, lotExpiryByKey: {}, trackedVariantIds: new Set<Id<"productVariants">>(), eligibleHoldsByLine: new Map(),
    expiredLotMessage: "Lot expired (translated)",
  });

  it("accepts an overage inside the tolerance, refuses a larger one and requires a rejection code", () => {
    expect(buildOrderReceiptLines(detail, inputs("13")).lineInputs).toEqual([{ orderLineId: "ol_1", accepted: 13 }]);
    const over = buildOrderReceiptLines(detail, inputs("15"));
    expect(over.errors.ol_1?.accepted).toBe("At most 13 (12 due + 1 tolerance). Hold the excess.");
    expect(over.firstInvalidId).toBe("po-acc-ol_1");
    expect(buildOrderReceiptLines(detail, inputs("2", "1")).errors.ol_1?.rejectReasonCode).toBe("Choose why Sunscreen was rejected.");
    expect(buildOrderReceiptLines(detail, inputs("2", "1", "damaged")).lineInputs)
      .toEqual([{ orderLineId: "ol_1", accepted: 2, rejected: 1, rejectReasonCode: "damaged" }]);
    expect(overReceiptErrors([{ orderLineId: "ol_1", due: 12, allowance: 1 }]).errors.ol_1?.accepted).toContain("12 due + 1 tolerance");
  });

  it("blocks a tracked line whose lot is dated before today, with the translated message; today’s lot is still good", () => {
    const tracked = (date: string) => ({
      ...inputs("2"), lotCodeByKey: { ol_1: "L-1" }, lotExpiryByKey: { ol_1: date }, trackedVariantIds: new Set(["variant_1" as Id<"productVariants">]),
    });
    const yesterday = buildOrderReceiptLines(detail, tracked(resortTodayIso(Date.now() - DAY)));
    expect(yesterday.errors.ol_1?.lotExpiry).toBe("Lot expired (translated)");
    expect(yesterday.firstInvalidId).toBe("po-lot-exp-ol_1");
    expect(yesterday.lineInputs).toEqual([]);
    expect(buildOrderReceiptLines(detail, tracked(resortTodayIso())).errors.ol_1).toBeUndefined();
    expect(buildOrderReceiptLines(detail, tracked(resortTodayIso(Date.now() + 40 * DAY))).errors.ol_1).toBeUndefined();
  });

  it("reads the line a lot-date refusal names", () => {
    const refusal = (data: Record<string, unknown>) => Object.assign(new Error("refused"), { data });
    expect(expiredLotRefusal(refusal({ code: "LOT_ALREADY_EXPIRED", orderLineId: "ol_1" }))).toEqual({ orderLineId: "ol_1" });
    expect(expiredLotRefusal(refusal({ code: "LOT_ALREADY_EXPIRED", variantId: "variant_1" }))).toEqual({ variantId: "variant_1" });
    expect(expiredLotRefusal(refusal({ code: "OVER_RECEIPT" }))).toBeNull();
    expect(expiredLotRefusal(new Error("network"))).toBeNull();
  });
});

describe("receiving sheets and queue", () => {
  let root: Root;
  const intl = (messages: typeof english) => ({ locale: "en", messages, timeZone: "Asia/Bangkok" }) as unknown as ComponentProps<typeof IntlProvider>;
  const render = (node: ReactNode, messages = english) =>
    act(async () => root.render(createElement(IntlProvider, intl(messages), createElement(ConfirmProvider, null, node))));

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    mockConvex.query.mockReset().mockImplementation(() => undefined);
    mockConvex.paginated.mockReset().mockImplementation(() => ({ results: [], status: "Exhausted", loadMore: vi.fn() }));
    mockConvex.mutations.clear();
    mockBranch.others = [];
    root = createRoot(document.body.appendChild(document.createElement("div")));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("shows an empty correction field and routes damaged goods to the return flow", async () => {
    const onSwitchToReturn = vi.fn();
    await render(createElement(CorrectReceiptLineSheet, { branchId: "branch_1" as Id<"branches">, line, onClose: vi.fn(), onDone: vi.fn(), onSwitchToReturn }));
    const qty = document.querySelector<HTMLInputElement>("#gr-corr-qty")!;
    expect(qty.value).toBe("");
    expect(qty.placeholder).toBe("0");
    expect(text()).toContain("Units to remove (max 5)");
    expect(button(/Damaged unit found/)).toBeUndefined();
    await act(async () => button("Return them to the supplier instead")!.click());
    expect(onSwitchToReturn).toHaveBeenCalledOnce();
  });

  it("requires a return outcome and hands it to the caller", async () => {
    const submit = mutation(api.commerce.purchasing.supplierReturn).mockResolvedValue({ id: "adj_1" });
    const onDone = vi.fn();
    await render(createElement(ReturnToSupplierSheet, { branchId: "branch_1" as Id<"branches">, line, onClose: vi.fn(), onDone }));
    await act(async () => {
      setInputValue(document.querySelector<HTMLInputElement>("#ret-qty")!, "2");
      setInputValue(document.querySelector<HTMLInputElement>("#ret-reason")!, "Damaged goods");
    });
    const form = document.querySelector("form")!;
    await act(async () => form.requestSubmit());
    expect(text()).toContain("Choose what the supplier will do.");
    expect(submit).not.toHaveBeenCalled();
    await act(async () => document.querySelector<HTMLInputElement>("#ret-outcome-replacement_expected")!.click());
    await act(async () => form.requestSubmit());
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ quantity: 2, outcome: "replacement_expected", reason: "Damaged goods" }));
    expect(onDone).toHaveBeenCalledWith({ adjustmentId: "adj_1", outcome: "replacement_expected", quantity: 2 });
  });

  it("shows unresolved units, supplier, age and the own-order acceptance path, and filters by receipt reference", async () => {
    const now = Date.now();
    const base = {
      _creationTime: 1, branchId: "branch_1" as Id<"branches">, receiptId: "receipt_1" as Id<"supplierReceipts">,
      variantId: "variant_1" as Id<"productVariants">, item: { productName: "Sunscreen", variantLabel: "50 ml" }, revision: 2,
    };
    const rows: HeldGoodsRow[] = [
      {
        ...base, _id: "hold_1" as Id<"purchaseHolds">, status: "open", receiptReference: "GR-261128-AAAAA",
        orderId: "order_1" as Id<"purchaseOrders">, orderReference: "PO-261128-BBBBB", quantity: 10, acceptedQuantity: 4,
        reason: "Substitute pack", createdAt: now - 5 * DAY, supplierName: "Coastal Supply", unresolved: 6,
        acceptPath: { kind: "own_order", orderId: "order_1" as Id<"purchaseOrders">, orderReference: "PO-261128-BBBBB", status: "partially_received", orderLineId: "ol_1" as Id<"purchaseOrderLines">, due: 4, selfReceiptBlocked: false },
      },
      {
        ...base, _id: "hold_2" as Id<"purchaseHolds">, status: "declined", receiptReference: "GR-261128-CCCCC", quantity: 2,
        acceptedQuantity: 0, reason: "Not ordered", createdAt: now - DAY, resolution: "Sent back", unresolved: 0, acceptPath: null,
        handoff: { carrier: "Kerry Express", returnReference: "RMA-881" },
      },
    ];
    mockConvex.paginated.mockImplementation(() => ({ results: rows, status: "Exhausted", loadMore: vi.fn() }));
    await render(createElement(HeldGoodsPanel, {
      branch: { id: "branch_1" as Id<"branches">, name: "Koh Samui" }, access: { buyer: true, receiver: true, directOrder: true, policy: { separateReceiving: false } }, status: "open",
      onStatusChange: vi.fn(), detailHref: (path: string) => unsafeHref(`/admin/stock/purchasing/${path}`), onCreateLinkedOrder: vi.fn(), onNotice: vi.fn(),
    }));
    expect(text()).toContain("6 unresolved");
    expect(text()).toContain("Coastal Supply");
    expect(text()).not.toContain("0800");
    expect(text()).toContain("Held 5 d");
    expect(button("Accept")?.getAttribute("aria-label")).toBe("Accept Sunscreen · 50 ml");
    // An open hold that its own order can absorb does not push the buyer to a linked order.
    expect(button("Accept extra")).toBeUndefined();
    expect(button("Create linked order")).toBeUndefined();
    expect(text()).toContain("Return ref RMA-881");
    expect(text()).toContain("Awaiting pickup");
    expect(button("Record pickup")).toBeDefined();

    await act(async () => setInputValue(document.querySelector<HTMLInputElement>("#hold-receipt-ref")!, " GR-261128-CCCCC "));
    await act(async () => document.querySelector<HTMLFormElement>('form[aria-label="Find held goods"]')!.requestSubmit());
    expect(mockConvex.paginated).toHaveBeenLastCalledWith(
      getFunctionName(api.commerce.purchasing.holds),
      expect.objectContaining({ branchId: "branch_1", status: "open", receiptReference: "GR-261128-CCCCC" }),
    );
  });

  it("accepts a hold onto its own order with the reviewed revision", async () => {
    const accept = mutation(api.commerce.purchasing.acceptHeldGoods).mockResolvedValue({ id: "receipt_2", reference: "GR-261128-DDDDD" });
    mockConvex.query.mockImplementation((name) => (name === getFunctionName(api.commerce.stockExpansion.trackedItems) ? [] : undefined));
    const row = {
      _id: "hold_1" as Id<"purchaseHolds">, _creationTime: 1, branchId: "branch_1" as Id<"branches">, status: "open" as const,
      receiptId: "receipt_1" as Id<"supplierReceipts">, receiptReference: "GR-1", orderId: "order_1" as Id<"purchaseOrders">, orderReference: "PO-1",
      variantId: "variant_1" as Id<"productVariants">, item: { productName: "Sunscreen", variantLabel: "50 ml" }, quantity: 10, acceptedQuantity: 4,
      reason: "Extra", createdAt: Date.now(), revision: 3, unresolved: 6,
      acceptPath: { kind: "own_order" as const, orderId: "order_1" as Id<"purchaseOrders">, orderReference: "PO-1", status: "ordered" as const, orderLineId: "ol_1" as Id<"purchaseOrderLines">, due: 4, selfReceiptBlocked: false },
    };
    const sameReceipt = { ...row, _id: "hold_2", variantId: "variant_2", item: { productName: "Body wash", variantLabel: "200 ml" }, acceptPath: null };
    mockConvex.paginated.mockImplementation(() => ({ results: [row, sameReceipt], status: "Exhausted", loadMore: vi.fn() }));
    const onNotice = vi.fn();
    await render(createElement(HeldGoodsPanel, {
      branch: { id: "branch_1" as Id<"branches">, name: "Koh Samui" }, access: { buyer: true, receiver: true, directOrder: false, policy: { separateReceiving: false } }, status: "open",
      onStatusChange: vi.fn(), detailHref: (path: string) => unsafeHref(path), onCreateLinkedOrder: vi.fn(), onNotice,
    }));
    const receiptLinks = [...document.querySelectorAll("a")].filter(link => link.textContent?.trim() === "GR-1");
    expect(receiptLinks).toHaveLength(1);
    expect(receiptLinks[0].closest("li")?.textContent).toContain("Body wash");
    await act(async () => button("Accept")!.click());
    expect(document.querySelector<HTMLInputElement>("#hold-acc-qty")!.value).toBe("4");
    await act(async () => button("Accept 4 units")!.click());
    expect(accept).toHaveBeenCalledWith(expect.objectContaining({ holdId: "hold_1", expectedRevision: 3, quantity: 4 }));
    expect(onNotice).toHaveBeenCalledWith("4 units accepted into stock on GR-261128-DDDDD.");
  });

  it("warns about the lot date while accepting held goods, blocks a past date and shows the server refusal in Thai", async () => {
    const accept = mutation(api.commerce.purchasing.acceptHeldGoods)
      .mockRejectedValue(Object.assign(new Error("refused"), { data: { code: "LOT_ALREADY_EXPIRED", message: "This lot has already expired. Check the date on the box.", orderLineId: "ol_1" } }));
    mockConvex.query.mockImplementation((name) => (name === getFunctionName(api.commerce.stockExpansion.trackedItems) ? ["variant_1"] : undefined));
    const row = {
      _id: "hold_1" as Id<"purchaseHolds">, _creationTime: 1, branchId: "branch_1" as Id<"branches">, status: "open" as const,
      receiptId: "receipt_1" as Id<"supplierReceipts">, receiptReference: "GR-1", orderId: "order_1" as Id<"purchaseOrders">, orderReference: "PO-1",
      variantId: "variant_1" as Id<"productVariants">, item: { productName: "Sunscreen", variantLabel: "50 ml" }, quantity: 10, acceptedQuantity: 4,
      reason: "Extra", createdAt: Date.now(), revision: 3, unresolved: 6,
      acceptPath: { kind: "own_order" as const, orderId: "order_1" as Id<"purchaseOrders">, orderReference: "PO-1", status: "ordered" as const, orderLineId: "ol_1" as Id<"purchaseOrderLines">, due: 4, selfReceiptBlocked: false },
    };
    mockConvex.paginated.mockImplementation(() => ({ results: [row], status: "Exhausted", loadMore: vi.fn() }));
    await render(createElement(HeldGoodsPanel, {
      branch: { id: "branch_1" as Id<"branches">, name: "Koh Samui" }, access: { buyer: true, receiver: true, directOrder: false, policy: { separateReceiving: false } }, status: "open",
      onStatusChange: vi.fn(), detailHref: (path: string) => unsafeHref(path), onCreateLinkedOrder: vi.fn(), onNotice: vi.fn(),
    }), thai);
    await act(async () => button(thai.Commerce.stock.purchasing.held.accept)!.click());
    // An expiry date can be years away, so the calendar has its year list.
    expect(document.querySelector("#hold-acc-lot-exp")?.getAttribute("data-year-list")).toBe("true");
    await act(async () => setInputValue(document.querySelector<HTMLInputElement>("#hold-acc-lot")!, "L-1"));
    await act(async () => setInputValue(document.querySelector<HTMLInputElement>("#hold-acc-lot-exp")!, resortTodayIso()));
    expect(text()).toContain("ล็อตนี้จะหมดอายุวันนี้");
    expect(text()).not.toContain(thai.Commerce.stock.lots.receiving.alreadyExpired);
    await act(async () => setInputValue(document.querySelector<HTMLInputElement>("#hold-acc-lot-exp")!, resortTodayIso(Date.now() - DAY)));
    expect(text()).toContain(thai.Commerce.stock.lots.receiving.alreadyExpired);
    await act(async () => button("รับไว้ 4 หน่วย")!.click());
    expect(accept).not.toHaveBeenCalled();

    await act(async () => setInputValue(document.querySelector<HTMLInputElement>("#hold-acc-lot-exp")!, resortTodayIso(Date.now() + 12 * DAY)));
    expect(text()).toContain("ล็อตนี้จะหมดอายุในอีก 12 วัน");
    await act(async () => button("รับไว้ 4 หน่วย")!.click());
    expect(accept).toHaveBeenCalledTimes(1);
    expect(text()).toContain(thai.Commerce.stock.lots.receiving.alreadyExpired);
    expect(text()).not.toContain("This lot has already expired.");
  });

  it.each([
    [{ remaining: 2 }, true],
    [{ remaining: 0 }, false],
    [{ remaining: 2, activeReference: "PO-261128-RRRRR", activeOrderId: "order_r" }, false],
  ])("offers a replacement order only for the authoritative remaining quantity (%o)", async (replacement, offered) => {
    mockConvex.query.mockImplementation((name) => name === getFunctionName(api.commerce.purchasing.receipt) ? {
      receipt: {
        _id: "receipt_1", _creationTime: 1, branchId: "branch_1", reference: "GR-1", kind: "order", orderId: "order_1", supplierId: "supplier_1",
        supplier: { name: "Coastal Supply" }, lineCount: 1, acceptedUnits: 5, rejectedUnits: 0, heldUnits: 0, actorLabel: "Dan", createdAt: 1, revision: 1,
      },
      lines: [line], holds: [],
      permissions: { requester: true, approver: true, buyer: true, receiver: true, lead: true, directOrder: true, directReceipt: true },
    } : undefined);
    mockConvex.paginated.mockImplementation((name) => ({
      results: name === getFunctionName(api.commerce.purchasing.receiptAdjustments) ? [{
        _id: "adj_1", _creationTime: 1, kind: "supplier_return", branchId: "branch_1", receiptId: "receipt_1", receiptLineId: "line_1",
        variantId: "variant_1", item: { productName: "Sunscreen", variantLabel: "50 ml" }, quantity: 5, reversedQuantity: 0, reason: "Wrong",
        returnOutcome: "replacement_expected", movementId: "m_1", actorLabel: "Dan", createdAt: 1, replacement,
      }] : [],
      status: "Exhausted", loadMore: vi.fn(),
    }));
    await render(createElement(SupplierReceiptDetailView, { receiptId: "receipt_1" }));
    expect(Boolean(button("Replacement order"))).toBe(offered);
    if ("activeReference" in replacement) expect(text()).toContain("Replacement PO-261128-RRRRR open");
    if (offered) {
      await act(async () => button("Replacement order")!.click());
      expect(text()).toContain("Create purchase order · Koh Samui");
      expect([...document.querySelectorAll<HTMLInputElement>("input")].some((input) => input.value === "2")).toBe(true);
      expect([...document.querySelectorAll<HTMLInputElement>("input")].some((input) => input.value === "5")).toBe(false);
    }
  });

  it("opens the prefilled linked replacement order after a 'Replacement expected' return", async () => {
    const submit = mutation(api.commerce.purchasing.supplierReturn).mockResolvedValue({ id: "adj_9", reference: "GR-1" });
    mockConvex.query.mockImplementation((name) => name === getFunctionName(api.commerce.purchasing.receipt) ? {
      receipt: {
        _id: "receipt_1", _creationTime: 1, branchId: "branch_1", reference: "GR-261128-AAAAA", kind: "order", orderId: "order_1",
        orderReference: "PO-1", supplierId: "supplier_1", supplier: { name: "Coastal Supply" }, lineCount: 1, acceptedUnits: 5,
        rejectedUnits: 0, heldUnits: 0, actorLabel: "Dan", createdAt: 1, revision: 1,
      },
      lines: [line], holds: [],
      permissions: { requester: true, approver: true, buyer: true, receiver: true, lead: true, directOrder: true, directReceipt: true },
    } : undefined);
    await render(createElement(SupplierReceiptDetailView, { receiptId: "receipt_1" }));
    const returnAction = button("Return")!;
    await act(async () => returnAction.click());
    await act(async () => button("Cancel")!.click());
    await vi.waitFor(() => expect(document.activeElement).toBe(returnAction));
    await act(async () => returnAction.click());
    await act(async () => {
      setInputValue(document.querySelector<HTMLInputElement>("#ret-qty")!, "2");
      setInputValue(document.querySelector<HTMLInputElement>("#ret-reason")!, "Wrong item supplied");
    });
    await act(async () => document.querySelector<HTMLInputElement>("#ret-outcome-replacement_expected")!.click());
    await act(async () => button("Post supplier return")!.click());
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ outcome: "replacement_expected", quantity: 2 }));
    // The linked replacement order sheet opens with the returned item and quantity.
    expect(text()).toContain("Create purchase order · Koh Samui");
    expect(text()).toContain("Sunscreen");
    expect([...document.querySelectorAll<HTMLInputElement>("input")].some((input) => input.value === "2")).toBe(true);
  });

  /** `onward`: by item, what of it is already on a transfer from this delivery, or that it is archived. */
  const delivery = (lines: unknown[], access: Record<string, boolean>, onward: Record<string, { sent?: number; active?: boolean }> = {}) => {
    mockConvex.query.mockImplementation((name, args) => name === getFunctionName(api.commerce.stockExpansion.onwardFromReceipt)
      ? (args as { variantIds: string[] }).variantIds.map((variantId) => ({ variantId, sent: 0, active: true, ...onward[variantId] }))
      : name === getFunctionName(api.commerce.purchasing.receipt) ? {
      receipt: { _id: "receipt_1", _creationTime: 1, branchId: "branch_1", reference: "GR-1", kind: "direct", lineCount: lines.length, acceptedUnits: 5, rejectedUnits: 0, heldUnits: 0, actorLabel: "Dan", createdAt: 1, revision: 1 },
      lines, holds: [], permissions: { requester: false, approver: false, buyer: false, receiver: true, lead: false, directOrder: false, directReceipt: true },
    } : name === getFunctionName(api.commerce.stock.access) ? { read: true, ...access } : undefined);
  };

  it("sends what was delivered on to another branch without typing it again", async () => {
    mockBranch.others = [{ id: "branch_2" as Id<"branches">, name: "Lamai", state: "active" }];
    // Two lines of one item, one of them partly returned, and one line with nothing left.
    delivery([
      { ...line, eligible: 3 }, { ...line, _id: "line_2", eligible: 2 },
      { ...line, _id: "line_3", variantId: "variant_2", item: { productName: "Body wash", variantLabel: "200 ml" }, eligible: 0 },
    ], { requester: true, buyer: true });
    await render(createElement(SupplierReceiptDetailView, { receiptId: "receipt_1" }));
    await act(async () => button("Send to another branch")!.click());
    expect(text()).toContain("Sending from Koh Samui");
    const quantities = [...document.querySelectorAll<HTMLInputElement>('[id^="transfer-line-qty-"]')].map((input) => [input.id, input.value]);
    expect(quantities).toEqual([["transfer-line-qty-variant_1", "5"]]);
    expect(text()).not.toContain("One transfer takes");
  });

  it("names the items one transfer can't take", async () => {
    mockBranch.others = [{ id: "branch_2" as Id<"branches">, name: "Lamai", state: "active" }];
    delivery(Array.from({ length: 13 }, (_, i) => ({ ...line, _id: `line_${i}`, variantId: `variant_${i}`, item: { productName: `Item ${i}`, variantLabel: "one" } })), { requester: true });
    await render(createElement(SupplierReceiptDetailView, { receiptId: "receipt_1" }));
    await act(async () => button("Send to another branch")!.click());
    expect(document.querySelectorAll('[id^="transfer-line-qty-"]')).toHaveLength(12);
    expect(text()).toContain("One transfer takes 12 items. Not in this one: Item 12 · one.");
  });

  const items = [
    { ...line, eligible: 5 },
    { ...line, _id: "line_2", variantId: "variant_2", eligible: 4, item: { productName: "Body wash", variantLabel: "200 ml" } },
    { ...line, _id: "line_3", variantId: "variant_3", eligible: 2, item: { productName: "Lip balm", variantLabel: "4 g" } },
  ];
  const filled = () => [...document.querySelectorAll<HTMLInputElement>('[id^="transfer-line-qty-"]')].map((input) => [input.id, input.value]);

  it("fills a second transfer with what is left, and names an archived item instead of failing on it", async () => {
    mockBranch.others = [{ id: "branch_2" as Id<"branches">, name: "Lamai", state: "active" }];
    delivery(items, { requester: true }, { variant_1: { sent: 3 }, variant_2: { sent: 4 }, variant_3: { active: false } });
    await render(createElement(SupplierReceiptDetailView, { receiptId: "receipt_1" }));
    expect(text()).toContain("7 units from this delivery are already on a transfer.");
    await act(async () => button("Send to another branch")!.click());
    expect(filled()).toEqual([["transfer-line-qty-variant_1", "2"]]);
    expect(text()).toContain("Archived, so not in this transfer: Lip balm · 4 g.");
    const create = mutation(api.commerce.stockExpansion.createTransfer).mockResolvedValue("transfer_1");
    await act(async () => document.querySelector("form")!.requestSubmit());
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ fromReceiptId: "receipt_1", lines: [{ variantId: "variant_1", quantity: 2 }] }));
  });

  it("offers no transfer once everything is on one", async () => {
    mockBranch.others = [{ id: "branch_2" as Id<"branches">, name: "Lamai", state: "active" }];
    delivery([line], { requester: true }, { [line.variantId]: { sent: line.eligible } });
    await render(createElement(SupplierReceiptDetailView, { receiptId: "receipt_1" }));
    expect(button("Send to another branch")).toBeUndefined();
    expect(text()).toContain("already on a transfer.");
  });

  it.each([[{ requester: false }, 1], [{ requester: true }, 0]])("offers no transfer without the role or a second branch (%o, %i)", async (access, others) => {
    mockBranch.others = others ? [{ id: "branch_2" as Id<"branches">, name: "Lamai", state: "active" }] : [];
    delivery([line], access);
    await render(createElement(SupplierReceiptDetailView, { receiptId: "receipt_1" }));
    expect(button("Send to another branch")).toBeUndefined();
  });

  it.each([
    [{ buyer: true, lead: false }, true, 2],
    [{ buyer: false, lead: false }, false, 0],
    [{ buyer: false, lead: false }, false, null],
  ])("shows authorized cost and reads live remaining units (%o)", async (roles, sees, dueUnits) => {
    const permissions = { requester: false, approver: false, receiver: true, directOrder: false, directReceipt: false, ...roles };
    const uncosted: Partial<typeof line> = { ...line };
    delete uncosted.unitCost;
    mockConvex.query.mockImplementation((name) => name === getFunctionName(api.commerce.purchasing.receipt) ? {
      receipt: {
        _id: "receipt_1", _creationTime: 1, branchId: "branch_1", reference: "GR-261128-AAAAA", kind: "order", orderId: "order_1",
        orderReference: "PO-1", lineCount: 1, acceptedUnits: 5, rejectedUnits: 1, heldUnits: 0, actorLabel: "Dan", createdAt: 1, revision: 1,
        ...(sees ? { invoiceTotal: 26_000, acceptedValue: 25_000 } : {}),
      },
      lines: [sees ? line : uncosted], holds: [], permissions, sourceOrderDueUnits: dueUnits,
    } : undefined);
    await render(createElement(SupplierReceiptDetailView, { receiptId: "receipt_1" }));
    expect(text().includes("Unit cost")).toBe(sees);
    expect(text().includes("Receipt total")).toBe(sees);
    expect(text().includes("Invoice differs from the order price")).toBe(sees);
    expect(text()).toContain("Rejected: Damaged · Crushed");
    expect(document.querySelector('[aria-label="Receipt quantities"]')?.textContent).toBe(`Accepted5Rejected1Order due now${dueUnits ?? "Unavailable"}`);
    expect(button("Receive missing units")).toBeDefined();
    expect(mockConvex.query).not.toHaveBeenCalledWith(getFunctionName(api.commerce.purchasing.order), expect.anything());
    const movement = [...document.querySelectorAll("a")].find(link => link.textContent?.trim() === "Stock movement");
    expect(new URL(movement?.getAttribute("href") ?? "", "https://stock.local").searchParams.get("movementId")).toBe("movement_1");
  });
});
