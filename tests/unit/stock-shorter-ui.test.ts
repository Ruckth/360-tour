// @vitest-environment happy-dom
import { IntlProvider } from "use-intl";
import commerce from "../../messages/commerce/en.json";
import { ConvexError } from "convex/values";
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { CostMethodPicture } from "@/components/stock/CostMethodPicture";
import { methodResult } from "@/components/stock/cost-method-example";
import { PasteProductsSheet } from "@/components/stock/PasteProductsSheet";
import { ProductsBulkBar } from "@/components/stock/ProductsBulkBar";
import { ReorderPointDialog } from "@/components/stock/ReorderPointDialog";
import { StockLevelsList } from "@/components/stock/StockLevelsList";
import { hasDirtyUnsavedGuard } from "@/hooks/use-unsaved-guard";
import type { ComponentProps } from "react";

const branchId = "branch_1" as Id<"branches">;
const mock = vi.hoisted(() => ({ answers: new Map<string, unknown>(), pages: new Map<string, unknown[]>(), once: vi.fn(), writes: new Map<string, ReturnType<typeof vi.fn>>() }));
const stock = api.commerce.stock;
const write = (name: string) => {
  if (!mock.writes.has(name)) mock.writes.set(name, vi.fn(async () => undefined));
  return mock.writes.get(name)!;
};
const answer = (args: unknown, name: string) => {
  const value = mock.answers.get(name);
  return typeof value === "function" ? value(args) : value;
};
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: async (ref: FunctionReference<"query">, args: unknown) => mock.once(getFunctionName(ref), args) }),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => args === "skip" ? undefined : answer(args, getFunctionName(ref)),
  useQueries: () => ({}),
  usePaginatedQuery: (ref: FunctionReference<"query">) => ({ results: mock.pages.get(getFunctionName(ref)) ?? [], status: "Exhausted", loadMore: vi.fn() }),
  useMutation: (ref: FunctionReference<"mutation">) => write(getFunctionName(ref)),
}));
vi.mock("@/platform/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePageSearchParams: () => new URLSearchParams(), useSearchParams: () => new URLSearchParams(), usePathname: () => "/admin/stock/products",
}));

let root: Root, host: HTMLDivElement;
beforeEach(() => {
  mock.answers.clear(); mock.pages.clear(); mock.writes.clear(); mock.once.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const render = (node: ReactNode) => act(async () => root.render(createElement(IntlProvider, { locale: "en", messages: commerce } as unknown as ComponentProps<typeof IntlProvider>, createElement(ConfirmProvider, null, node))));
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === label || item.getAttribute("aria-label") === label);
const press = async (label: string) => {
  const target = button(label);
  if (!target) throw new Error(`No button “${label}” in: ${[...document.querySelectorAll("button")].map((item) => item.getAttribute("aria-label") ?? item.textContent).join(" | ")}`);
  await act(async () => target.click());
};
const fill = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
  field.focus();
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 300)); });

const PASTED = "Balm\t290\tSpa\nCap\tcheap\nMug\t90\nSoap\t45\tNew group";
async function openPaste(onAdded = vi.fn()) {
  mock.answers.set(getFunctionName(stock.listCategories), [{ _id: "cat_1", name: "Spa" }]);
  mock.answers.set(getFunctionName(stock.pastedProducts), ({ rows }: { rows: { name: string }[] }) => rows.map(({ name }) => ({ nameTaken: name === "Mug", barcodeOn: null })));
  await render(createElement(PasteProductsSheet, { branchId, onClose: vi.fn(), onCloseAutoFocus: vi.fn(), onAdded }));
  await fill(document.querySelector<HTMLTextAreaElement>("#paste-products")!, PASTED);
  await settle();
  return onAdded;
}

it("pasting: adds the good rows as drafts and keeps every other row with its reason", async () => {
  const onAdded = await openPaste();
  const rows = () => [...document.querySelectorAll('ul[aria-label="Products in this list"] li')].map((row) => row.textContent);
  expect(rows()).toEqual(["Balm฿290Spa", "Cap—“cheap” is not a price", "Mug฿90Already in Products", "Soap฿45New group · new category"]);
  expect(document.body.textContent).toContain("2 not ready");
  await press("Add 2 drafts");
  expect(write(getFunctionName(stock.addProductDrafts))).toHaveBeenCalledWith({ branchId, operationKey: expect.any(String), rows: [{ name: "Balm", price: 29_000, category: "Spa" }, { name: "Soap", price: 4_500, category: "New group" }] });
  expect(onAdded).toHaveBeenCalledWith(2, 2);
  expect(document.querySelector<HTMLTextAreaElement>("#paste-products")!.value).toBe("Cap\tcheap\nMug\t90");
});

