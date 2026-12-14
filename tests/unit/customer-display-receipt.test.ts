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
  });

  it("doesn't count a row that only moved up as new", () => {
    const [a, b, c] = [line("Tea", 8000), line("Coconut scrub", 65000), line("Sun cream", 39000)];
    expect(diffRows([a, b, c], [b, c])).toEqual({ added: [], changed: [], removed: [0] });
    expect(diffRows([a, b, c], [a, c])).toEqual({ added: [], changed: [], removed: [1] });
    // Moved and changed at once: nothing to match it to, so it is new where it lands.
    expect(diffRows([a, b], [line("Coconut scrub", 130000, 2)])).toEqual({ added: [0], changed: [], removed: [0, 1] });
  });
});

const shared = { businessName: "Auralis Cove Retreat", customerFirstName: "Kai", orderNumber: 418, currency: "THB" };
type Order = Extract<DisplayOrderState, { state: "order" }>;
type Paid = Extract<DisplayOrderState, { state: "paid" }>;
const sum = (lines: DisplayLine[]) => lines.reduce((total, row) => total + row.total, 0);
const order = (lines: DisplayLine[]): Order => ({ ...shared, state: "order", lines, subtotal: sum(lines), discount: 0, coupon: null, deposit: 0, total: sum(lines), vat: 0, due: sum(lines), activeAt: Date.now() });
const paid = (lines: DisplayLine[], extra: Partial<Paid> = {}): Paid => ({
  ...shared, state: "paid", lines, total: sum(lines), vat: Math.round((sum(lines) * 7) / 107), amountPaid: sum(lines), receiptNumber: 418, paidAt: Date.now(), coupon: null, ...extra,
});
const IDLE: DisplayOrderState = { state: "idle", businessName: shared.businessName };

type FakeAnimation = { element: Element; keyframes: Keyframe[]; onfinish: (() => void) | null; cancelled: boolean; cancel: () => void };
let root: Root;
let media: Set<string>;
/** Queued animation frames by id; cancelling one drops it. */
let frames: Map<number, FrameRequestCallback>;
let frameId: number;
let animations: FakeAnimation[];
const realAnimate = Element.prototype.animate;

/** Runs the animation frames queued so far: each prints at most one more row. */
const nextFrame = () =>
  act(async () => {
    const due = [...frames.values()];
    frames.clear();
    due.forEach((frame) => frame(performance.now()));
  });
const isFeed = (animation: FakeAnimation) => String(animation.keyframes[0]?.transform).startsWith("translateY");
const feeds = () => animations.filter(isFeed);
const flashes = () => animations.filter((animation) => animation.element.hasAttribute("data-flash"));
/** Finishes the running paper feed, as the browser would after its duration: once per feed. */
const finishFeed = () =>
  act(async () =>
    feeds().forEach((feed) => {
      const done = feed.cancelled ? null : feed.onfinish;
      feed.onfinish = null;
      done?.();
    }),
  );
/** Lets the paper print everything it has waiting. */
const printAll = async () => {
  for (let i = 0; i < 12; i++) {
    await nextFrame();
    await finishFeed();
  }
};
const show = (state: DisplayOrderState) =>
  act(async () => root.render(createElement(IntlProvider, { locale: "en", messages, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>, createElement(Screen, { state }))));
const rows = () => [...document.querySelectorAll(".receipt-paper ol li")];
const paper = () => document.querySelector(".receipt-paper");
const text = () => document.body.textContent ?? "";
const doneButton = () => [...document.querySelectorAll("button")].find((button) => button.textContent?.includes("Done"));
const remount = () => {
  act(() => root.unmount());
  root = createRoot(document.getElementById("root")!);
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.sessionStorage.clear();
  media = new Set();
  frames = new Map();
  frameId = 0;
  animations = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((frame) => {
    frames.set(++frameId, frame);
    return frameId;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => void frames.delete(id));
  vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
    matches: media.has(query), media: query, onchange: null,
    addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false,
  }) as unknown as MediaQueryList);
  // happy-dom lays nothing out: give every row a height and record animations instead of running them.
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(40);
  Element.prototype.animate = function (this: Element, keyframes) {
    const animation: FakeAnimation = { element: this, keyframes: keyframes as Keyframe[], onfinish: null, cancelled: false, cancel: () => void (animation.cancelled = true) };
    animations.push(animation);
    return animation as unknown as Animation;
  };
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById("root")!);
});

