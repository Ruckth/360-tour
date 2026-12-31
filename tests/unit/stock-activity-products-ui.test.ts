// @vitest-environment happy-dom
import { IntlProvider } from "use-intl";
import commerce from "../../messages/commerce/en.json";
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "convex/_generated/api";
import { stockMovementKind } from "convex/commerce/validators";
import type { Id } from "convex/_generated/dataModel";
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { MovementInspectSheet } from "@/components/stock/MovementInspectSheet";
import { ProductEditorSheet } from "@/components/stock/ProductEditorSheet";
import { StockKeyGuard } from "@/components/stock/scan/StockKeyGuard";
import { StaffAccessProvider, type useStaffAccess } from "@/components/admin/staff-access";
import { StockActivityView } from "@/components/stock/StockActivityView";
import { StockProductsView } from "@/components/stock/StockProductsView";
import { preloadStockSheets } from "../support/preload-stock-sheets";

preloadStockSheets();

const mock = vi.hoisted(() => ({
  path: "/admin/stock/activity",
  queries: new Map<string, unknown>(),
  read: vi.fn<(name: string) => unknown>(),
  paginated: new Map<string, { results: unknown[]; status: string }>(),
  pageArgs: [] as [string, unknown][],
  asked: new Set<string>(),
  loadMore: vi.fn(),
  preview: undefined as unknown,
  asking: false,
  waiting: { waiting: false, heldDelivery: false, requested: false, counting: false, unchecked: false },
  drafts: { unissued: false, unchecked: false },
  params: new URLSearchParams(),
  replace: vi.fn(), path: "/admin/stock/activity",
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
}));

vi.mock("convex/react", () => ({
  useConvex: () => ({
    query: async (ref: FunctionReference<"query">) => {
      const name = getFunctionName(ref);
      // The other parts of the archive question: nothing waiting or unsent unless a test says so.
      if (name.endsWith(":productArchiveWaiting")) return mock.waiting;
      return name.endsWith(":productArchiveUnissued") ? mock.drafts : mock.read(name);
    },
  }),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    mock.asked.add(getFunctionName(ref));
    return mock.queries.get(getFunctionName(ref));
  },
  useQueries: (queries: Record<string, unknown>) => {
    mock.asking = Object.keys(queries).length > 0;
    return mock.asking ? { data: mock.preview } : {};
  },
  usePaginatedQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args !== "skip") mock.pageArgs.push([getFunctionName(ref), args]);
    return { ...((args !== "skip" && mock.paginated.get(getFunctionName(ref))) || { results: [], status: "Exhausted" }), loadMore: mock.loadMore };
  },
  useMutation: (ref: FunctionReference<"mutation">) => mutation(ref),
}));
vi.mock("@/components/admin/branch/branch-context", () => ({
  useAdminBranch: () => ({ current: { id: "branch_1", key: "beach", name: "Beach shop", slug: "beach", state: "active" }, branches: [] }),
}));
vi.mock("@/platform/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: mock.replace, latestLocation: () => ({ pathname: mock.path, search: mock.params.toString() }) }),
  useSearchParams: () => mock.params, usePageSearchParams: () => mock.params, usePathname: () => mock.path, usePagePathname: () => mock.path,
}));

function mutation(ref: FunctionReference<"mutation">) {
  const name = getFunctionName(ref);
  if (!mock.mutations.has(name)) mock.mutations.set(name, vi.fn());
  return mock.mutations.get(name)!;
}
const stock = api.commerce.stock;
const nameOf = (ref: FunctionReference<"query">) => getFunctionName(ref);
const branchId = "branch_1" as Id<"branches">;

