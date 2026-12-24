// @vitest-environment happy-dom
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { MovementInspectSheet } from "@/components/stock/MovementInspectSheet";
import { LotDetailPanel } from "@/components/stock/StockLotDetailPanel";
import { SupplierPickerField, SuppliersManagementPanel } from "@/components/stock/SupplierPicker";
import { CorrectReceiptLineSheet, ReturnToSupplierSheet, ReverseReturnSheet } from "@/components/stock/SupplierReceiptAdjustmentSheets";
import { SupplierReceiptDetailView } from "@/components/stock/SupplierReceiptDetailView";
import commerce from "../../messages/commerce/en.json";

// Saves with no revision to guard them. An answer lost and a retry must be one save, never two.
const mockConvex = vi.hoisted(() => ({
  query: vi.fn<(name: string, args: unknown) => unknown>(() => undefined),
  mutations: new Map<string, unknown>(),
}));

vi.mock("@/components/stock/use-opening-guard", () => ({ useOpeningGuard: () => () => false }));
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: (ref: FunctionReference<"query">, args: unknown) => Promise.resolve(mockConvex.query(getFunctionName(ref), args)) }),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => (args === "skip" ? undefined : mockConvex.query(getFunctionName(ref), args)),
  useQueries: (requests: Record<string, { query: FunctionReference<"query">; args: unknown }>) =>
    Object.fromEntries(Object.entries(requests).map(([key, { query, args }]) => [key, mockConvex.query(getFunctionName(query), args)])),
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
  useMutation: (ref: FunctionReference<"mutation">) => mockConvex.mutations.get(getFunctionName(ref)) ?? vi.fn(),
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

type Args = Record<string, unknown>;
/** The key an action goes under. */
const keyOf = (args: Args) => (args.operationKey ?? args.requestId) as string;
/**
 * The server as these actions are: one operation key makes one change and is answered the same again, the same key with
 * other details is refused. `lose`: how many answers never arrive, after the change is made.
 */
function server(ref: FunctionReference<"mutation">, { lose = 1, refuse = 0, answer = { id: "new_1", revision: 1 } as Record<string, unknown> } = {}) {
  const changes = new Map<string, string>();
  const call = vi.fn(async (args: Args) => {
    if (refuse > 0) {
      refuse -= 1;
      throw new ConvexError({ code: "REFUSED", message: "The server says no." });
    }
    const key = keyOf(args);
    const before = changes.get(key);
    if (before !== undefined && before !== JSON.stringify(args)) throw new ConvexError({ code: "OPERATION_KEY_REUSED", message: "Key reused." });
    changes.set(key, JSON.stringify(args));
    if (lose > 0) {
      lose -= 1;
      throw new Error("Connection lost while action was in flight");
    }
    return answer;
  });
  mockConvex.mutations.set(getFunctionName(ref), call);
  return { call, changes };
}