it("pasting: a lost answer is sent again with the same key and nothing typed is lost", async () => {
  const add = write(getFunctionName(stock.addProductDrafts));
  add.mockRejectedValueOnce(new Error("lost"));
  const onAdded = await openPaste();
  await press("Add 2 drafts");
  expect(onAdded).not.toHaveBeenCalled();
  expect(document.querySelector<HTMLTextAreaElement>("#paste-products")!.value).toBe(PASTED);
  await press("Add 2 drafts");
  expect(add.mock.calls[1][0].operationKey).toBe(add.mock.calls[0][0].operationKey);
  expect(onAdded).toHaveBeenCalledOnce();
});

const products = (count: number) => Array.from({ length: count }, (_, index) => ({ _id: `prod_${index}`, name: `Item ${index}`, revision: 3, categoryId: index % 2 ? "cat_1" : "cat_2" }));
type BarProps = ComponentProps<typeof ProductsBulkBar>;
async function openBar(rows: ReturnType<typeof products>, status: BarProps["status"] = "active") {
  const props = { show: vi.fn(), fail: vi.fn(), onDone: vi.fn() };
  mock.answers.set(getFunctionName(stock.listCategories), [{ _id: "cat_1", name: "Spa" }]);
  const nothing = { onHand: 0, openOrders: 0, hasStock: false, hasReservations: false, partialVariants: false, inUse: false };
  mock.once.mockImplementation((name: string, { productId }: { productId: string }) => name === getFunctionName(stock.productArchiveImpact)
    ? productId === "prod_1" ? { ...nothing, onHand: 7, hasStock: true, openOrders: 2, inUse: true } : nothing
    : name === getFunctionName(stock.productArchiveWaiting) ? { heldDelivery: false, requested: false, counting: productId === "prod_2", waiting: productId === "prod_2", unchecked: false }
    : { unissued: false, unchecked: false });
  await render(createElement(ProductsBulkBar, { branchId, branchName: "Beach", status, products: rows as unknown as BarProps["products"], allSelected: true, onToggleAll: vi.fn(), onClose: vi.fn(), ...props }));
  return props;
}
const update = () => write(getFunctionName(stock.updateProducts));

it("archiving many: names what still has stock first, archives nothing until agreed, then sends parts of ten", async () => {
  const props = await openBar(products(12));
  await press("Archive");
  const dialog = document.querySelector('[role="alertdialog"]')!;
  expect(dialog.textContent).toContain("Archive 12 products?");
  expect([...dialog.querySelectorAll('[role="listitem"]')].map((row) => row.textContent)).toEqual(["Item 17 on hand · 2 open orders", "Item 2an open count"]);
  expect(dialog.textContent).toContain("The other 10 have no stock or orders.");
  await press("Cancel");
  expect(update()).not.toHaveBeenCalled();
  await press("Archive");
  await press("Archive anyway");
  expect(update().mock.calls.map(([args]) => [args.products.length, args.change.kind])).toEqual([[10, "archive"], [2, "archive"]]);
  expect(update().mock.calls[0][0].products[0]).toEqual({ productId: "prod_0", expectedRevision: 3 });
  expect(props.onDone).toHaveBeenCalledOnce();
  expect(props.show).toHaveBeenCalledWith("Archived 12 products.", expect.anything());
});

it("archiving many: says how far it got when a part fails, and archived drafts get no Undo that would sell them", async () => {
  const props = await openBar(products(12));
  update().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ConvexError({ code: "STALE", message: "Item 11 changed. Look again." }));
  await press("Archive");
  await press("Archive anyway");
  // Said where the person looks, with Undo for the ten.
  expect(props.show).toHaveBeenCalledWith("10 of 12 are done. Item 11 changed. Look again.", expect.objectContaining({ label: "Undo" }), "error");
  expect(props.onDone).not.toHaveBeenCalled();
  update().mockReset();
  await (props.show.mock.calls[0][1] as { run: () => Promise<void> }).run();
  expect(update().mock.calls.map(([args]) => [args.products.length, args.products[0].expectedRevision, args.change.kind])).toEqual([[10, 4, "restore"]]);
  await act(async () => root.unmount());
  root = createRoot(host);
  update().mockReset();
  const drafts = await openBar(products(1), "draft");
  await press("Put on sale");
  expect(update()).toHaveBeenCalledWith({ branchId, products: [{ productId: "prod_0", expectedRevision: 3 }], change: { kind: "sell" } });
  expect(drafts.show).toHaveBeenCalledWith("1 product on sale.");
});