let root: Root;
const render = (node: ReactNode) => act(async () => root.render(
  createElement(IntlProvider, { locale: "en", messages: commerce, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>, createElement(ConfirmProvider, null, node)),
));
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
const click = (element: HTMLElement) => act(async () => element.click());
const submit = () => act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
const type = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.queries.clear();
  mock.paginated.clear();
  mock.mutations.clear();
  mock.pageArgs = [];
  mock.params = new URLSearchParams();
  mock.path = "/admin/stock/activity";
  mock.replace.mockReset();
  mock.loadMore.mockReset();
  mock.read.mockReset();
  mock.preview = undefined;
  mock.waiting = { waiting: false, heldDelivery: false, requested: false, counting: false, unchecked: false };
  mock.drafts = { unissued: false, unchecked: false };
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("Activity", () => {
  const row = (over: Record<string, unknown> = {}) => ({
    _id: "move_1", kind: "write_off", variantId: "tote", itemLabel: "Tote bag", delta: -3, before: 9, after: 6, actorLabel: "desk@example.com",
    reasonCode: "lost", createdAt: Date.UTC(2026, 10, 1), reversibleQuantity: 3, ...over,
  });
  const detail = (over: Record<string, unknown> = {}) => ({
    ...row(), canCorrect: true, correctableKind: true, reports: [], sourceId: undefined, ...over,
  });
  const show = async (rows: unknown[], lead = true, status = "Exhausted") => {
    mock.queries.set(nameOf(stock.access), { read: true, lead });
    mock.paginated.set(nameOf(stock.listActivity), { results: rows, status });
    await render(createElement(StockActivityView));
  };

  it("asks how many reports wait as soon as the role hint says this person has stock here", async () => {
    mock.asked.clear();
    const account = { stockBranchIds: ["branch_1"] } as unknown as ReturnType<typeof useStaffAccess>;
    await render(createElement(StaffAccessProvider, { access: account }, createElement(StockActivityView)));
    expect(mock.asked).toContain(nameOf(stock.openReportCount));
    // Once the role is known, nobody but a stock lead is counted.
    mock.asked.clear();
    await show([row()], false);
    expect(mock.asked).not.toContain(nameOf(stock.openReportCount));
  });

  it("corrects from the row: the whole quantity is filled in, the reason is not, and the button says what it puts back", async () => {
    mock.queries.set(nameOf(stock.getMovement), detail());
    mock.preview = { requiresReconciliation: false, available: 3, line: { before: 6, after: 9, delta: 3, revision: 4 } };
    await show([row()]);
    const post = mutation(stock.postCorrection).mockResolvedValue({ operationId: "op", reportId: null });
    await click(document.querySelector<HTMLElement>('button[aria-label="Correct Tote bag"]')!);
    expect(document.querySelector<HTMLInputElement>("#corr-qty")!.value).toBe("3");
    expect(document.querySelector<HTMLInputElement>("#corr-reason")!.value).toBe("");
    expect(button("Put back 3")).toBeDefined();
    await submit();
    expect(post).not.toHaveBeenCalled();
    expect(text()).toContain("Enter a reason for this correction.");
    await click(button("Posted against wrong SKU")!);
    await submit();
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ movementId: "move_1", quantity: 3, expectedRevision: 4, reason: "Posted against wrong SKU" }));
    expect(post.mock.calls[0][0]).not.toHaveProperty("confirmNegative");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("stops asking for the preview while it posts, and asks again when posting fails", async () => {
    // Waits for each state rather than for the one flush after an action: under load that flush can come before it.
    const until = (check: () => void) => vi.waitFor(check, { timeout: 10_000 });
    mock.queries.set(nameOf(stock.getMovement), detail());
    mock.preview = { requiresReconciliation: false, available: 3, line: { before: 6, after: 9, delta: 3, revision: 4 } };
    await show([row()]);
    let fail: (cause: Error) => void = () => {};
    mutation(stock.postCorrection).mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));
    await click(document.querySelector<HTMLElement>('button[aria-label="Correct Tote bag"]')!);
    await until(() => expect(mock.asking).toBe(true));
    await click(button("Posted against wrong SKU")!);
    await submit();
    await until(() => expect(mock.asking).toBe(false));
    // The units are already back on the server: the form still shows what was sent.
    mock.queries.set(nameOf(stock.getMovement), detail({ reversibleQuantity: 0 }));
    await show([row({ reversibleQuantity: 0 })]);
    expect(document.querySelector<HTMLInputElement>("#corr-qty")!.value).toBe("3");
    expect(text()).toContain("Balance preview");
    // The post then fails after all: the movement is unchanged.
    mock.queries.set(nameOf(stock.getMovement), detail());
    await act(async () => fail(new Error("offline")));
    await until(() => {
      expect(mock.asking).toBe(true);
      expect(document.querySelector<HTMLInputElement>("#corr-reason")!.value).toBe("Posted against wrong SKU");
    });
  }, 30_000);

  it("closes the form on the fresh movement when it is corrected in full from elsewhere", async () => {
    mock.queries.set(nameOf(stock.getMovement), detail());
    await show([row()]);
    await click(document.querySelector<HTMLElement>('button[aria-label="Correct Tote bag"]')!);
    await type(document.querySelector<HTMLInputElement>("#corr-qty")!, "2");
    mock.queries.set(nameOf(stock.getMovement), detail({ canCorrect: false, reversibleQuantity: 0 }));
    await show([row({ reversibleQuantity: undefined })]);
    expect(document.querySelector("#corr-qty")).toBeNull();
    expect(text()).toContain("This movement was corrected in full while the form was open. Check its corrections before posting anything else.");
    expect(text()).toContain("Already corrected in full.");
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(mutation(stock.postCorrection)).not.toHaveBeenCalled();
  });

  it("asks before Cancel drops what was typed", async () => {
    mock.queries.set(nameOf(stock.getMovement), detail());
    await show([row()]);
    await click(document.querySelector<HTMLElement>('button[aria-label="Correct Tote bag"]')!);
    await type(document.querySelector<HTMLInputElement>("#corr-qty")!, "2");
    await click(button("Cancel")!);
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(document.querySelector<HTMLInputElement>("#corr-qty")!.value).toBe("2");
  });

  it("offers Correct only on rows a lead can still put back", async () => {
    await show([row({ reversibleQuantity: undefined })]);
    expect(document.querySelector('button[aria-label^="Correct "]')).toBeNull();
  });

  it("says who and why on a phone row", async () => {
    await show([row({ reason: "lost" })], false);
    expect(document.querySelector(".lg\\:hidden")?.textContent).toContain("desk@example.com · Lost");
  });

  // Units still on their way can be received, so adding them back at the sender first would count them twice.
  const sent = "A sent transfer can’t be corrected. If it’s still on the way, receive it or close it short first. Then count or adjust the item here, or send the units back with a new transfer.";
  const onReceipt = "Correct this on its supplier receipt.";
  const onSale = "Correct this with a return on its sales receipt.";
  const counted = "Already corrected in full.";
  // Every movement kind, what a lead is told about it, and the link beside the words.
  const elsewhere: [string, Record<string, unknown>, string, string | null][] = [
    ...(["opening", "adjust", "write_off", "return"] as const).map((kind): [string, Record<string, unknown>, string, null] => [kind, { correctableKind: true }, counted, null]),
    ["count", {}, "To fix a count, recount the item.", "countVariantId=tote"],
    ["purchase_receipt", { receiptId: "gr_1" }, onReceipt, "/admin/stock/purchasing/receipts/gr_1?"],
    ["direct_receipt", { receiptId: "gr_1" }, onReceipt, "/admin/stock/purchasing/receipts/gr_1?"],
    ["supplier_return", { receiptId: "gr_1" }, onReceipt, "/admin/stock/purchasing/receipts/gr_1?"],
    ["transfer_out", { sourceId: "tr_1" }, sent, "transferId=tr_1"],
    ["transfer_in", { sourceId: "tr_1" }, sent, "direction=destination&transferId=tr_1"],
    ["transfer_short", { sourceId: "tr_1" }, "A transfer shortage can’t be reversed. If the units turn up, count or adjust the item here.", "transferId=tr_1"],
    ["taken_back", {}, "This was taken back from a handover. If the stock is wrong, count or adjust the item here.", null],
    ["sale", { orderId: "order_1" }, onSale, "/admin/receipt/order_1"],
    ["room_bill", { orderId: "order_1" }, onSale, "/admin/receipt/order_1"],
    ["service_use", { sourceId: "visit_1" }, "Correct this on its appointment.", "appointment=visit_1"],
    ["lot_adjustment", {}, "Correct this from the item’s lots.", "tote"],
    ["correction", {}, "This is a correction. To change stock again, adjust or count the item in Balances.", null],
  ];
  it("has words for every movement kind", () => {
    expect(elsewhere.map(([kind]) => kind).sort()).toEqual(stockMovementKind.members.map((member) => member.value).sort());
  });
  it.each(elsewhere)("says what to do about a %s movement it can't correct", async (kind, over, line, href) => {
    mock.queries.set(nameOf(stock.getMovement), detail({ kind, canCorrect: false, correctableKind: false, reversibleQuantity: 0, sourceId: undefined, ...over }));
    const sheet = (lead: boolean) => render(createElement(MovementInspectSheet, {
      branchId, movementId: "move_1" as Id<"stockMovements">, access: { read: true, lead } as Parameters<typeof MovementInspectSheet>[0]["access"],
      reportContext: null, returnTo: "/admin/stock/activity", onClose: vi.fn(), onSuccess: vi.fn(),
    }));
    await sheet(true);
    expect(text()).toContain(line);
    if (href) expect([...document.querySelectorAll("a")].map((link) => link.getAttribute("href")).join(" ")).toContain(href);
    // Staff who can't correct get "Report a problem" instead.
    await sheet(false);
    expect(text()).not.toContain(line);
    expect(button("Report a problem")).toBeDefined();
  });

  it("keeps loading a filtered list until its page is full, then stops at Keep looking when nothing turns up", async () => {
    await show([row()], true, "CanLoadMore");
    expect(mock.loadMore).not.toHaveBeenCalled();
    await click(button("Staff")!);
    await type(document.querySelector<HTMLInputElement>('input[aria-label="Staff name or email"]')!, "des");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(mock.pageArgs.at(-1)).toEqual([nameOf(stock.listActivity), { branchId, actor: "des" }]);
    // One of 25 found: it goes on by itself.
    expect(mock.loadMore).toHaveBeenCalled();
    // 40 empty steps of 50 rows: it stops after 2,000 movements.
    for (let step = 0; step < 45; step++) {
      await show([], true, "LoadingMore");
      await show([], true, "CanLoadMore");
    }
    expect(mock.loadMore).toHaveBeenCalledTimes(40);
    expect(text()).toContain("No matches in the newest movements yet.");
    const steps = mock.loadMore.mock.calls.length;
    await show([], true, "CanLoadMore");
    expect(mock.loadMore).toHaveBeenCalledTimes(steps);
    await click(button("Keep looking")!);
    expect(mock.loadMore).toHaveBeenCalledTimes(steps + 1);
  }, 30_000);

  it("says it is looking, not that nothing was found, while a typed name has yet to be searched", async () => {
    await show([], true);
    // Nothing is filtered yet, so it doesn't blame filters.
    expect(text()).toContain("No stock movements yet.");
    expect(text()).not.toContain("these filters");
    await click(button("Staff")!);
    await type(document.querySelector<HTMLInputElement>('input[aria-label="Staff name or email"]')!, "des");
    expect(text()).not.toContain("No movements match these filters.");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(text()).toContain("No movements match these filters.");
  });

  it("stops by itself once the page is full", async () => {
    await show([], true, "CanLoadMore");
    await click(button("Staff")!);
    await type(document.querySelector<HTMLInputElement>('input[aria-label="Staff name or email"]')!, "des");
    await show(Array.from({ length: 25 }, (_, index) => row({ _id: `move_${index}` })), true, "CanLoadMore");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
    mock.loadMore.mockClear();
    await show(Array.from({ length: 25 }, (_, index) => row({ _id: `move_${index}` })), true, "CanLoadMore");
    expect(mock.loadMore).not.toHaveBeenCalled();
    await click(button("Load older movements")!);
    expect(mock.loadMore).toHaveBeenCalled();
  });
});