const warnings = commerce.Commerce.stock.balances.adjust;
const intl = { locale: "en", messages: commerce, children: null } satisfies ComponentProps<typeof IntlProvider>;
let root: Root;
const text = () => document.body.textContent ?? "";
const button = (name: string) => [...document.querySelectorAll("button")].find((found) => found.textContent?.trim() === name)!;
const click = (name: string) => act(async () => button(name).click());
const type = (selector: string, value: string) => act(async () => {
  const input = document.querySelector<HTMLInputElement>(selector)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
/** Submits the form around the field. */
const submit = (field: string) => act(async () => {
  document.querySelector(field)!.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
});
const render = (node: ReactNode) => act(async () => root.render(createElement(IntlProvider, intl, createElement(ConfirmProvider, null, node))));

const line = {
  _id: "line_1" as Id<"supplierReceiptLines">, _creationTime: 1, receiptId: "receipt_1" as Id<"supplierReceipts">,
  branchId: "branch_1" as Id<"branches">, variantId: "variant_1" as Id<"productVariants">,
  item: { productName: "Sunscreen", variantLabel: "50 ml" }, accepted: 5, rejected: 0, corrected: 0, returned: 0, eligible: 5,
  movementId: "movement_1" as Id<"stockMovements">,
};

type Sheet = {
  name: string;
  action: FunctionReference<"mutation">;
  /** Opens it and fills it in; returns a field of its form. */
  open: (done: () => void) => Promise<string>;
  /** Changes what was entered. */
  edit: () => Promise<void>;
  /** The screen as it is once the first try has gone through. */
  moved?: (done: () => void) => Promise<void>;
};

const returnSheet = (done: () => void, eligible = 5) => createElement(ReturnToSupplierSheet, { branchId: "branch_1" as Id<"branches">, line: { ...line, eligible }, onClose: vi.fn(), onDone: done });
/** What the correction's preview says: the units it may still take off, and the shelf it would leave. */
const correction = (over: Record<string, unknown> = {}) => mockConvex.query.mockImplementation((name) => name === getFunctionName(api.commerce.purchasing.correctionPreview)
  ? { eligible: 5, onHand: 5, onHandAfter: 2, stockRevision: 1, negative: false, blockedBy: null, dueBefore: null, dueAfter: null, remainderClosed: false, ...over }
  : undefined);
const correctSheet = (done: () => void, eligible = 5) => createElement(CorrectReceiptLineSheet, { branchId: "branch_1" as Id<"branches">, line: { ...line, eligible }, onClose: vi.fn(), onDone: done });
const lotPanel = (done: () => void) => createElement(LotDetailPanel, {
  branchId: "branch_1" as Id<"branches">, onSuccess: done,
  variant: {
    variantId: "variant_1" as Id<"productVariants">, productId: "product_1" as Id<"products">, productName: "Sunscreen", label: "50 ml", sku: undefined,
    status: "active", price: 100, onHand: 4, onOrder: 0, revision: 0, needsRecount: false, lotTracked: true, hasBalance: true,
  },
});
const lots = (onHand: number) => mockConvex.query.mockImplementation((name) =>
  name === getFunctionName(api.commerce.stockExpansion.lotBalances) ? { tracking: true, canAdjust: true, onHand, held: 0, assigned: 0, expired: 0, sellable: onHand, lots: [] }
    : name === getFunctionName(api.commerce.stockExpansion.readLotCountSession) ? null : undefined);
async function fillLot() {
  await type("#lot-code", "L-9");
  await act(async () => document.querySelector<HTMLElement>("#lot-exp")!.click());
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="gridcell"] button')].find((day) => !day.disabled)!.click());
  await type("#lot-qty", "3");
  await type("#lot-reason", "Found on the shelf");
}

const SHEETS: Sheet[] = [
  {
    name: "a corrected receipt line", action: api.commerce.purchasing.correctReceipt,
    open: async (done) => {
      correction();
      await render(correctSheet(done));
      await type("#gr-corr-qty", "3");
      await type("#gr-corr-reason", "Counted wrong");
      return "#gr-corr-qty";
    },
    edit: () => type("#gr-corr-reason", "Counted twice"),
    // The three units are off: fewer are left than are typed, and the balance is another one than was reviewed.
    moved: async (done) => {
      correction({ eligible: 2, onHand: 2, onHandAfter: -1, stockRevision: 2 });
      await render(correctSheet(done, 2));
    },
  },
  {
    name: "units added to a lot", action: api.commerce.stockExpansion.adjustLot,
    open: async (done) => {
      lots(4);
      await render(lotPanel(done));
      await fillLot();
      return "#lot-qty";
    },
    edit: () => type("#lot-qty", "2"),
    moved: async (done) => {
      lots(7);
      await render(lotPanel(done));
    },
  },
  {
    name: "a supplier return", action: api.commerce.purchasing.supplierReturn,
    open: async (done) => {
      await render(returnSheet(done));
      await type("#ret-qty", "3");
      await type("#ret-reason", "Leaking");
      await act(async () => document.querySelector<HTMLInputElement>("#ret-outcome-credit_expected")!.click());
      return "#ret-qty";
    },
    edit: () => type("#ret-reason", "Leaking caps"),
    // Fewer units are left than are typed: checked again, the form would never send the retry.
    moved: (done) => render(returnSheet(done, 2)),
  },
  {
    name: "a reversed return", action: api.commerce.purchasing.reverseReturn,
    open: async (done) => {
      const adjustment = { _id: "adj_1", quantity: 5, reversedQuantity: 0, item: line.item } as never;
      await render(createElement(ReverseReturnSheet, { branchId: "branch_1" as Id<"branches">, adjustment, onClose: vi.fn(), onDone: done }));
      await type("#rev-ret-qty", "2");
      await type("#rev-ret-reason", "Never left");
      return "#rev-ret-qty";
    },
    edit: () => type("#rev-ret-qty", "1"),
  },
  {
    name: "a supplier added from the picker", action: api.commerce.purchasing.addSupplier,
    open: async (done) => {
      await render(createElement(SupplierPickerField, { branchId: "branch_1" as Id<"branches">, value: null, canCreate: true, onChange: done }));
      await click("Optional supplier…");
      await click("New");
      await type("#quick-sup-name", "Bamboo Works");
      return "#quick-sup-name";
    },
    edit: () => type("#quick-sup-name", "Bamboo Works Co"),
  },
  {
    name: "a supplier added in the editor", action: api.commerce.purchasing.addSupplier,
    // The panel closes the editor itself once it saved.
    open: async () => {
      await render(createElement(SuppliersManagementPanel, { branchId: "branch_1" as Id<"branches">, canEdit: true }));
      await click("Add supplier");
      await type("#sup-name", "Bamboo Works");
      return "#sup-name";
    },
    edit: () => type("#sup-name", "Bamboo Works Co"),
  },
  {
    name: "a problem reported on a movement", action: api.commerce.stock.reportProblem,
    open: async (done) => {
      mockConvex.query.mockImplementation((name) => name === getFunctionName(api.commerce.stock.getMovement)
        ? { itemLabel: "Lavender oil", kind: "opening", delta: 24, before: 0, after: 24, actorLabel: "Staff", createdAt: 1, canCorrect: false, reversibleQuantity: 0, reports: [] }
        : undefined);
      const access = { lead: false, read: true } as ComponentProps<typeof MovementInspectSheet>["access"];
      await render(createElement(MovementInspectSheet, {
        branchId: "branch_1" as Id<"branches">, movementId: "movement_1" as Id<"stockMovements">, access, reportContext: null, onSuccess: done, onClose: vi.fn(),
      }));
      await click("Report a problem");
      await type("#report-reason", "Wrong shelf");
      return "#report-reason";
    },
    edit: () => type("#report-reason", "Wrong shelf, wrong item"),
  },
  {
    name: "a problem reported on a receipt line", action: api.commerce.stock.reportProblem,
    open: async () => {
      mockConvex.query.mockImplementation((name) => name === getFunctionName(api.commerce.purchasing.receipt) ? {
        receipt: {
          _id: "receipt_1", _creationTime: 1, branchId: "branch_1", reference: "GR-1", kind: "order", orderId: "order_1", supplierId: "supplier_1",
          supplier: { name: "Coastal Supply" }, lineCount: 1, acceptedUnits: 5, rejectedUnits: 0, heldUnits: 0, actorLabel: "Dan", createdAt: 1, revision: 1,
        },
        lines: [line], holds: [],
        // Someone who is no lead reports; a lead corrects instead.
        permissions: { requester: true, approver: true, buyer: true, receiver: true, lead: false, directOrder: true, directReceipt: true },
      } : undefined);
      await render(createElement(SupplierReceiptDetailView, { receiptId: "receipt_1" }));
      await click("Report a problem");
      await type("#gr-report-reason", "Two short");
      return "#gr-report-reason";
    },
    edit: () => type("#gr-report-reason", "Three short"),
  },
];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockConvex.mutations.clear();
  mockConvex.query.mockReset().mockImplementation(() => undefined);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe.each(SHEETS)("$name whose answer was lost", ({ action, open, edit, moved }) => {
  it("is saved once by the retry", async () => {
    const { call, changes } = server(action);
    const field = await open(vi.fn());
    await submit(field);
    const said = text();
    await submit(field);
    expect(changes.size).toBe(1);
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[1]![0]).toEqual(call.mock.calls[0]![0]);
    expect(said).toContain(warnings.unanswered);
    expect(text()).not.toContain(warnings.unanswered);
  });

  // The screen may move because of the very save that got no answer: the retry is not checked against it.
  if (moved) it("is sent again after the screen has moved", async () => {
    const { call, changes } = server(action);
    const field = await open(vi.fn());
    await submit(field);
    await moved(vi.fn());
    await submit(field);
    expect(call).toHaveBeenCalledTimes(2);
    expect(changes.size).toBe(1);
  });

  it("warns before an edited one goes under a new key", async () => {
    const { call } = server(action);
    const field = await open(vi.fn());
    await submit(field);
    await edit();
    expect(text()).toContain(warnings.inDoubt);
    await submit(field);
    expect(keyOf(call.mock.calls[1]![0])).not.toBe(keyOf(call.mock.calls[0]![0]));
  });

  it("never says it won't post twice with two in doubt", async () => {
    server(action, { lose: 2 });
    const field = await open(vi.fn());
    await submit(field);
    await edit();
    await submit(field);
    expect(text()).toContain(warnings.severalInDoubt);
    expect(text()).not.toContain(warnings.unanswered);
  });

  it("takes a new key once the server refused it", async () => {
    const { call } = server(action, { lose: 0, refuse: 1 });
    const field = await open(vi.fn());
    await submit(field);
    expect(text()).toContain("The server says no.");
    expect(text()).not.toContain(warnings.unanswered);
    await submit(field);
    expect(keyOf(call.mock.calls[1]![0])).not.toBe(keyOf(call.mock.calls[0]![0]));
  });
});

