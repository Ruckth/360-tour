// @vitest-environment happy-dom
import { getFunctionName, type FunctionReference } from "convex/server";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { ReceiveDeliverySheet } from "@/components/stock/ReceiveDeliverySheet";
import commerce from "../../messages/commerce/en.json";

// Every number box of the real receive sheet against a scanner that stops in the middle of a code, and against a paste.
const mockConvex = vi.hoisted(() => ({
  query: vi.fn<(name: string, args: unknown) => unknown>(() => undefined),
  post: vi.fn(async () => ({ id: "rc_1" })),
}));

vi.mock("@/components/stock/use-opening-guard", () => ({ useOpeningGuard: () => () => false }));
// The held-goods picker, as one button that picks the item.
vi.mock("@/components/stock/StockVariantPicker", async (importOriginal) => ({
  ...await importOriginal<object>(),
  StockVariantPickerDialog: ({ title, onSelect }: { title: string; onSelect?: (row: object) => void }) => onSelect
    ? createElement("button", { type: "button", onClick: () => onSelect({ variantId: "robe", productName: "Robe", label: "M", sku: "ROBE" }) }, `pick ${title}`)
    : null,
}));
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: (ref: FunctionReference<"query">, args: unknown) => Promise.resolve(mockConvex.query(getFunctionName(ref), args)) }),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => (args === "skip" ? undefined : mockConvex.query(getFunctionName(ref), args)),
  useQueries: (requests: Record<string, { query: FunctionReference<"query">; args: unknown }>) =>
    Object.fromEntries(Object.entries(requests).map(([key, { query, args }]) => [key, mockConvex.query(getFunctionName(query), args)])),
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
  useMutation: () => mockConvex.post,
}));
vi.mock("@/platform/navigation", () => ({
  useSelectedLayoutSegment: () => "purchasing",
  usePathname: () => "/admin/stock/purchasing",
  useSearchParams: () => new URLSearchParams(),
  usePageSearchParams: () => new URLSearchParams(),
  useSettledEntry: () => 0,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), latestLocation: () => ({ pathname: "/admin/stock/purchasing", search: "" }) }),
}));

const CODE = "8850000000017";
const item = { productName: "Massage Oil", variantLabel: "Standard", stockUnit: "ml" };
const order = {
  order: { _id: "po_1", supplier: { name: "Supply" }, reference: "PO-1", status: "ordered", issuedRevision: 1, revision: 1, dueUnits: 24 },
  lines: [{ _id: "line", variantId: "oil", ordered: 24, accepted: 0, cancelled: 0, due: 24, item, pack: { label: "Box", size: 12 } }],
  holds: [], acceptableHolds: [], overReceiptTolerancePct: 0, permissions: { receiver: true },
};
const intl = { locale: "en", messages: commerce, children: null } satisfies import("react").ComponentProps<typeof IntlProvider>;

let root: Root;
let known = true;
let clock = 10_000;
const box = (selector: string) => document.querySelector<HTMLInputElement>(selector)!;
const text = () => document.body.textContent ?? "";
const button = (name: string) => [...document.querySelectorAll("button")].find((found) => found.textContent === name)!;
const setValue = (input: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const type = (selector: string, value: string) => act(async () => setValue(box(selector), value));
const submit = () => act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });

async function press(key: string) {
  const target = (document.activeElement ?? document.body) as HTMLInputElement;
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  Object.defineProperty(event, "timeStamp", { value: (clock += 10) });
  await act(async () => {
    target.dispatchEvent(event);
    if (!event.defaultPrevented && key.length === 1 && target instanceof HTMLInputElement) setValue(target, target.value + key);
  });
}
/** `before` characters into the box, a stop, then the rest and Enter; every lookup after it answers. */
async function stalled(selector: string, before: number, stall: number) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => box(selector).focus());
  for (const key of CODE.slice(0, before)) await press(key);
  await act(async () => { vi.advanceTimersByTime(stall); });
  clock += stall;
  for (const key of [...CODE.slice(before), "Enter"]) await press(key);
  for (let turn = 0; turn < 3; turn += 1) {
    for (let i = 0; i < 6; i += 1) await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(3000); });
  }
  vi.useRealTimers();
  clock += 10_000;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  known = true;
  mockConvex.post.mockClear();
  mockConvex.query.mockReset().mockImplementation((name, args) => {
    if (name === getFunctionName(api.commerce.purchasing.order)) return order;
    if (name === getFunctionName(api.commerce.stockScan.find)) {
      return known && (args as { code: string }).code === CODE ? [{ variantId: "oil", productName: item.productName, label: item.variantLabel }] : [];
    }
    return undefined;
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open(mode: "order" | "direct") {
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(ConfirmProvider, null, createElement(ReceiveDeliverySheet, {
    branchId: "branch_1" as Id<"branches">, branchName: "Koh Samui", allowDirectReceipt: true, onClose: vi.fn(), onPosted: vi.fn(),
    ...(mode === "order" ? { initialOrderId: "po_1" as Id<"purchaseOrders"> } : {
      initialMode: "direct" as const,
      initialLines: [{ variantId: "oil" as Id<"productVariants">, productName: item.productName, variantLabel: item.variantLabel, sku: "OIL", quantityText: "5", unitCostText: "40" } as never],
    }),
  })))));
  await act(async () => button("pick Add held goods for buyer review").click());
}

const BOXES = [
  ["order", "#po-acc-line"], ["order", "#po-acc-line-loose"], ["order", "#po-rej-line"], ["order", "#po-rej-line-loose"],
  ["order", "#recv-invoice-total"], ["order", '[id^="held-qty-"]'],
  ["direct", "#direct-line-qty-oil"], ["direct", "#direct-line-cost-oil"], ["direct", "#recv-invoice-total"], ["direct", '[id^="held-qty-"]'],
] as const;

it("names a direct receipt's quantity box after its item", async () => {
  await open("direct");
  expect(box("#direct-line-qty-oil").labels![0]!.textContent).toContain("Massage Oil · Standard");
});

describe("a code that stops for a second inside", () => {
  it.each(BOXES)("leaves the %s receipt's %s as it was when the item is known", async (mode, selector) => {
    await open(mode);
    const was = box(selector).value;
    for (const [before, stall] of [[1, 500], [1, 1200], [5, 1200]]) {
      await stalled(selector, before, stall);
      expect(box(selector).value, `${before} characters, ${stall} ms`).toBe(was);
    }
    expect(mockConvex.post).not.toHaveBeenCalled();
  });

  it.each(BOXES)("says what the %s receipt's %s holds now when no item matches, and undoes it", async (mode, selector) => {
    known = false;
    await open(mode);
    const was = box(selector).value;
    await stalled(selector, 1, 1200);
    expect(box(selector).value).toBe(`${was}8`);
    expect(text()).toContain(`it now says ${was}8.`);
    await act(async () => button(was ? `Put back ${was}` : "Clear it").click());
    expect(box(selector).value).toBe(was);
  });
});

describe("a barcode pasted into a box", () => {
  it.each(BOXES)("never posts from the %s receipt's %s", async (mode, selector) => {
    await open(mode);
    await type('[id^="held-qty-"]', "1");
    await type('[id^="held-reason-"]', "Extra");
    if (mode === "direct") await type("#direct-recv-reason", "Market run");
    for (const code of ["96385074", CODE]) {
      await type(selector, code);
      await submit();
      expect(mockConvex.post, code).not.toHaveBeenCalled();
      expect(text(), code).toContain("That looks like a barcode.");
    }
  });
});
