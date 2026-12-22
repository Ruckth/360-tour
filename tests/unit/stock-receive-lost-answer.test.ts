// @vitest-environment happy-dom
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { ReceiveDeliverySheet } from "@/components/stock/ReceiveDeliverySheet";
import commerce from "../../messages/commerce/en.json";

// A receipt whose answer is lost may have posted: the retry must be the same receipt, never a second one.
const mockConvex = vi.hoisted(() => ({
  query: vi.fn<(name: string, args: unknown) => unknown>(() => undefined),
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
}));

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

function mutation(ref: FunctionReference<"mutation">) {
  const name = getFunctionName(ref);
  let fn = mockConvex.mutations.get(name);
  if (!fn) {
    fn = vi.fn();
    mockConvex.mutations.set(name, fn);
  }
  return fn;
}

const warnings = commerce.Commerce.stock.balances.adjust;
const input = (selector: string) => document.querySelector<HTMLInputElement>(selector)!;
const text = () => document.body.textContent ?? "";
const submit = () => act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
const type = (selector: string, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input(selector), value);
  input(selector).dispatchEvent(new Event("input", { bubbles: true }));
});
const intl = { locale: "en", messages: commerce, children: null } satisfies import("react").ComponentProps<typeof IntlProvider>;

const item = { productName: "Massage Oil", variantLabel: "Standard", stockUnit: "ml" };
/** The order as the sheet sees it: `posted` once the first receipt reached the server. */
const order = (posted: boolean) => ({
  order: { _id: "po_1", supplier: { name: "Supply" }, reference: "PO-1", status: posted ? "received" : "ordered", issuedRevision: 1, revision: posted ? 2 : 1, dueUnits: posted ? 0 : 24 },
  lines: [{ _id: "line", variantId: "oil", ordered: 24, accepted: posted ? 24 : 0, cancelled: 0, due: posted ? 0 : 24, item }],
  holds: [], acceptableHolds: [], overReceiptTolerancePct: 0, permissions: { receiver: true },
});
const lost = () => new Error("Connection lost while action was in flight");