describe("Products", () => {
  const product = { _id: "prod_1", name: "Postcard set", status: "active", revision: 3, vatProfile: "standard", variantCount: 1, minPrice: 100, maxPrice: 100 };
  const unused = { onHand: 0, onOrder: 0, hasStock: false, hasReservations: false, inUse: false, openOrders: 0, partialOrders: false, partialVariants: false, variantCount: 1 };
  async function menu(label: string) {
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="Actions for Postcard set"]')!;
    await act(async () => { trigger.focus(); trigger.click(); });
    await click([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === label)!);
  }
  const show = async () => {
    mock.queries.set(nameOf(stock.access), { read: true, canManageProducts: true });
    mock.paginated.set(nameOf(stock.listProducts), { results: [product], status: "Exhausted" });
    await render(createElement(StockProductsView));
  };

  it("keeps the search and the tab in the URL, and reads them back after leaving", async () => {
    mock.params = new URLSearchParams("q=post&tab=draft");
    mock.path = "/admin/stock/products";
    await show();
    const box = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(box.value).toBe("post");
    expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Draft");
    await type(box, "card");
    expect(mock.replace).toHaveBeenLastCalledWith("/admin/stock/products?q=card&tab=draft", { scroll: false, ignoreBlocker: true, onlyWhileOn: "/admin/stock/products" });
    const active = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((tab) => tab.textContent === "Active")!;
    await act(async () => { active.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })); active.click(); });
    expect(mock.replace).toHaveBeenLastCalledWith("/admin/stock/products?q=card", { scroll: false, ignoreBlocker: true, onlyWhileOn: "/admin/stock/products" });
  });

  it("archives an unused product without a question, and Undo restores it", async () => {
    mock.read.mockReturnValue(unused);
    await show();
    await menu("Archive");
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(mutation(stock.archiveProduct)).toHaveBeenCalledExactlyOnceWith({ branchId, productId: "prod_1", expectedRevision: 3, onlyUnused: true });
    expect(text()).toContain("Archived Postcard set.");
    await click(button("Undo")!);
    expect(mutation(stock.restoreProduct)).toHaveBeenCalledWith({ branchId, productId: "prod_1", expectedRevision: 4 });
  });

  it("asks when the product is in use, also when stock arrives between the check and the archive", async () => {
    const used = { ...unused, inUse: true, hasStock: true, onHand: 2 };
    mock.read.mockReturnValueOnce(unused).mockReturnValue(used);
    const archive = mutation(stock.archiveProduct)
      .mockRejectedValueOnce(Object.assign(new Error("refused"), { data: { code: "STOCK_PRODUCT_IN_USE", message: "In use" } }));
    await show();
    await menu("Archive");
    const dialog = document.querySelector('[role="alertdialog"]')!;
    expect(dialog.textContent).toContain("Hides from new orders; open orders stay receivable.");
    expect(dialog.textContent).toContain("2 on hand at Beach shop");
    expect(archive).toHaveBeenCalledOnce();
    await click(button("Archive anyway")!);
    expect(archive).toHaveBeenLastCalledWith({ branchId, productId: "prod_1", expectedRevision: 3 });
  });

  it("says when only another branch still uses it, or customers hold some", async () => {
    mock.read.mockReturnValueOnce({ ...unused, inUse: true }).mockReturnValue({ ...unused, inUse: true, hasReservations: true });
    await show();
    await menu("Archive");
    expect(text()).toContain("It may still have stock or open orders at another branch");
    await click(button("Cancel")!);
    await menu("Archive");
    expect(text()).toContain("Some units are held for customers.");
    expect(text()).not.toContain("at another branch");
    expect(mutation(stock.archiveProduct)).not.toHaveBeenCalled();
  });

  it("says when a delivery is held or a request is waiting, also here", async () => {
    mock.read.mockReturnValue(unused);
    mock.waiting = { waiting: true, heldDelivery: true, requested: true, counting: false, unchecked: false };
    await show();
    await menu("Archive");
    expect(text()).toContain("A delivery of it is held for a decision at a branch.");
    expect(text()).toContain("A purchase request for it is still a draft, waiting for approval or not ordered yet.");
    expect(text()).not.toContain("at another branch");
  });

  it("asks while an open count includes it, naming the count and not another branch", async () => {
    mock.read.mockReturnValue(unused);
    mock.waiting = { waiting: true, heldDelivery: false, requested: false, counting: true, unchecked: false };
    await show();
    await menu("Archive");
    expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain("A stock count that is still open includes it.");
    expect(text()).not.toContain("at another branch");
    expect(mutation(stock.archiveProduct)).not.toHaveBeenCalled();
  });

  it.each([
    ["an unsent order or transfer has it", { unissued: true, unchecked: false }, "An order not yet issued, or a transfer not yet sent, includes it."],
    ["there was too much to check", { unissued: false, unchecked: true }, "There’s too much history to check, so we’re asking first."],
  ])("says when %s, without pointing at another branch", async (_name, drafts, sentence) => {
    mock.read.mockReturnValue(unused);
    mock.drafts = drafts;
    await show();
    await menu("Archive");
    expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain(sentence);
    expect(text()).not.toContain("at another branch");
    expect(mutation(stock.archiveProduct)).not.toHaveBeenCalled();
  });

  it("says in the history which of unit, pack or price range changed", async () => {
    const range = { minimum: 10_000, maximum: 20_000, deposit: 5_000, conditions: "By size" };
    mock.paginated.set(nameOf(stock.productHistory), { status: "Exhausted", results: [
      { _id: "a", targetType: "variant", targetId: "v", actorLabel: "lead@example.com", recordedAt: 1, revisionBefore: 1, revisionAfter: 2, categoryNames: {},
        before: { stockUnit: null, purchasePack: { label: "Box", size: 6 }, rangedPrice: null }, after: { stockUnit: "piece", purchasePack: { label: "Box", size: 12 }, rangedPrice: range } },
      { _id: "b", targetType: "variant", targetId: "v", actorLabel: "lead@example.com", recordedAt: 2, revisionBefore: 2, revisionAfter: 3, categoryNames: {},
        before: { rangedPrice: range }, after: { rangedPrice: { ...range, conditions: "By weight" } } },
    ] });
    await show();
    await menu("History");
    expect(text()).toContain("Stock unit— → piece");
    expect(text()).toContain("Purchase packBox × 6 → Box × 12");
    expect(text()).toContain("Price range— → ฿100 – ฿200 · Deposit per unit ฿50");
    expect(text()).toContain("฿100 – ฿200 · Deposit per unit ฿50 · terms changed");
    expect(text()).not.toContain("Variants updated");
  });

  const editor = (categories: { _id: string; name: string }[]) => {
    mock.queries.set(nameOf(stock.listCategories), categories);
    return render(createElement(ProductEditorSheet, { branchId, onClose: vi.fn(), onCloseAutoFocus: vi.fn(), onSaved: vi.fn() }));
  };

  it("asks for name, SKU and price first, with the rest under More and the category it will really get", async () => {
    await editor([{ _id: "bath", name: "Bath" }, { _id: "general", name: "General" }]);
    const fields = [...document.querySelectorAll<HTMLInputElement>("form input")].filter((input) => !input.closest("details"));
    expect(fields.map((input) => document.querySelector(`label[for="${input.id}"]`)?.textContent)).toEqual(["Product name", "SKU (optional)", "Price (THB)"]);
    const more = document.querySelector("details")!;
    expect(more.open).toBe(false);
    expect(more.querySelector("#prod-category")?.textContent).toContain("General");
    await type(fields[0], "Bamboo fan");
    await type(fields[1], "FAN-1");
    await type(fields[2], "120");
    await submit();
    expect(mutation(stock.saveProduct)).toHaveBeenCalledWith(expect.objectContaining({
      name: "Bamboo fan", categoryId: "general", vatProfile: "standard", variants: [expect.objectContaining({ label: "Standard", sku: "FAN-1", price: 12_000 })],
    }));
  });

  const enter = (input: Element) => {
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    act(() => { input.dispatchEvent(event); });
    return !event.defaultPrevented;
  };

  it("lets a typed Enter save the product, not a scanner's", async () => {
    mock.queries.set(nameOf(stock.listCategories), []);
    await render(createElement(StockKeyGuard, null, createElement(ProductEditorSheet, { branchId, onClose: vi.fn(), onCloseAutoFocus: vi.fn(), onSaved: vi.fn() })));
    const name = document.querySelector<HTMLInputElement>("#prod-name")!;
    expect(enter(name)).toBe(true);
    // A scanner: characters a few milliseconds apart, then Enter.
    for (const key of "88512345") act(() => { name.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
    expect(enter(name)).toBe(false);
  });

  it("creates and stays open for the next product, keeping category and VAT", async () => {
    mock.queries.set(nameOf(stock.listCategories), [{ _id: "general", name: "General" }]);
    mutation(stock.saveProduct).mockResolvedValue("product_1");
    const onSaved = vi.fn(), onAdded = vi.fn(), onClose = vi.fn();
    await render(createElement(ProductEditorSheet, { branchId, onClose, onCloseAutoFocus: vi.fn(), onSaved, onAdded }));
    const field = (id: string) => document.querySelector<HTMLInputElement>(id)!;
    for (const [index, product] of ["Bamboo fan", "Palm fan"].entries()) {
      await type(field("#prod-name"), product);
      await type(field('[id^="var-sku-"]'), `FAN-${index + 1}`);
      await type(field('[id^="var-price-"]'), "120");
      await click(button("Create and add another")!);
      await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
      expect(mutation(stock.saveProduct)).toHaveBeenLastCalledWith(expect.objectContaining({ name: product, categoryId: "general", vatProfile: "standard" }));
      expect([field("#prod-name").value, field('[id^="var-sku-"]').value, field('[id^="var-price-"]').value]).toEqual(["", "", ""]);
      expect(document.activeElement?.id).toBe("prod-name");
      expect(text()).toContain(`Created “${product}”. Add the next one.`);
    }
    expect(onAdded).toHaveBeenCalledTimes(2);
    expect(onSaved).not.toHaveBeenCalled();
    // Nothing is left unsaved, so Cancel closes without asking.
    await click(button("Cancel")!);
    expect(onClose).toHaveBeenCalled();
  });

  it("offers no add-another when editing a product", async () => {
    mock.queries.set(nameOf(stock.listCategories), []);
    mock.queries.set(nameOf(stock.getProduct), { product: { _id: "tote", name: "Tote bag", vatProfile: "standard", revision: 1 }, variants: [] });
    await render(createElement(ProductEditorSheet, { branchId, productId: "tote" as Id<"products">, onClose: vi.fn(), onCloseAutoFocus: vi.fn(), onSaved: vi.fn() }));
    expect(button("Save product")).toBeDefined();
    expect(button("Create and add another")).toBeUndefined();
  });

  it("names the category the server makes when there is none yet", async () => {
    await editor([{ _id: "bath", name: "Bath" }]);
    expect(document.querySelector("#prod-category")?.textContent).toBe("General");
  });

  it("opens More on a mistake in there, and shows the variants table once there are two", async () => {
    await editor([]);
    await type(document.querySelector<HTMLInputElement>("#prod-name")!, "Bamboo fan");
    await type(document.querySelector<HTMLInputElement>('[id^="var-price-"]')!, "120");
    await type(document.querySelector<HTMLInputElement>('[id^="var-pack-size-"]')!, "1");
    await submit();
    expect(document.querySelector("details")!.open).toBe(true);
    expect(mutation(stock.saveProduct)).not.toHaveBeenCalled();
    await click(button("Add variant")!);
    expect(document.querySelector("details")).toBeNull();
    expect(document.querySelector<HTMLInputElement>("#prod-name")!.value).toBe("Bamboo fan");
    expect(document.querySelectorAll('[id^="var-label-"]')).toHaveLength(2);
    expect(document.querySelector("#prod-category")).not.toBeNull();
  });
});
