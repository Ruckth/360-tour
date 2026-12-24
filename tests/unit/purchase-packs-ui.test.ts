// @vitest-environment happy-dom
import { IntlProvider } from "use-intl";
import commerce from "../../messages/commerce/en.json";
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { PackQuantityField } from "@/components/stock/PackQuantityField";
import { ProductEditorSheet } from "@/components/stock/ProductEditorSheet";
import { PurchaseOrderPrintDialog } from "@/components/stock/PurchaseOrderPrintView";
import { PurchaseRequestDetailView } from "@/components/stock/PurchaseRequestDetailView";
import type { PackLine, PackText } from "@/components/stock/purchase-pack";
import { ReceiveDeliverySheet } from "@/components/stock/ReceiveDeliverySheet";
import { ReturnToSupplierSheet } from "@/components/stock/SupplierReceiptAdjustmentSheets";
import { preloadStockSheets } from "../support/preload-stock-sheets";

preloadStockSheets();

// Purchase packs: what buyers, approvers and receivers see and type.
const mockConvex = vi.hoisted(() => ({
  query: vi.fn<(name: string, args: unknown) => unknown>(() => undefined),
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
}));

// These tests press a sheet's button the moment it opens; the double-tap guard has its own tests.
vi.mock("@/components/stock/use-opening-guard", () => ({ useOpeningGuard: () => () => false }));
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: (ref: FunctionReference<"query">, args: unknown) => Promise.resolve(mockConvex.query(getFunctionName(ref), args)) }),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => (args === "skip" ? undefined : mockConvex.query(getFunctionName(ref), args)),
  useQueries: (requests: Record<string, { query: FunctionReference<"query">; args: unknown }>) =>
    Object.fromEntries(Object.entries(requests).map(([key, { query, args }]) => [key, mockConvex.query(getFunctionName(query), args)])),
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
  useMutation: (ref: FunctionReference<"mutation">) => mutation(ref),
}));
vi.mock("@/platform/navigation", () => ({
  useSelectedLayoutSegment: () => "purchasing",
  usePathname: () => "/admin/stock/purchasing",
  useSearchParams: () => new URLSearchParams(),
  usePageSearchParams: () => new URLSearchParams(),
  useSettledEntry: () => 0,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), latestLocation: () => ({ pathname: "/admin/stock/purchasing", search: "" }) }),
}));
vi.mock("@/components/admin/branch/branch-context", () => {
  const current = { id: "branch_1", key: "samui", name: "Koh Samui", slug: "koh-samui", state: "active" };
  return { useAdminBranch: () => ({ current, branches: [current], select: vi.fn() }) };
});

function mutation(ref: FunctionReference<"mutation">) {
  const name = getFunctionName(ref);
  let fn = mockConvex.mutations.get(name);
  if (!fn) {
    fn = vi.fn();
    mockConvex.mutations.set(name, fn);
  }
  return fn;
}

function type(input: HTMLInputElement | null, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input?.dispatchEvent(new Event("input", { bubbles: true }));
  input?.dispatchEvent(new Event("change", { bubbles: true }));
}
const input = (selector: string) => document.querySelector<HTMLInputElement>(selector);
const text = () => document.body.textContent ?? "";
const submit = () => act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });

const pack = { label: "Bottle", size: 500 };
const item = { productName: "Massage Oil", variantLabel: "Standard", stockUnit: "ml" };
const intl = { locale: "en", messages: commerce, children: null } satisfies import("react").ComponentProps<typeof IntlProvider>;

