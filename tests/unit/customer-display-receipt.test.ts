// @vitest-environment happy-dom
import type { DisplayLine, DisplayOrderState } from "convex/shared/displayTypes";
import { IntlProvider } from "use-intl";
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "../../messages/display/en.json";
import { Screen, type ReceiptLink } from "@/components/display/DisplayScreens";
import { buildQrMatrix } from "@/lib/qr-matrix";
import { diffRows, stillPrinted } from "@/components/display/receipt-roll";

const line = (name: string, total: number, qty = 1): DisplayLine => ({ name, detail: null, qty, unitPrice: total / qty, price: total / qty, discount: 0, couponDiscount: 0, total, deposit: 0 });

describe("receipt row diff", () => {
  it("finds new, changed and removed rows by position and name", () => {
    const tea = line("Tea", 8000);
    const scrub = line("Coconut scrub", 65000);
    expect(diffRows([], [tea])).toMatchObject({ added: [0], changed: [], removed: [] });
    expect(diffRows([tea], [tea, scrub])).toMatchObject({ added: [1], changed: [], removed: [] });
    expect(diffRows([tea, scrub], [line("Tea", 16000, 2), scrub])).toMatchObject({ added: [], changed: [0], removed: [] });
    expect(diffRows([tea, scrub], [tea])).toMatchObject({ added: [], changed: [], removed: [1] });
  });

  it("doesn't count a row that only moved up as new", () => {
    const [a, b, c] = [line("Tea", 8000), line("Coconut scrub", 65000), line("Sun cream", 39000)];
    expect(diffRows([a, b, c], [b, c])).toMatchObject({ added: [], changed: [], removed: [0] });
    expect(diffRows([a, b, c], [a, c])).toMatchObject({ added: [], changed: [], removed: [1] });
    // Moved and changed at once (a coupon share recalculated): the same row by name, changed where it lands.
    expect(diffRows([a, b], [line("Coconut scrub", 130000, 2)])).toMatchObject({ added: [], changed: [0], removed: [0] });
  });

  it("matches rows that moved and changed by name, in order, and names where each row came from", () => {
    const [a, b, c] = [line("Tea", 8000), line("Tea", 8000, 1), line("Juice", 12000)];
    const share = (row: DisplayLine, couponDiscount: number) => ({ ...row, couponDiscount, discount: couponDiscount, total: row.total - couponDiscount });
    expect(diffRows([line("Towel", 10000), a, c], [share(a, 500), share(c, 500)])).toMatchObject({ added: [], changed: [0, 1], removed: [0] });
    // Replaced in place: only that row is new.
    expect(diffRows([a, c, line("Towel", 10000)], [a, line("Sun cream", 39000), line("Towel", 10000)])).toMatchObject({ added: [1], changed: [], removed: [1] });
    expect(diffRows([a, b, c], [b, c]).removed).toEqual([1]);
  });

  it("keeps printed what is still there, up to the last printed row, and the footer while nothing follows it", () => {
    const [a, b, c, d] = [line("Tea", 8000), line("Juice", 12000), line("Towel", 10000), line("Sun cream", 39000)];
    const share = (row: DisplayLine) => ({ ...row, couponDiscount: 500, discount: 500, total: row.total - 500 });
    // Tea and Juice printed; Tea goes and the shares below change: Juice stays printed, the rest prints.
    expect(stillPrinted(diffRows([a, b, c, d], [share(b), share(c), share(d)]), 4, 2)).toBe(1);
    // A row replaced in place above the last printed one shows in place.
    expect(stillPrinted(diffRows([a, b, c], [a, d, c]), 3, 3)).toBe(3);
    // Two rows and three footer rows printed: the footer stays, unless a new row follows.
    expect(stillPrinted(diffRows([a, b], [a, b]), 2, 5)).toBe(5);
    expect(stillPrinted(diffRows([a, b], [a, b, c]), 2, 5)).toBe(2);
  });

  it("never gives a waiting row a printed row's place", () => {
    const share = (row: DisplayLine, couponDiscount: number) => ({ ...row, couponDiscount, discount: couponDiscount, total: row.total - couponDiscount });
    const [one, two] = [line("Tea", 8000), line("Tea", 16000, 2)];
    // Tea ×1 printed, Tea ×2 waiting. Staff remove Tea ×1 and the coupon shares change: Tea ×2 still waits.
    expect(diffRows([one, two], [share(two, 500)], 1)).toMatchObject({ from: [1], removed: [0] });
    expect(stillPrinted(diffRows([one, two], [share(two, 500)], 1), 2, 1)).toBe(0);
    // Changed by name alone, a waiting row of that name wins over a printed one.
    expect(diffRows([one, two], [line("Tea", 24000, 3)], 1)).toMatchObject({ from: [1], removed: [0] });
    // A new share on both, or on both and a new row, keeps them where they were.
    expect(diffRows([one, two], [share(one, 100), share(two, 200)], 1).from).toEqual([0, 1]);
    expect(diffRows([one, one], [share(one, 100), share(one, 100), line("Juice", 12000)], 1).from).toEqual([0, 1, null]);
  });
});

