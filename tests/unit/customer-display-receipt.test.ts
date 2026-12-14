// @vitest-environment happy-dom
import type { DisplayLine, DisplayOrderState } from "convex/shared/displayTypes";
import { IntlProvider } from "use-intl";
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "../../messages/display/en.json";
import { Screen } from "@/components/display/DisplayScreens";
import { diffRows } from "@/components/display/receipt-roll";

const line = (name: string, total: number, qty = 1): DisplayLine => ({ name, detail: null, qty, unitPrice: total / qty, price: total / qty, discount: 0, couponDiscount: 0, total, deposit: 0 });

describe("receipt row diff", () => {
  it("finds new, changed and removed rows by position and name", () => {
    const tea = line("Tea", 8000);
    const scrub = line("Coconut scrub", 65000);
    expect(diffRows([], [tea])).toEqual({ added: [0], changed: [], removed: [] });
    expect(diffRows([tea], [tea, scrub])).toEqual({ added: [1], changed: [], removed: [] });
    expect(diffRows([tea, scrub], [line("Tea", 16000, 2), scrub])).toEqual({ added: [], changed: [0], removed: [] });
    expect(diffRows([tea, scrub], [tea])).toEqual({ added: [], changed: [], removed: [1] });
    // No ids on the display: a row that moves up counts as new where it lands.
    expect(diffRows([tea, scrub], [scrub])).toEqual({ added: [0], changed: [], removed: [0, 1] });
  });
});

const shared = { businessName: "Auralis Cove Retreat", customerFirstName: "Kai", orderNumber: 418, currency: "THB" };
const order = (lines: DisplayLine[]): Extract<DisplayOrderState, { state: "order" }> => {
  const total = lines.reduce((sum, row) => sum + row.total, 0);
  return { ...shared, state: "order", lines, subtotal: total, discount: 0, coupon: null, deposit: 0, total, vat: 0, due: total, activeAt: Date.now() };
};
const paid = (lines: DisplayLine[]): Extract<DisplayOrderState, { state: "paid" }> => {
  const total = lines.reduce((sum, row) => sum + row.total, 0);
  return { ...shared, state: "paid", lines, total, vat: Math.round((total * 7) / 107), amountPaid: total, receiptNumber: 418, paidAt: Date.now(), coupon: null };
};

let root: Root;
let media: Set<string>;
let frames: FrameRequestCallback[];
/** Runs the animation frames queued so far: each prints at most one more row. */
const nextFrame = () => act(async () => frames.splice(0).forEach((frame) => frame(performance.now())));
const show = (state: DisplayOrderState) =>
  act(async () => root.render(createElement(IntlProvider, { locale: "en", messages, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>, createElement(Screen, { state }))));
const rows = () => [...document.querySelectorAll(".receipt-paper ol li")];
const paper = () => document.querySelector(".receipt-paper");
const text = () => document.body.textContent ?? "";
const doneButton = () => [...document.querySelectorAll("button")].find((button) => button.textContent?.includes("Done"));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  media = new Set();
  frames = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((frame) => frames.push(frame));
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
  vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
    matches: media.has(query), media: query, onchange: null,
    addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false,
  }) as unknown as MediaQueryList);
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById("root")!);
});

afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("customer display receipt", () => {
  it("feeds new rows in one at a time", async () => {
    await show(order([line("Thai massage 90", 180000)]));
    // The rows there when the screen opens show at once.
    expect(rows()).toHaveLength(1);
    await show(order([line("Thai massage 90", 180000), line("Sun cream", 39000), line("Coconut scrub", 65000)]));
    expect(rows()).toHaveLength(1);
    await nextFrame();
    expect(rows()).toHaveLength(2);
    await nextFrame();
    expect(rows()).toHaveLength(3);
    expect(rows().map((row) => row.textContent)).toEqual(["Thai massage 90฿1,800", "Sun cream฿390", "Coconut scrub฿650"]);
  });

  it("with reduced motion, shows the finished paper at once", async () => {
    media.add("(prefers-reduced-motion: reduce)");
    const lines = [line("Thai massage 90", 180000), line("Sun cream", 39000)];
    await show(order(lines.slice(0, 1)));
    await show(order(lines));
    expect(rows()).toHaveLength(2);
    await show(paid(lines));
    expect(rows()).toHaveLength(2);
    expect(paper()?.textContent).toContain("Total฿2,190");
    expect(paper()?.textContent).toContain("Receipt R-000418");
    expect(paper()?.textContent).toContain("Paid");
    expect(paper()?.hasAttribute("data-cut")).toBe(true);
    expect(document.querySelector('[aria-current="step"]')).toBeNull();
    expect(text()).toContain("ReceiptR-000418");
  });

  it("updates a row in place when its quantity changes", async () => {
    await show(order([line("Sun cream", 39000), line("Tea", 8000)]));
    const [first] = rows();
    await show(order([line("Sun cream", 78000, 2), line("Tea", 8000)]));
    expect(rows()[0]).toBe(first);
    expect(first.textContent).toBe("Sun cream2 × ฿390฿780");
    expect(rows()).toHaveLength(2);
  });

  it("prints the paid rows, cuts the paper and only then offers Done", async () => {
    media.add("(any-pointer: coarse)");
    const lines = [line("Tea", 8000)];
    await show(order(lines));
    await show(paid(lines));
    expect(paper()?.hasAttribute("data-cut")).toBe(false);
    expect(doneButton()).toBeUndefined();
    for (let i = 0; i < 10 && !paper()?.hasAttribute("data-cut"); i++) await nextFrame();
    expect(paper()?.hasAttribute("data-cut")).toBe(true);
    expect(paper()?.textContent).toContain("Total฿80");
    expect(document.querySelector("[data-stamp]")?.textContent).toBe("Paid");
    expect(doneButton()).toBeDefined();
  });

  it("goes back to Welcome on Done and stays there until the next order", async () => {
    media.add("(prefers-reduced-motion: reduce)");
    media.add("(any-pointer: coarse)");
    const lines = [line("Tea", 8000)];
    const thanks = paid(lines);
    await show(thanks);
    expect(text()).toContain("Thank you, Kai");
    await act(async () => doneButton()!.click());
    expect(text()).toContain("Welcome");
    expect(paper()).toBeNull();
    await show({ ...thanks });
    expect(paper()).toBeNull();
    await show({ ...order([line("Juice", 12000)]), orderNumber: 419 });
    expect(rows().map((row) => row.textContent)).toEqual(["Juice฿120"]);
  });

  it("shows Done on touch screens and a countdown elsewhere", async () => {
    media.add("(prefers-reduced-motion: reduce)");
    media.add("(any-pointer: coarse)");
    await show(paid([line("Tea", 8000)]));
    expect(doneButton()?.textContent).toMatch(/^Done\d:\d\d$/);
    expect(text()).not.toContain("Back to Welcome in");

    media.delete("(any-pointer: coarse)");
    act(() => root.unmount());
    root = createRoot(document.getElementById("root")!);
    await show(paid([line("Tea", 8000)]));
    expect(document.querySelector("button")).toBeNull();
    expect(text()).toContain("Back to Welcome in 3:00");
  });

  it("keeps the whitelist: no payment method on the paper or the panel", async () => {
    media.add("(prefers-reduced-motion: reduce)");
    await show(paid([line("Tea", 8000)]));
    expect(text()).not.toMatch(/cash|card|transfer|promptpay/i);
  });
});