/** The server's rule: a part is taken whole or not at all, and a product at another revision refuses it. */
function serverOf(rows: ReturnType<typeof products>) {
  const at = new Map(rows.map((row) => [row._id, { revision: row.revision, status: "active", categoryId: row.categoryId }]));
  type Part = { products: { productId: string; expectedRevision: number }[]; change: { kind: string; categoryId?: string } };
  const take = ({ products: part, change }: Part) => {
    if (part.length > 10 || part.some((row) => at.get(row.productId)!.revision !== row.expectedRevision)) throw new ConvexError({ code: "STALE_STOCK_PRODUCT", message: "This product changed." });
    for (const row of part) {
      const now = at.get(row.productId)!;
      at.set(row.productId, { revision: now.revision + 1, status: change.kind === "archive" ? "archived" : change.kind === "restore" ? "active" : now.status, categoryId: change.categoryId ?? now.categoryId });
    }
  };
  update().mockReset();
  update().mockImplementation(async (part: Part) => take(part));
  const others = mock.once.getMockImplementation()!;
  mock.once.mockImplementation((name: string, args: { productId: string }) => name === getFunctionName(stock.getProduct) ? { product: { _id: args.productId, ...at.get(args.productId) } } : others(name, args));
  return { at, take, touch: (id: string) => at.set(id, { ...at.get(id)!, revision: at.get(id)!.revision + 1 }) };
}
type Undo = { run: () => Promise<void>; retryOnError?: boolean };
const said = (undo: Undo) => undo.run().then(() => "", (cause: Error) => cause.message);

it("undo of many: a colleague changed one, the others go back, and the words say which didn't", async () => {
  const rows = products(12).map((row) => ({ ...row, status: "active" }));
  const props = await openBar(rows);
  const server = serverOf(rows);
  await press("Archive");
  await press("Archive anyway");
  const undo = props.show.mock.calls[0][1] as Undo;
  server.touch("prod_11");
  expect(await said(undo)).toBe("11 of 12 are back. Someone changed the rest since: Item 11.");
  expect(undo.retryOnError).toBe(false);
  expect([...server.at.values()].filter((row) => row.status === "active")).toHaveLength(11);
});

it.each([["never arrived", false], ["got through without an answer", true]])("undo of many: a part that %s is finished by a second tap, and no part goes back twice", async (_, arrived) => {
  const rows = products(23).map((row) => ({ ...row, status: "active" }));
  const props = await openBar(rows);
  const server = serverOf(rows);
  await press("Archive");
  await press("Archive anyway");
  const undo = props.show.mock.calls[0][1] as Undo;
  let calls = 0;
  update().mockImplementation(async (part: Parameters<typeof server.take>[0]) => {
    calls += 1;
    if (calls !== 2 || arrived) server.take(part);
    if (calls === 2) throw new Error("no answer");
  });
  expect(await said(undo)).toMatch(/^10 of 23 are back\. /);
  expect(undo.retryOnError).toBe(true);
  expect(await said(undo)).toBe("");
  expect([...server.at.values()].map((row) => [row.status, row.revision])).toEqual(rows.map(() => ["active", 5]));
});

it("putting many drafts on sale asks first, since nothing takes them off again; one goes at once", async () => {
  await openBar(products(3), "draft");
  await press("Put on sale");
  expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain("Put 3 products on sale?");
  expect(update()).not.toHaveBeenCalled();
  await press("Put 3 on sale");
  expect(update().mock.calls.map(([args]) => [args.products.length, args.change.kind])).toEqual([[3, "sell"]]);
});

it("pasting a whole price list again: the lines the shop has give their place to the next fifty", async () => {
  mock.answers.set(getFunctionName(stock.listCategories), [{ _id: "cat_1", name: "Spa" }]);
  mock.answers.set(getFunctionName(stock.pastedProducts), ({ rows }: { rows: { name: string }[] }) => rows.map(({ name }) => ({ nameTaken: Number(name.split(" ")[1]) < 120, barcodeOn: null })));
  await render(createElement(PasteProductsSheet, { branchId, onClose: vi.fn(), onCloseAutoFocus: vi.fn(), onAdded: vi.fn() }));
  await fill(document.querySelector<HTMLTextAreaElement>("#paste-products")!, Array.from({ length: 250 }, (_, index) => `Product ${index}\t100`).join("\n"));
  await settle();
  expect(button("Add 50 drafts")!.disabled).toBe(false);
  const lines = [...document.querySelectorAll('ul[aria-label="Products in this list"] li')].map((line) => line.textContent);
  expect(lines[119]).toBe("Product 119฿100Already in Products");
  expect(lines[120]).toBe("Product 120฿100General");
  expect(lines[170]).toBe("Product 170฿100Goes in after the first 50");
  // Only so many are drawn; the footer counts them all.
  expect(lines.slice(200)).toEqual(["and 50 more lines"]);
  expect(document.body.textContent).toContain("200 not ready");
});