const shared = { businessName: "Auralis Cove Retreat", customerFirstName: "Kai", orderNumber: 418, currency: "THB" };
type Order = Extract<DisplayOrderState, { state: "order" }>;
type Paid = Extract<DisplayOrderState, { state: "paid" }>;
const sum = (lines: DisplayLine[]) => lines.reduce((total, row) => total + row.total, 0);
const order = (lines: DisplayLine[]): Order => ({ ...shared, state: "order", lines, subtotal: sum(lines), discount: 0, coupon: null, deposit: 0, total: sum(lines), vat: 0, due: sum(lines), activeAt: Date.now() });
const paid = (lines: DisplayLine[], extra: Partial<Paid> = {}): Paid => ({
  ...shared, state: "paid", lines, total: sum(lines), vat: Math.round((sum(lines) * 7) / 107), amountPaid: sum(lines), receiptNumber: 418, paidAt: Date.now(), coupon: null, receiptOnPhone: true, receiptOpened: false, ...extra,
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
/** Finishes the running paper feed (and the stamp landing), as the browser would after their duration: once each. */
const finishFeed = () =>
  act(async () =>
    animations.forEach((animation) => {
      const done = animation.cancelled ? null : animation.onfinish;
      animation.onfinish = null;
      done?.();
    }),
  );
/** Finishes only the running animations that `which` picks. */
const finish = (which: (animation: FakeAnimation) => boolean) =>
  act(async () =>
    animations.filter(which).forEach((animation) => {
      const done = animation.cancelled ? null : animation.onfinish;
      animation.onfinish = null;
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
const show = (state: DisplayOrderState, receiptLink?: ReceiptLink) =>
  act(async () => root.render(createElement(IntlProvider, { locale: "en", messages, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>, createElement(Screen, { state, receiptLink }))));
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
  vi.useRealTimers();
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

  it("keeps printing when a frame's row and a removal land in the same render", async () => {
    media.add("(any-pointer: coarse)");
    const [a, b, c, d] = [line("Tea", 8000), line("Juice", 12000), line("Towel", 10000), line("Sun cream", 39000)];
    await show(order([a]));
    await show(order([a, b, c, d]));
    await nextFrame();
    await finishFeed();
    // Tea and Juice printed; Towel's frame fires as a Convex update removes Tea, in one render.
    expect(rows()).toHaveLength(2);
    const fed = feeds().length;
    await act(async () => {
      const due = [...frames.values()];
      frames.clear();
      due.forEach((frame) => frame(performance.now()));
      root.render(createElement(IntlProvider, { locale: "en", messages, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>, createElement(Screen, { state: order([b, c, d]) })));
    });
    // Towel never fed before the removal: it prints now, then Sun cream.
    expect(rows().map((row) => row.textContent)).toEqual(["Juice฿120"]);
    await printAll();
    expect(rows().map((row) => row.textContent)).toEqual(["Juice฿120", "Towel฿100", "Sun cream฿390"]);
    expect(feeds()).toHaveLength(fed + 2);
    await show(paid([b, c, d]));
    await printAll();
    expect(paper()?.hasAttribute("data-cut")).toBe(true);
    expect(doneButton()).toBeDefined();
  });

  it("keeps the printed paper when a removal recalculates the coupon shares of the rows below", async () => {
    const share = (row: DisplayLine, couponDiscount: number) => ({ ...row, couponDiscount, discount: couponDiscount, total: row.total - couponDiscount });
    const [a, b, c, d] = [line("Tea", 8000), line("Juice", 12000), line("Towel", 10000), line("Sun cream", 39000)];
    await show(order([share(a, 1000)]));
    await show(order([share(a, 1000), share(b, 1000), share(c, 1000), share(d, 1000)]));
    await nextFrame();
    await finishFeed();
    // Tea and Juice printed, Towel and Sun cream waiting. Staff remove Tea: every share below changes.
    expect(rows()).toHaveLength(2);
    const fed = feeds().length;
    await show(order([share(b, 1500), share(c, 1500), share(d, 1500)]));
    // Juice stays on the paper and flashes its new price; it doesn't blank and feed again.
    expect(rows().map((row) => row.querySelector("p")?.textContent)).toEqual(["Juice"]);
    expect(feeds()).toHaveLength(fed);
    expect(flashes().at(-1)?.element.closest("li")).toBe(rows()[0]);
    await printAll();
    expect(rows().map((row) => row.querySelector("p")?.textContent)).toEqual(["Juice", "Towel", "Sun cream"]);
    expect(feeds()).toHaveLength(fed + 2);
  });

  it("prints a waiting row whose coupon share changed when a printed row of the same name goes", async () => {
    const share = (row: DisplayLine, couponDiscount: number) => ({ ...row, couponDiscount, discount: couponDiscount, total: row.total - couponDiscount });
    const [one, two] = [line("Tea", 8000), line("Tea", 16000, 2)];
    await show(order([share(one, 500)]));
    await show(order([share(one, 500), share(two, 1000)]));
    // Tea ×1 printed, Tea ×2 waiting. Staff remove Tea ×1 and the shares change.
    expect(rows()).toHaveLength(1);
    const fed = feeds().length;
    await show(order([share(two, 1500)]));
    expect(rows()).toHaveLength(0);
    await nextFrame();
    expect(rows().map((row) => row.querySelector("p")?.textContent)).toEqual(["Tea"]);
    expect(feeds()).toHaveLength(fed + 1);
  });

  it("replaces a row in place without printing the untouched rows below it again", async () => {
    const [a, b, c] = [line("Tea", 8000), line("Juice", 12000), line("Towel", 10000)];
    await show(order([a, b, c]));
    await show(order([a, line("Sun cream", 39000), c]));
    expect(rows().map((row) => row.textContent)).toEqual(["Tea฿80", "Sun cream฿390", "Towel฿100"]);
    expect(feeds()).toHaveLength(0);
    expect(flashes().map((flash) => flash.element.closest("li"))).toEqual([rows()[1]]);
  });

  it("cuts the paper and offers Done only once the stamp row has fed and the stamp has landed", async () => {
    media.add("(any-pointer: coarse)");
    const lines = [line("Tea", 8000)];
    await show(order(lines));
    await show(paid(lines));
    for (let i = 0; i < 10 && !document.querySelector("[data-stamp]"); i++) {
      await nextFrame();
      if (!document.querySelector("[data-stamp]")) await finishFeed();
    }
    expect(document.querySelector("[data-stamp]")).not.toBeNull();
    expect(paper()?.hasAttribute("data-cut")).toBe(false);
    expect(doneButton()).toBeUndefined();
    expect(document.querySelector('[aria-current="step"]')?.textContent).toContain("Receipt");
    // The feed lands first; the stamp is still coming down.
    await finish(isFeed);
    expect(paper()?.hasAttribute("data-cut")).toBe(false);
    expect(doneButton()).toBeUndefined();
    await finish((animation) => animation.element.hasAttribute("data-stamp-mark"));
    expect(paper()?.hasAttribute("data-cut")).toBe(true);
    expect(doneButton()).toBeDefined();
  });

  it("doesn't re-render the receipt on a scroll that changes nothing", async () => {
    await show(order([line("Tea", 8000), line("Juice", 12000)]));
    const viewport = paper()!.parentElement!;
    const renders = vi.mocked(window.matchMedia).mock.calls.length;
    await act(async () => {
      for (let i = 0; i < 5; i++) viewport.dispatchEvent(new Event("scroll"));
    });
    expect(vi.mocked(window.matchMedia).mock.calls.length).toBe(renders);
  });

  it("forgets Done when the next order starts, in memory as in storage", async () => {
    media.add("(prefers-reduced-motion: reduce)");
    media.add("(any-pointer: coarse)");
    const thanks = paid([line("Tea", 8000)]);
    await show(thanks);
    await act(async () => doneButton()!.click());
    await show({ ...order([line("Juice", 12000)]), orderNumber: 419 });
    // The till goes back to the paid order (the new one was dropped): as after a reload, it shows.
    await show({ ...thanks });
    expect(paper()).not.toBeNull();
    remount();
    await show({ ...thanks });
    expect(paper()).not.toBeNull();
  });

  it("never draws Done's bar wider than full when the display's clock runs behind", async () => {
    media.add("(any-pointer: coarse)");
    await show(paid([line("Tea", 8000)], { paidAt: Date.now() + 60_000 }));
    const drains = animations.filter((animation) => String(animation.keyframes[1]?.transform) === "scaleX(0)");
    expect(drains.map((drain) => drain.keyframes[0].transform)).toEqual(["scaleX(1)"]);
  });
});

describe("receipt on phone", () => {
  const URL = "https://desk.example/receipt/0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";
  const button = (label: string) => [...document.querySelectorAll("button")].find((element) => element.textContent?.includes(label));
  const roll = () => document.querySelector(".receipt-roll")!;
  const qr = () => document.querySelector(".receipt-qr");
  const card = () => document.querySelector('[data-testid="display-receipt-qr"]');
  /** Waits for the QR card (its link arrives from a promise). */
  const cardLoaded = () => vi.waitFor(async () => {
    await act(async () => undefined);
    expect(card()).not.toBeNull();
  });
  const showingQr = () => qr()?.hasAttribute("data-shown") === true && roll().hasAttribute("data-away");
  const step3 = () => document.querySelectorAll("ol[aria-label='Progress'] li")[2]?.textContent;

  it("turns the paper into a QR card and back on touch screens, making the link once", async () => {
    media.add("(any-pointer: coarse)");
    const link = vi.fn<ReceiptLink>(async () => URL);
    const lines = [line("Tea", 8000)];
    await show(order(lines), link);
    await show(paid(lines), link);
    // Not before the paper is cut.
    expect(button("Receipt on phone")).toBeUndefined();
    expect(qr()).toBeNull();
    await printAll();
    expect(button("Receipt on phone")).toBeDefined();
    expect(showingQr()).toBe(false);
    expect(link).not.toHaveBeenCalled();

    await act(async () => button("Receipt on phone")!.click());
    expect(showingQr()).toBe(true);
    expect(roll().hasAttribute("inert")).toBe(true);
    expect(roll().getAttribute("aria-hidden")).toBe("true");
    await cardLoaded();
    expect(card()!.querySelector("svg")?.getAttribute("aria-label")).toBe("QR code for your receipt");
    expect(card()!.querySelector("path")?.getAttribute("d")).toBe(buildQrMatrix(URL).path);
    expect(card()!.textContent).toContain("Scan to keep your receipt");
    expect(card()!.textContent).not.toContain("Opened on your phone");

    await act(async () => button("Show receipt")!.click());
    expect(showingQr()).toBe(false);
    expect(qr()!.hasAttribute("inert")).toBe(true);
    expect(roll().hasAttribute("inert")).toBe(false);
    expect(button("Receipt on phone")).toBeDefined();
    await act(async () => button("Receipt on phone")!.click());
    expect(showingQr()).toBe(true);
    expect(link).toHaveBeenCalledTimes(1);
    expect(button("Done")).toBeDefined();
  });

  it("shows the QR card by itself on screens without touch, a moment after the cut", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const link = vi.fn<ReceiptLink>(async () => URL);
    await show(paid([line("Tea", 8000)]), link);
    expect(document.querySelector("button")).toBeNull();
    expect(showingQr()).toBe(false);
    await act(async () => vi.advanceTimersByTime(1599));
    expect(showingQr()).toBe(false);
    await act(async () => vi.advanceTimersByTime(1));
    expect(showingQr()).toBe(true);
    expect(document.querySelector("button")).toBeNull();
    expect(text()).toContain("Back to Welcome in 2:59");
    await cardLoaded();
    expect(link).toHaveBeenCalledTimes(1);
  });

  it("with reduced motion, shows the QR card at once on screens without touch", async () => {
    media.add("(prefers-reduced-motion: reduce)");
    await show(paid([line("Tea", 8000)]), async () => URL);
    expect(showingQr()).toBe(true);
    await cardLoaded();
    expect(card()!.querySelector("path")?.getAttribute("d")).toBe(buildQrMatrix(URL).path);
  });

  it("says On your phone once the guest opens the link, and goes back to Welcome 10 s later", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    media.add("(prefers-reduced-motion: reduce)");
    media.add("(any-pointer: coarse)");
    const link = vi.fn<ReceiptLink>(async () => URL);
    const thanks = paid([line("Tea", 8000)]);
    await show(thanks, link);
    expect(step3()).toContain("R-");
    expect(showingQr()).toBe(false);

    await show({ ...thanks, receiptOpened: true }, link);
    // The card turns up to say so; the guest can still look at the paper.
    expect(showingQr()).toBe(true);
    expect(step3()).toContain("On your phone");
    expect(button("Done")?.textContent).toContain("0:10");
    await cardLoaded();
    expect(card()!.textContent).toContain("Opened on your phone");
    // Opened before this screen made a link (a link from before a reload): no new one.
    expect(link).not.toHaveBeenCalled();
    expect(card()!.querySelector("svg[role='img']")).toBeNull();
    // Done's bar steps down to what is left of the Paid screen's 3 minutes.
    expect(button("Done")!.querySelector("span[style]")?.getAttribute("style")).toMatch(/scaleX\(0\.05/);

    await act(async () => vi.advanceTimersByTime(9_000));
    expect(text()).toContain("Thank you, Kai");
    await act(async () => vi.advanceTimersByTime(1_000));
    expect(paper()).toBeNull();
    expect(text()).toContain("Welcome");
    // Remembered like Done: a reload stays on Welcome.
    remount();
    await show({ ...thanks, receiptOpened: true }, link);
    expect(paper()).toBeNull();
  });

  it("tells the guest when the link can't be made", async () => {
    media.add("(prefers-reduced-motion: reduce)");
    await show(paid([line("Tea", 8000)]), async () => null);
    await cardLoaded();
    await vi.waitFor(() => expect(card()!.textContent).toContain("The link couldn't be made. Ask staff for a printed copy."));
    expect(card()!.querySelector("svg[role='img']")).toBeNull();
  });

  it("offers nothing while Receipt on phone is switched off", async () => {
    media.add("(prefers-reduced-motion: reduce)");
    media.add("(any-pointer: coarse)");
    const link = vi.fn<ReceiptLink>(async () => URL);
    await show(paid([line("Tea", 8000)], { receiptOnPhone: false }), link);
    expect(button("Done")).toBeDefined();
    expect(button("Receipt on phone")).toBeUndefined();
    expect(qr()).toBeNull();
    // Nor on a screen without touch, where the card would turn up by itself; even once a link was opened.
    media.delete("(any-pointer: coarse)");
    remount();
    await show(paid([line("Tea", 8000)], { receiptOnPhone: false, receiptOpened: true }), link);
    expect(qr()).toBeNull();
    expect(step3()).not.toContain("On your phone");
    expect(link).not.toHaveBeenCalled();
  });

  it("shows the failure card, not a blank screen, for a link too long to encode", async () => {
    media.add("(prefers-reduced-motion: reduce)");
    await show(paid([line("Tea", 8000)]), async () => `https://desk.example/receipt/${"x".repeat(4000)}`);
    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(card()?.textContent).toContain("The link couldn't be made. Ask staff for a printed copy.");
    });
    expect(card()!.querySelector("svg[role='img']")).toBeNull();
    expect(text()).toContain("Thank you, Kai");
  });

  it("lets touches through the QR card while it is folded away", async () => {
    media.add("(prefers-reduced-motion: reduce)");
    media.add("(any-pointer: coarse)");
    await show(paid([line("Tea", 8000)]), async () => URL);
    expect(qr()!.className).toContain("pointer-events-none");
    await act(async () => button("Receipt on phone")!.click());
    expect(qr()!.className).not.toContain("pointer-events-none");
  });

  it("offers nothing without a receipt number", async () => {
    media.add("(prefers-reduced-motion: reduce)");
    media.add("(any-pointer: coarse)");
    await show(paid([line("Tea", 8000)], { receiptNumber: null }), async () => URL);
    expect(button("Receipt on phone")).toBeUndefined();
    expect(qr()).toBeNull();
  });
});
