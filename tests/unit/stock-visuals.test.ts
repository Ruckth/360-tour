// @vitest-environment happy-dom
import type { Id } from "convex/_generated/dataModel";
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CountRowExample } from "@/components/stock/CountExamples";
import { GoodsSplit } from "@/components/stock/GoodsSplit";
import { newRequestLine } from "@/components/stock/purchase-request-lines";
import { ShelfBar, shelfParts } from "@/components/stock/ShelfBar";
import { StockLineEditor } from "@/components/stock/StockLineEditor";
import commerce from "../../messages/commerce/en.json";

let root: Root;
const intl = { locale: "en", messages: commerce, timeZone: "Asia/Bangkok", children: null } satisfies ComponentProps<typeof IntlProvider>;
const render = (node: ReactNode) => act(async () => root.render(createElement(IntlProvider, intl, node)));
const part = (name: string) => document.querySelector<HTMLElement>(`[data-slot="shelf"] [data-part="${name}"]`);
const text = () => document.body.textContent ?? "";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const oil = { variantId: "var_1" as Id<"productVariants">, productName: "Massage oil", label: "250 ml", onHand: 2, onOrder: 3, reorderPoint: 12 };

it("draws the suggested order so that the bar ends just past the reorder point", () => {
  const draft = newRequestLine(oil);
  expect(draft).toMatchObject({ quantityText: "8", reorderPoint: 12, quantityHint: "Suggested 8" });
  const parts = shelfParts({ ...oil, thisOrder: 8 });
  expect(parts.onHand + parts.onOrder + parts.thisOrder).toBeCloseTo(100, 5);
  expect(parts.mark).toBeCloseTo((12 / 13) * 100, 5);
  // Whole cartons: 9 short becomes 12.
  const pack = newRequestLine({ ...oil, onOrder: 0, reorderPoint: 10, purchasePack: { label: "Carton of 6", size: 6 } });
  expect(pack).toMatchObject({ quantityText: "2", quantityHint: "Suggested 2 × Carton of 6 (12 units)" });
});

it("gives stock below zero no length, and an item without a reorder point no line", () => {
  expect(shelfParts({ onHand: -3, onOrder: 4, thisOrder: 10, reorderPoint: 10 })).toMatchObject({ onHand: 0 });
  expect(shelfParts({ onHand: 4 })).toEqual({ onHand: 100, onOrder: 0, thisOrder: 0, mark: null });
  expect(shelfParts({ onHand: 0 })).toEqual({ onHand: 0, onOrder: 0, thisOrder: 0, mark: null });
});

it("says its numbers once: written under the bar, or read out from it", async () => {
  await render(createElement(ShelfBar, { onHand: 2, onOrder: 3, thisOrder: 8, reorderPoint: 12, line: {} }));
  expect(document.querySelector('[role="img"]')!.getAttribute("aria-label")).toBe("2 on hand, 3 on order, 8 this order, Reorder at 12");
  expect(text()).toBe("");
  await render(createElement(ShelfBar, { onHand: 2, onOrder: 3, thisOrder: 8, reorderPoint: 12, line: {}, words: true }));
  expect(document.querySelector('[role="img"]')).toBeNull();
  expect([...document.querySelectorAll("li")].map((item) => item.textContent)).toEqual(["2 on hand", "3 on order", "8 this order", "Reorder at 12"]);
  expect(["onHand", "onOrder", "thisOrder", "mark"].every(part)).toBe(true);
});

it("moves with the typed quantity on a line that orders more, and isn't drawn on other lines", async () => {
  const line = { ...newRequestLine(oil), quantityText: "5" };
  await render(createElement(StockLineEditor, { lines: [line], onChange: () => {}, shelf: true }));
  expect(part("thisOrder")!.style.width).toBe(`${(5 / 12) * 100}%`);
  expect(text()).toContain("5 this order");
  expect(text()).not.toContain("On hand 2");
  await render(createElement(StockLineEditor, { lines: [{ ...line, quantityText: "x" }], onChange: () => {}, shelf: true }));
  expect(part("thisOrder")).toBeNull();
  await render(createElement(StockLineEditor, { lines: [line], onChange: () => {} }));
  expect(document.querySelector('[data-slot="shelf"]')).toBeNull();
  expect(text()).toContain("On hand 2");
});

it("says where delivered goods go, in the item's own unit", async () => {
  const split = (props: Omit<ComponentProps<typeof GoodsSplit>, "line">) => render(createElement(GoodsSplit, { line: { stockUnit: "ml" }, ...props }));
  await split({ due: 24, accepted: 20, rejected: 1, onHand: 3 });
  expect([...document.querySelectorAll("li")].map((item) => item.textContent)).toEqual(["20 ml into stock · 3 ml → 23 ml", "4 ml still due, 1 ml of it rejected"]);
  expect([...document.querySelectorAll<HTMLElement>("[data-tone]")].map((item) => item.style.flex)).toEqual(["20 1 0%", "4 1 0%"]);
  // Nothing typed: nothing to say. Without an order nothing was due, so there is no bar.
  await split({ due: 24, accepted: 0, rejected: 0 });
  expect(text()).toBe("");
  await split({ accepted: 5, onHand: 3 });
  expect(text()).toBe("5 ml into stock · 3 ml → 8 ml");
  expect(document.querySelector("[data-tone]")).toBeNull();
});

it("shows a counting row with the system's number only when the count isn't blind, and it can't be typed in", async () => {
  const row = (blind: boolean) => render(createElement(CountRowExample, { name: "Massage oil", onHand: 12, blind, label: "What counters see" }));
  await row(false);
  const example = document.querySelector('[data-testid="count-row-example"]')!;
  // Nothing that looks for the boxes to count in may find the drawn one.
  expect(example.querySelector("[data-count-entry]")).toBeNull();
  expect(example.textContent).toContain("System 12");
  expect(example.hasAttribute("inert")).toBe(true);
  await row(true);
  expect(example.textContent).not.toContain("12");
});