const row = (id: string, over: Record<string, unknown> = {}) => ({ variantId: id, productName: id, label: "Standard", onHand: 4, reorderPointRevision: 1, use: { used: 42, days: 30 }, ...over });
const setPoint = () => write(getFunctionName(stock.setReorderPoint));
const box = (id: string) => document.querySelector<HTMLInputElement>(`#level-${id}`)!;
const enter = (field: HTMLElement) => act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
async function openLevels(rows: ReturnType<typeof row>[], onClose = vi.fn()) {
  mock.pages.set(getFunctionName(stock.listBalances), rows);
  await render(createElement(StockLevelsList, { branchId, onClose }));
  return onClose;
}

it("reorder points: Done stays on a number that can't be saved, and leaving the page asks about it", async () => {
  const onClose = await openLevels([row("Balm", { reorderPoint: 5 }), row("Cap", { reorderPoint: 18 })]);
  expect(hasDirtyUnsavedGuard()).toBe(false);
  await fill(box("Cap"), "1.5");
  expect(hasDirtyUnsavedGuard()).toBe(true);
  await act(async () => box("Cap").blur());
  await press("Done");
  expect(onClose).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(box("Cap"));
  await fill(box("Cap"), "20");
  expect(hasDirtyUnsavedGuard()).toBe(false);
  await act(async () => box("Cap").blur());
  await press("Done");
  expect(onClose).toHaveBeenCalledOnce();
});

it("reorder points: Back with the cursor still in the box saves the number, once", async () => {
  await openLevels([row("Balm", { reorderPoint: 5 }), row("Cap", { reorderPoint: 18 })]);
  await fill(box("Balm"), "12");
  // Reload has no time to save: the browser asks.
  const reload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(reload);
  expect(reload.defaultPrevented).toBe(true);
  await render(null);
  expect(setPoint().mock.calls).toEqual([[{ branchId, variantId: "Balm", quantity: 12, expectedRevision: 1 }]]);
  const later = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(later);
  expect(later.defaultPrevented).toBe(false);
});

it("reorder points: Next saves the box and goes to the one below; an unchanged box sends nothing", async () => {
  await openLevels([row("Balm", { reorderPoint: 5 }), row("Cap", { reorderPoint: 18 }), row("Mug", { use: { used: 0, days: 30 } }), row("Oil", { reorderPoint: 3, use: { used: 0, days: 30 } })]);
  expect(host.textContent).toContain("Suggestions cover 14 days of use.");
  expect(host.textContent).toContain("used 42 in 30 days");
  expect(host.textContent!.match(/not used in 30 days/g)).toHaveLength(1);
  await fill(box("Balm"), "12");
  await enter(box("Balm"));
  expect(document.activeElement).toBe(box("Cap"));
  expect(setPoint()).toHaveBeenCalledWith({ branchId, variantId: "Balm", quantity: 12, expectedRevision: 1 });
  await enter(box("Cap"));
  expect(document.activeElement).toBe(box("Mug"));
  expect(setPoint()).toHaveBeenCalledOnce();
  await fill(box("Mug"), "1.5");
  await act(async () => box("Mug").blur());
  expect(setPoint()).toHaveBeenCalledOnce();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Reorder point");
  expect(box("Mug").value).toBe("1.5");
});

it("reorder points: one tap takes the suggestion, and a level set elsewhere is never written over", async () => {
  await openLevels([row("Balm", { reorderPoint: 5 }), row("Cap", { reorderPoint: 18 })]);
  expect(button("Set Cap to 20")).toBeUndefined();
  await press("Set Balm to 20");
  expect(setPoint()).toHaveBeenCalledWith({ branchId, variantId: "Balm", quantity: 20, expectedRevision: 1 });
  setPoint().mockClear();
  await fill(box("Cap"), "9");
  await openLevels([row("Balm", { reorderPoint: 20, reorderPointRevision: 2 }), row("Cap", { reorderPoint: 30, reorderPointRevision: 2 })]);
  await act(async () => box("Cap").blur());
  expect(setPoint()).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Someone set this to 30 meanwhile.");
  await press("Use mine");
  expect(setPoint()).toHaveBeenCalledWith({ branchId, variantId: "Cap", quantity: 9, expectedRevision: 2 });
});