describe("purchase pack screens", () => {
  let root: Root;
  const render = (node: ReactNode) =>
    act(async () => root.render(createElement(IntlProvider, intl, createElement(ConfirmProvider, null, node))));

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    mockConvex.query.mockReset().mockImplementation(() => undefined);
    mockConvex.mutations.clear();
    root = createRoot(document.body.appendChild(document.createElement("div")));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("types packs like the display format, names both inputs and flags a total above the limit", async () => {
    function Harness({ line }: { line: PackLine }) {
      const [value, setValue] = useState<PackText>({ quantityText: "" });
      return createElement(PackQuantityField, { id: "qty", label: "Quantity", line, value, max: 1500, onChange: patch => setValue(v => ({ ...v, ...patch })) });
    }
    await render(createElement(Harness, { line: { pack, stockUnit: "ml" } }));
    expect(document.querySelector("legend")?.textContent).toBe("Quantity");
    expect(input("#qty")?.getAttribute("aria-label")).toBe("Bottle, 500 ml each");
    expect(input("#qty-loose")?.getAttribute("aria-label")).toBe("Loose ml");
    expect(input("#qty")?.getAttribute("aria-describedby")).toBe("qty-total");
    expect(document.getElementById("qty-total")?.textContent).toBe("1 × Bottle = 500 ml");
    await act(async () => { type(input("#qty"), "3"); type(input("#qty-loose"), "50"); });
    expect(document.getElementById("qty-total")?.textContent).toBe("1 × Bottle = 500 ml · Total 1,550 ml · more than the 1,500 ml allowed");
    expect(document.getElementById("qty-total")?.className).toContain("text-destructive");

    // Plain items keep one labelled base-unit field.
    await render(createElement(Harness, { line: {} }));
    expect(document.querySelector("legend")).toBeNull();
    expect(document.querySelector('label[for="qty"]')?.textContent).toBe("Quantity");
    expect(input("#qty-loose")).toBeNull();
  });

  it("names a box after its item when it is given one", async () => {
    const field = (line: PackLine) => createElement(PackQuantityField, {
      id: "qty", label: "Accepted quantity", name: "Massage Oil · Standard", sayName: true, line, value: { quantityText: "" }, onChange: () => {},
    });
    await render(field({}));
    expect(input("#qty")?.labels?.[0]?.textContent).toBe("Accepted quantity: Massage Oil · Standard");
    await render(field({ pack, stockUnit: "ml" }));
    expect(input("#qty")?.getAttribute("aria-label")).toBe("Massage Oil · Standard: Bottle, 500 ml each");
    expect(input("#qty-loose")?.getAttribute("aria-label")).toBe("Massage Oil · Standard: Loose ml");
  });

  it("lets an approver approve whole packs and shows what the last price priced", async () => {
    const approve = mutation(api.commerce.purchasing.approvePurchaseRequest).mockResolvedValue({ id: "req_1" });
    mockConvex.query.mockImplementation((name) => name === getFunctionName(api.commerce.purchasing.request) ? {
      request: { _id: "req_1", branchId: "branch_1", status: "awaiting_approval", revision: 1, reference: "PR-0001", requesterLabel: "Requester", updatedAt: Date.now() },
      permissions: { approver: true },
      orders: [],
      lines: [{
        _id: "line_1", quantity: 1500, approvedQuantity: 0, committedQuantity: 0, available: 0, pack, item,
        context: { onHand: 1200, onOrder: 0, otherDemand: 0, lastUnitCost: 45_000, lastPack: pack },
      }],
    } : undefined);
    await render(createElement(PurchaseRequestDetailView, { requestId: "req_1" }));
    expect(text()).toContain("3 × Bottle (1,500 ml)");
    await act(async () => [...document.querySelectorAll("button")].find((button) => button.textContent === "Approve")!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Requested: 3 × Bottle (1,500 ml)");
    expect([...dialog.querySelectorAll("dd")].map((value) => value.textContent)).toEqual(["1,200 ml", "0 ml", "0 ml", "฿450 per Bottle (1 × Bottle = 500 ml)"]);
    expect(input("#appr-qty-line_1")?.value).toBe("3");
    await act(async () => type(input("#appr-qty-line_1"), "2"));
    await submit();
    expect(approve).toHaveBeenCalledWith(expect.objectContaining({ lines: [{ lineId: "line_1", approvedQuantity: 1000 }] }));
  });

  it("previews the base-unit total and names the excess in packs before a receipt posts", async () => {
    mockConvex.query.mockImplementation((name) => name === getFunctionName(api.commerce.purchasing.order) ? {
      order: { _id: "po_1", supplier: { name: "Supply" }, reference: "PO-1", status: "ordered", issuedRevision: 1, revision: 1, dueUnits: 1500 },
      lines: [{ _id: "line", variantId: "oil", ordered: 1500, accepted: 0, cancelled: 0, due: 1500, pack, item }],
      holds: [], acceptableHolds: [], overReceiptTolerancePct: 0, permissions: { receiver: true },
    } : undefined);
    await render(createElement(ReceiveDeliverySheet, {
      branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", initialOrderId: "po_1" as Id<"purchaseOrders">,
      allowDirectReceipt: true, onClose: vi.fn(), onPosted: vi.fn(),
    }));
    expect(text()).toContain("1,500 ml still due.");
    // Opening lands on the sheet itself: a first scan must not be typed into a field.
    expect(document.activeElement).toBe(document.querySelector('[role="dialog"]'));
    // Opened from the order, it starts at what is due.
    expect([input("#po-acc-line")?.value, input("#po-acc-line-loose")?.value]).toEqual(["3", ""]);
    expect(text()).toContain("Receive 1,500 ml");
    await act(async () => { type(input("#po-acc-line"), "3"); type(input("#po-acc-line-loose"), "50"); });
    expect(document.getElementById("po-acc-line-total")?.textContent).toBe("1 × Bottle = 500 ml · Total 1,550 ml");
    expect(text()).toContain("Only 3 × Bottle (1,500 ml) still due. Hold the excess for the buyer below.");
    expect(text()).toContain("Receive 1,550 ml");
    await submit();
    expect(document.getElementById("po-acc-line-err")?.textContent).toBe("At most 3 × Bottle (1,500 ml) still due on this line. Hold the excess.");
    expect(input("#po-acc-line-loose")?.getAttribute("aria-invalid")).toBe("true");
  });

  it("returns whole packs plus loose units to the supplier", async () => {
    const submitReturn = mutation(api.commerce.purchasing.supplierReturn).mockResolvedValue({ id: "adj_1" });
    const line = {
      _id: "rl_1" as Id<"supplierReceiptLines">, _creationTime: 1, receiptId: "receipt_1" as Id<"supplierReceipts">,
      branchId: "branch_1" as Id<"branches">, variantId: "oil" as Id<"productVariants">, item, pack,
      accepted: 1500, rejected: 0, corrected: 0, returned: 0, eligible: 1500,
    };
    await render(createElement(ReturnToSupplierSheet, { branchId: "branch_1" as Id<"branches">, line, onClose: vi.fn(), onDone: vi.fn() }));
    expect(text()).toContain("Up to 3 × Bottle (1,500 ml) eligible.");
    expect(document.querySelector("legend")?.textContent).toBe("Quantity leaving stock (max 1,500 ml)");
    await act(async () => {
      type(input("#ret-qty"), "1");
      type(input("#ret-qty-loose"), "20");
      type(input("#ret-reason"), "Leaking caps");
    });
    await act(async () => input("#ret-outcome-credit_expected")!.click());
    await submit();
    expect(submitReturn).toHaveBeenCalledWith(expect.objectContaining({ quantity: 520 }));
  });

  it("prints prices per pack and leaves the quantity total blank across different units", async () => {
    await render(createElement(PurchaseOrderPrintDialog, {
      open: true, onOpenChange: vi.fn(), order: {
        reference: "PO-1", revision: 2, branchName: "Koh Samui", supplier: { name: "Supply" },
        lines: [
          { variantId: "oil" as Id<"productVariants">, pack, item, ordered: 2000, cancelled: 500, unitCost: 45_000 },
          { variantId: "robe" as Id<"productVariants">, item: { productName: "Robe", variantLabel: "M" }, ordered: 4, cancelled: 0, unitCost: 50_000 },
        ],
      },
    }));
    expect(text()).toContain("3 × Bottle (1,500 ml)(2,000 ml − 500 ml cancelled)");
    expect(text()).toContain("฿450 per Bottle");
    expect(text()).toContain("฿3,350");
    const totalRow = document.querySelector("tfoot tr")!;
    expect(totalRow.querySelectorAll("td")[1]?.textContent).toBe("");
  });

  it("sets the pack as one sentence with a live example and shows its error beside the fields", async () => {
    const save = mutation(api.commerce.stock.saveProduct);
    mockConvex.query.mockImplementation((name) => (name === getFunctionName(api.commerce.stock.listCategories) ? [] : undefined));
    await render(createElement(ProductEditorSheet, {
      branchId: "branch_1" as Id<"branches">, onClose: vi.fn(), onCloseAutoFocus: vi.fn(), onSaved: vi.fn(),
    }));
    const field = (prefix: string) => input(`[id^="${prefix}"]`);
    await act(async () => {
      type(input("#prod-name"), "Massage Oil");
      type(field("var-price-"), "250");
      type(field("var-unit-"), "ml");
      type(field("var-pack-label-"), "Bottle");
      type(field("var-pack-size-"), "500");
    });
    expect(text()).toContain("1 × Bottle = 500 ml, so ordering 3 × Bottle adds 1,500 ml to stock.");
    await act(async () => type(field("var-pack-size-"), "1"));
    await submit();
    expect(save).not.toHaveBeenCalled();
    expect(document.querySelector('[id^="var-pack-err-"]')?.textContent).toContain("A pack holds 2–1,000,000 whole stock units.");
    expect(field("var-pack-size-")?.getAttribute("aria-invalid")).toBe("true");
    expect(document.querySelector('[id^="var-err-"]')).toBeNull();
    await act(async () => type(field("var-pack-size-"), "500"));
    expect(document.querySelector('[id^="var-pack-err-"]')).toBeNull();
  });
});