describe("a corrected receipt line", () => {
  const field = "#gr-corr-qty";
  const reported = { outcome: "reported", reportId: "report_1", stockRevision: 1, requestedQuantity: 3, blockedBy: "negative_stock" };
  const open = async (done: () => void, over: Record<string, unknown> = {}) => {
    correction(over);
    await render(correctSheet(done));
    await type(field, "3");
    await type("#gr-corr-reason", "Counted wrong");
  };

  it("goes again as it was after its changed balance was reviewed", async () => {
    const { call, changes } = server(api.commerce.purchasing.correctReceipt);
    const done = vi.fn();
    await open(done);
    await submit(field);
    correction({ eligible: 2, onHand: 2, onHandAfter: -1, stockRevision: 2 });
    await render(correctSheet(done, 2));
    await click("Review updated balance");
    expect(text()).toContain(warnings.unanswered);
    await submit(field);
    expect(call).toHaveBeenCalledTimes(2);
    expect(changes.size).toBe(1);
    expect(done).toHaveBeenCalledOnce();
  });

  it("stays open once it opened a report, and posts the confirmed correction as a new one, once", async () => {
    const opening = server(api.commerce.purchasing.correctReceipt, { answer: reported });
    const done = vi.fn();
    await open(done, { onHand: 1, onHandAfter: -2, negative: true, blockedBy: "negative_stock" });
    await submit(field);
    await submit(field);
    expect(opening.changes.size).toBe(1);
    expect(text()).toContain("Reconciliation report opened");
    expect(text()).not.toContain(warnings.unanswered);
    expect(button("Confirm negative correction").disabled).toBe(false);
    expect(done).not.toHaveBeenCalled();

    const confirming = server(api.commerce.purchasing.correctReceipt, { answer: { outcome: "posted", resolvedReportId: "report_1" } });
    await render(correctSheet(done));
    await type("#gr-corr-count", "1");
    await act(async () => document.querySelector<HTMLInputElement>("#gr-corr-confirm-neg")!.click());
    await submit(field);
    // It did post, so the balance moved. Reviewing that leaves what was confirmed, and the retry only collects the answer.
    correction({ eligible: 2, onHand: -2, onHandAfter: -5, stockRevision: 2, negative: true, blockedBy: "negative_stock" });
    await render(correctSheet(done, 2));
    await click("Review updated balance");
    await submit(field);
    expect(confirming.call).toHaveBeenCalledTimes(2);
    expect(confirming.changes.size).toBe(1);
    expect(confirming.call.mock.calls[0]![0]).toMatchObject({ reportId: "report_1", negativeOverride: { countedOnHand: 1, stockRevision: 1 } });
    expect(keyOf(confirming.call.mock.calls[0]![0])).not.toBe(keyOf(opening.call.mock.calls[0]![0]));
    expect(done).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("asks for the count again when the balance changed with nothing unanswered", async () => {
    server(api.commerce.purchasing.correctReceipt, { lose: 0, answer: reported });
    const below = { onHand: 1, onHandAfter: -2, negative: true, blockedBy: "negative_stock" };
    await open(vi.fn(), below);
    await submit(field);
    await type("#gr-corr-count", "1");
    correction({ ...below, stockRevision: 2 });
    await render(correctSheet(vi.fn()));
    await click("Review updated balance");
    correction(below);
    await render(correctSheet(vi.fn()));
    expect(document.querySelector<HTMLInputElement>("#gr-corr-count")!.value).toBe("");
  });
});

describe("units added to a lot", () => {
  const choose = (mode: "add" | "count") => act(async () => document.querySelector<HTMLInputElement>(`input[value="${mode}"]`)!.click());

  it("keeps an unanswered add in view when the action changes, and sends the same units again under its key", async () => {
    const { call, changes } = server(api.commerce.stockExpansion.adjustLot);
    lots(4);
    await render(lotPanel(vi.fn()));
    await fillLot();
    await submit("#lot-qty");
    await choose("count");
    expect(text()).toContain(warnings.inDoubt);
    await choose("add");
    expect(text()).toContain(warnings.inDoubt);
    await fillLot();
    expect(text()).toContain(warnings.unanswered);
    await submit("#lot-qty");
    expect(call).toHaveBeenCalledTimes(2);
    expect(changes.size).toBe(1);
    expect(text()).not.toContain(warnings.unanswered);
  });

  it("adds the same units again as a new post once the first was answered", async () => {
    const { call } = server(api.commerce.stockExpansion.adjustLot, { lose: 0 });
    lots(4);
    await render(lotPanel(vi.fn()));
    await fillLot();
    await submit("#lot-qty");
    expect(document.querySelector<HTMLInputElement>("#lot-qty")!.value).toBe("");
    await type("#lot-qty", "3");
    await type("#lot-reason", "Found on the shelf");
    await submit("#lot-qty");
    expect(keyOf(call.mock.calls[1]![0])).not.toBe(keyOf(call.mock.calls[0]![0]));
  });
});