it.each(["30", "5"])("reorder points: a number typed while the last one is being saved goes after it (%s)", async (second) => {
  await openLevels([row("Balm", { reorderPoint: 5 }), row("Cap", { reorderPoint: 18 })]);
  let answered: (revision: number) => void = () => {};
  setPoint().mockImplementationOnce(() => new Promise<number>((done) => { answered = done; }));
  await fill(box("Balm"), "20");
  await act(async () => box("Balm").blur());
  await fill(box("Balm"), second);
  await act(async () => box("Balm").blur());
  // Convex shows a write on the page before it answers the call.
  await openLevels([row("Balm", { reorderPoint: 20, reorderPointRevision: 2 }), row("Cap", { reorderPoint: 18 })]);
  expect(host.textContent).not.toContain("meanwhile");
  expect(setPoint()).toHaveBeenCalledOnce();
  await act(async () => answered(2));
  expect(setPoint()).toHaveBeenLastCalledWith({ branchId, variantId: "Balm", quantity: Number(second), expectedRevision: 2 });
  expect(setPoint()).toHaveBeenCalledTimes(2);
});

it("reorder points: a number still being typed stays in its box when the last one is saved", async () => {
  await openLevels([row("Balm", { reorderPoint: 5 })]);
  let answered: (revision: number) => void = () => {};
  setPoint().mockImplementationOnce(() => new Promise<number>((done) => { answered = done; }));
  await fill(box("Balm"), "20");
  await act(async () => box("Balm").blur());
  await fill(box("Balm"), "3");
  await openLevels([row("Balm", { reorderPoint: 20, reorderPointRevision: 2 })]);
  await act(async () => answered(2));
  expect(box("Balm").value).toBe("3");
  expect(host.textContent).not.toContain("meanwhile");
  await act(async () => box("Balm").blur());
  expect(setPoint()).toHaveBeenLastCalledWith({ branchId, variantId: "Balm", quantity: 3, expectedRevision: 2 });
});

it("reorder points: “Far from real use” lists the points that don't fit", async () => {
  await openLevels([row("Balm", { reorderPoint: 5 }), row("Cap", { reorderPoint: 18 }), row("Mug", { reorderPoint: 90 }), row("New", { use: { used: 3, days: 2 } }), row("Oil"), row("Water", { reorderPoint: 5, use: { used: 200, days: 5, busy: true } })]);
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="tab"], [role="radio"], button')].find((item) => item.textContent === "Far from real use")!.click());
  expect([...host.querySelectorAll("label")].map((label) => label.textContent)).toEqual(["Balm", "Mug", "Oil", "Water"]);
  expect(button("Set Water to 560")).toBeDefined();
});

it("the reorder point dialog says the real use and sets the suggestion in one tap", async () => {
  mock.answers.set(getFunctionName(stock.itemUse), { used: 42, days: 30 });
  setPoint().mockResolvedValue(2);
  const onSaved = vi.fn();
  await render(createElement(ReorderPointDialog, { branchId, item: { ...row("Balm"), reorderPoint: 5 } as unknown as ComponentProps<typeof ReorderPointDialog>["item"], onClose: vi.fn(), onSaved }));
  expect(document.body.textContent).toContain("Used 42 in 30 days.");
  await press("Set 20: 14 days of use");
  expect(setPoint()).toHaveBeenCalledWith({ branchId, variantId: "Balm", quantity: 20, expectedRevision: 1 });
  expect(onSaved).toHaveBeenCalledWith({ before: 5, after: 20, restore: expect.any(Function) });
});

it("the picture of the cost methods adds up under both, with the branch's own prices", async () => {
  expect(methodResult("fifo", [10_000, 12_000])).toEqual({ used: 30_000, left: 80_000, average: null });
  expect(methodResult("average", [10_000, 12_000])).toEqual({ used: 33_000, left: 77_000, average: 11_000 });
  mock.answers.set(getFunctionName(api.commerce.stockValuation.methodExample), { item: "Balm", label: "Standard", deliveries: [{ units: 5, cost: 20_000 }, { units: 5, cost: 30_000 }] });
  await render(createElement(CostMethodPicture, { branchId, method: "fifo" }));
  expect(host.textContent).toContain("Balm");
  expect(host.querySelectorAll("[data-sold]")).toHaveLength(3);
  expect(host.textContent).toContain("฿600");
  await render(createElement(CostMethodPicture, { branchId, method: "average" }));
  expect(host.querySelectorAll("[data-sold]")).toHaveLength(0);
  expect(host.textContent).toContain("฿750");
});