afterEach(() => {
  act(() => root.unmount());
  Element.prototype.animate = realAnimate;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("customer display receipt", () => {
  it("shows the paper at once when the screen opens on an order (a reload)", async () => {
    await show(order([line("Thai massage 90", 180000), line("Sun cream", 39000)]));
    expect(rows()).toHaveLength(2);
    expect(feeds()).toHaveLength(0);
  });

  it("prints the first item of a fresh order", async () => {
    await show(IDLE);
    await show(order([line("Thai massage 90", 180000)]));
    expect(rows()).toHaveLength(0);
    await nextFrame();
    expect(rows()).toHaveLength(1);
    expect(feeds().map((feed) => feed.keyframes[0].transform)).toEqual(["translateY(40px)"]);
    expect(flashes()).toHaveLength(1);
  });

  it("shows a recalled order at once except its last row, which prints", async () => {
    await show(IDLE);
    await show(order([line("Tea", 8000), line("Juice", 12000), line("Towel", 10000)]));
    expect(rows()).toHaveLength(2);
    await nextFrame();
    expect(rows()).toHaveLength(3);
    expect(feeds()).toHaveLength(1);
  });

  it("feeds one row per finished feed, even when items arrive mid-feed", async () => {
    const lines = [line("Thai massage 90", 180000), line("Sun cream", 39000), line("Coconut scrub", 65000), line("Tea", 8000)];
    await show(order(lines.slice(0, 1)));
    await show(order(lines.slice(0, 2)));
    await nextFrame();
    expect(rows()).toHaveLength(2);
    // A scanner adds two more while the second row is still feeding: the feed runs on.
    await show(order(lines));
    await nextFrame();
    expect(rows()).toHaveLength(2);
    expect(feeds().filter((feed) => feed.cancelled)).toHaveLength(0);
    await finishFeed();
    await nextFrame();
    expect(rows()).toHaveLength(3);
    await finishFeed();
    await nextFrame();
    expect(rows()).toHaveLength(4);
    expect(feeds()).toHaveLength(3);
    expect(rows().map((row) => row.textContent)).toEqual(["Thai massage 90฿1,800", "Sun cream฿390", "Coconut scrub฿650", "Tea฿80"]);
  });

  it("keeps printing after a row is removed: a new item still prints", async () => {
    const [a, b, c, d] = [line("Tea", 8000), line("Juice", 12000), line("Towel", 10000), line("Sun cream", 39000)];
    await show(order([a, b, c]));
    await show(order([a, b]));
    await nextFrame();
    expect(rows()).toHaveLength(2);
    await show(order([a, b, d]));
    await printAll();
    expect(rows().map((row) => row.textContent)).toEqual(["Tea฿80", "Juice฿120", "Sun cream฿390"]);
  });

  it("keeps printing after a row is removed: paying prints the totals, stamps and cuts", async () => {
    media.add("(any-pointer: coarse)");
    const [a, b, c] = [line("Tea", 8000), line("Juice", 12000), line("Towel", 10000)];
    await show(order([a, b, c]));
    await show(order([a, b]));
    await nextFrame();
    await show(paid([a, b]));
    await printAll();
    expect(paper()?.hasAttribute("data-cut")).toBe(true);
    expect(document.querySelector("[data-stamp]")).not.toBeNull();
    expect(doneButton()).toBeDefined();
  });

  it("keeps printing when the row waiting for its frame is removed", async () => {
    const [a, b, c, d] = [line("Tea", 8000), line("Juice", 12000), line("Towel", 10000), line("Sun cream", 39000)];
    await show(order([a]));
    await show(order([a, b, c]));
    await nextFrame();
    await finishFeed();
    // Juice printed; Towel waits for its frame and is removed before it comes.
    expect(rows()).toHaveLength(2);
    await show(order([a, b]));
    await nextFrame();
    await show(order([a, b, d]));
    await printAll();
    expect(rows().map((row) => row.textContent)).toEqual(["Tea฿80", "Juice฿120", "Sun cream฿390"]);
  });

  it("still prints the waiting rows when a printed row above them is removed", async () => {
    const [tea, juice, towel, cream] = [line("Tea", 8000), line("Juice", 12000), line("Towel", 10000), line("Sun cream", 39000)];
    await show(order([tea]));
    await show(order([tea, juice, towel, cream]));
    await nextFrame();
    // Tea printed, Juice feeding, Towel and Sun cream waiting. Staff remove Tea.
    expect(rows().map((row) => row.textContent)).toEqual(["Tea฿80", "Juice฿120"]);
    await show(order([juice, towel, cream]));
    expect(rows().map((row) => row.textContent)).toEqual(["Juice฿120"]);
    const fed = feeds().length;
    await nextFrame();
    expect(rows().map((row) => row.textContent)).toEqual(["Juice฿120", "Towel฿100"]);
    expect(feeds()).toHaveLength(fed + 1);
    expect(flashes().at(-1)?.element.closest("li")).toBe(rows()[1]);
    await printAll();
    expect(rows().map((row) => row.textContent)).toEqual(["Juice฿120", "Towel฿100", "Sun cream฿390"]);
  });

  it("with reduced motion, shows the finished paper at once", async () => {
    media.add("(prefers-reduced-motion: reduce)");
    const lines = [line("Thai massage 90", 180000), line("Sun cream", 39000)];
    await show(IDLE);
    await show(order(lines.slice(0, 1)));
    expect(rows()).toHaveLength(1);
    await show(order(lines));
    expect(rows()).toHaveLength(2);
    await show(paid(lines));
    expect(rows()).toHaveLength(2);
    expect(paper()?.textContent).toContain("Total฿2,190");
    expect(paper()?.textContent).toContain("Receipt R-000418");
    expect(paper()?.hasAttribute("data-cut")).toBe(true);
    expect(document.querySelector('[aria-current="step"]')).toBeNull();
    expect(text()).toContain("ReceiptR-000418");
    expect(animations).toHaveLength(0);
  });

  it("updates a row in place when its quantity changes, flashing only that row", async () => {
    await show(order([line("Sun cream", 39000), line("Tea", 8000)]));
    const [first] = rows();
    await show(order([line("Sun cream", 78000, 2), line("Tea", 8000)]));
    expect(rows()[0]).toBe(first);
    expect(first.textContent).toBe("Sun cream2 × ฿390฿780");
    expect(flashes().map((flash) => flash.element.closest("li"))).toEqual([first]);
  });

  it("doesn't flash the rows that move up when a row is removed", async () => {
    await show(order([line("Tea", 8000), line("Coconut scrub", 65000), line("Sun cream", 39000)]));
    await show(order([line("Coconut scrub", 65000), line("Sun cream", 39000)]));
    expect(rows().map((row) => row.textContent)).toEqual(["Coconut scrub฿650", "Sun cream฿390"]);
    expect(flashes()).toHaveLength(0);
    expect(feeds()).toHaveLength(0);
  });

  it("prints the paid rows, cuts the paper and only then offers Done", async () => {
    media.add("(any-pointer: coarse)");
    const lines = [line("Tea", 8000)];
    await show(order(lines));
    await show(paid(lines));
    expect(paper()?.hasAttribute("data-cut")).toBe(false);
    expect(doneButton()).toBeUndefined();
    for (let i = 0; i < 10 && !paper()?.hasAttribute("data-cut"); i++) {
      await nextFrame();
      await finishFeed();
    }
    expect(paper()?.hasAttribute("data-cut")).toBe(true);
    expect(paper()?.textContent).toContain("Total฿80");
    expect(document.querySelector("[data-stamp]")?.textContent).toBe("Paid");
    expect(animations.some((animation) => animation.element.hasAttribute("data-stamp-mark"))).toBe(true);
    expect(doneButton()).toBeDefined();
  });

  it("prints the coupon and, worded as the order had it, the advance on the paper", async () => {
    media.add("(prefers-reduced-motion: reduce)");
    const pickup = { ...line("Pickup", 20000), deposit: 20000, depositSurplus: 10000 };
    await show(paid([pickup, line("Gift wrapping", 15000)], { amountPaid: 15000, coupon: { code: "DCNT-SPA-500", saving: 5000 } }));
    expect(paper()?.textContent).toContain("Coupon DCNT-SPA-500−฿50");
    expect(paper()?.textContent).toContain("Advance payment applied−฿200");
    remount();
    await show(paid([{ ...line("Pool villa", 300000), deposit: 100000 }], { amountPaid: 200000 }));
    expect(paper()?.textContent).toContain("Paid in advance−฿1,000");
  });

  it("goes back to Welcome on Done and stays there, across a reload, until the next order", async () => {
    media.add("(prefers-reduced-motion: reduce)");
    media.add("(any-pointer: coarse)");
    const thanks = paid([line("Tea", 8000)]);
    await show(thanks);
    expect(text()).toContain("Thank you, Kai");
    await act(async () => doneButton()!.click());
    expect(text()).toContain("Welcome");
    expect(paper()).toBeNull();
    await show({ ...thanks });
    expect(paper()).toBeNull();
    remount();
    await show({ ...thanks });
    expect(paper()).toBeNull();
    await show({ ...order([line("Juice", 12000)]), orderNumber: 419 });
    expect(rows().map((row) => row.textContent)).toEqual(["Juice฿120"]);
    expect(window.sessionStorage.length).toBe(0);
  });

  it("shows Done on touch screens and a countdown elsewhere", async () => {
    media.add("(prefers-reduced-motion: reduce)");
    media.add("(any-pointer: coarse)");
    await show(paid([line("Tea", 8000)]));
    expect(doneButton()?.textContent).toMatch(/^Done\d:\d\d$/);
    expect(text()).not.toContain("Back to Welcome in");

    media.delete("(any-pointer: coarse)");
    remount();
    await show(paid([line("Tea", 8000)]));
    expect(document.querySelector("button")).toBeNull();
    expect(text()).toContain("Back to Welcome in 3:00");
  });

  it("drains Done once over the time left", async () => {
    media.add("(any-pointer: coarse)");
    const lines = [line("Tea", 8000)];
    await show(paid(lines, { paidAt: Date.now() - 60_000 }));
    const drains = animations.filter((animation) => String(animation.keyframes[1]?.transform) === "scaleX(0)");
    expect(drains).toHaveLength(1);
    expect(Number(/scaleX\((.+)\)/.exec(String(drains[0].keyframes[0].transform))?.[1])).toBeCloseTo(2 / 3, 2);
  });
});