describe("a receipt whose answer was lost", () => {
  let root: Root;
  let posted: boolean;
  const onPosted = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    posted = false;
    onPosted.mockReset();
    mockConvex.mutations.clear();
    mockConvex.query.mockReset().mockImplementation((name) => name === getFunctionName(api.commerce.purchasing.order) ? order(posted)
      : name === getFunctionName(api.commerce.stockScan.find) ? [] : undefined);
    root = createRoot(document.body.appendChild(document.createElement("div")));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  const sheet = (props: Partial<import("react").ComponentProps<typeof ReceiveDeliverySheet>>) => createElement(IntlProvider, intl, createElement(ConfirmProvider, null,
    createElement(ReceiveDeliverySheet, {
      branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", allowDirectReceipt: true, onClose: vi.fn(), onPosted, ...props,
    })));
  const render = (node: import("react").ReactNode) => act(async () => root.render(node));

  const orderSheet = () => sheet({ initialOrderId: "po_1" as Id<"purchaseOrders"> });
  const directSheet = () => sheet({
    initialMode: "direct",
    initialLines: [{ variantId: "oil" as Id<"productVariants">, productName: "Massage Oil", variantLabel: "Standard", sku: "OIL", quantityText: "24", unitCostText: "" } as never],
  });

  const cases = [
    { name: "an order receipt", mount: orderSheet, quantity: "24 ml", post: () => mutation(api.commerce.purchasing.receivePurchaseOrder), ready: async () => {} },
    { name: "a direct receipt", mount: directSheet, quantity: "24 units", post: () => mutation(api.commerce.purchasing.receiveWithoutOrder), ready: () => type("#direct-recv-reason", "Market run") },
  ];

  for (const { name, mount, post, ready, quantity } of cases) {
    it(`is sent again as it was: ${name}`, async () => {
      const send = post().mockRejectedValueOnce(lost()).mockResolvedValue({ id: "rc_1" });
      await render(mount());
      await ready();
      await submit();
      expect(text()).toContain(warnings.unanswered);
      // The first one did post, and the order on screen now says so.
      posted = true;
      await render(mount());
      await submit();
      expect(send).toHaveBeenCalledTimes(2);
      expect(send.mock.calls[1]![0]).toEqual(send.mock.calls[0]![0]);
      expect(onPosted).toHaveBeenCalledWith("rc_1", { quantity });
    });

    it(`keeps its key when the entry is back as it was sent: ${name}`, async () => {
      const send = post().mockRejectedValue(lost());
      await render(mount());
      await ready();
      await submit();
      await type("#recv-del-ref", "88");
      await type("#recv-del-ref", "");
      await submit();
      expect(send.mock.calls[1]![0].operationKey).toBe(send.mock.calls[0]![0].operationKey);
    });

    it(`warns before an edited one goes as a new receipt: ${name}`, async () => {
      const send = post().mockRejectedValueOnce(lost()).mockResolvedValue({ id: "rc_2" });
      await render(mount());
      await ready();
      await submit();
      await type("#recv-del-ref", "DN-7");
      expect(text()).toContain(warnings.inDoubt);
      await submit();
      expect(send.mock.calls[1]![0].operationKey).not.toBe(send.mock.calls[0]![0].operationKey);
    });

    it(`takes a new key only once the server refused it: ${name}`, async () => {
      const send = post().mockRejectedValue(new ConvexError({ code: "INVALID_QUANTITY", message: "Check the quantity." }));
      await render(mount());
      await ready();
      await submit();
      expect(text()).toContain("Check the quantity.");
      expect(text()).not.toContain(warnings.unanswered);
      await submit();
      expect(send.mock.calls[1]![0].operationKey).not.toBe(send.mock.calls[0]![0].operationKey);
    });
  }

  // A scan is not an edit: whatever it typed is taken back, so the retry is still the same receipt.
  it("keeps the key of an unanswered receipt through a scan into a quantity", async () => {
    const send = mutation(api.commerce.purchasing.receivePurchaseOrder).mockRejectedValueOnce(lost()).mockResolvedValue({ id: "rc_1" });
    await render(orderSheet());
    await submit();
    let clock = 40_000;
    await act(async () => input("#po-acc-line").focus());
    for (const key of [..."8850000000017", "Enter"]) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      Object.defineProperty(event, "timeStamp", { value: (clock += 10) });
      await act(async () => {
        input("#po-acc-line").dispatchEvent(event);
        if (event.defaultPrevented || key.length !== 1) return;
        const box = input("#po-acc-line");
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(box, box.value + key);
        box.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    expect(input("#po-acc-line").value).toBe("24");
    await submit();
    expect(send.mock.calls[1]![0]).toEqual(send.mock.calls[0]![0]);
  });
});

// A barcode is no amount: a scan the sheet could not take back must not post as the invoice total.
describe("the invoice total", () => {
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    mockConvex.mutations.clear();
    mockConvex.query.mockReset().mockImplementation((name) => name === getFunctionName(api.commerce.purchasing.order) ? order(false) : undefined);
    root = createRoot(document.body.appendChild(document.createElement("div")));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("refuses eight or more digits without a decimal point", async () => {
    const send = mutation(api.commerce.purchasing.receivePurchaseOrder).mockResolvedValue({ id: "rc_1" });
    await act(async () => root.render(createElement(IntlProvider, intl, createElement(ConfirmProvider, null, createElement(ReceiveDeliverySheet, {
      branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", initialOrderId: "po_1" as Id<"purchaseOrders">,
      allowDirectReceipt: true, onClose: vi.fn(), onPosted: vi.fn(),
    })))));
    for (const code of ["88500000", "8850000000017"]) {
      await type("#recv-invoice-total", code);
      await submit();
      expect(text(), code).toContain("That looks like a barcode.");
      expect(send).not.toHaveBeenCalled();
    }
    await type("#recv-invoice-total", "1234567.50");
    await submit();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ invoiceTotal: 123456750 }));
  });
});
