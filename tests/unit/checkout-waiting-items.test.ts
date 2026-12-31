// @vitest-environment happy-dom
// A tapped item or quantity shows on the bill at once; its amounts wait for the server's answer.
import { act } from "../support/checkout-act";
import { api } from "convex/_generated/api";
import { ConvexError } from "convex/values";
import { createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Catalog, OrderId, OrderLine } from "@/components/checkout/types";
import { waitingBill } from "@/components/checkout/waiting-items";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { FixtureProvider } from "../support/convex-client";
import { createFixtureBackend, type CheckoutFixture } from "../support/checkout-backend";

// The page keeps its view in the address: the browser fixtures' stand-in router reads and records it.
vi.mock("@/platform/navigation", () => import("../browser/navigation-mock"));

const addItem = api.pos.commands.addItem.addItem;
const updateLine = api.pos.commands.updateLine.updateLine;
const getOrder = api.pos.orders.getOrder;

describe("what the waiting taps change on the bill", () => {
  const catalog = {
    services: [{ _id: "thai", name: "Thai massage", imageUrl: "/thai.jpg", durationMin: 60, price: 80000, options: [{ durationMin: 60, price: 80000 }, { durationMin: 90, price: 120000 }] }],
    rooms: [{ _id: "villa", name: "Lagoon Villa", price: 900000 }],
    extras: [],
  } as unknown as Catalog;
  const thai = (durationMin: number) => ({ add: { kind: "service", serviceId: "thai", durationMin, expectedPrice: 1 } }) as never;
  const water = { add: { kind: "extra", name: "Water", price: 5000 } } as never;
  const villa = { add: { kind: "room", propertyId: "villa" } } as never;
  const line = (fields: object) => ({ _id: "line", kind: "extra", name: "Water", unitPrice: 5000, qty: 2, ...fields }) as unknown as OrderLine;
  const bill = (lines: OrderLine[], ...taps: never[]) => waitingBill(lines, taps.map((tap, id) => Object.assign({ id }, tap)), catalog);

  it("gives each treatment its own row and stacks an extra tapped twice", () => {
    const { rows, tiles, count } = bill([], thai(90), thai(90), water, water);
    expect(rows.map(({ name, detail, imageUrl, qty }) => ({ name, detail, imageUrl, qty }))).toEqual([
      { name: "Thai massage", detail: "90 min", imageUrl: "/thai.jpg", qty: 1 },
      { name: "Thai massage", detail: "90 min", imageUrl: "/thai.jpg", qty: 1 },
      { name: "Water", detail: undefined, imageUrl: undefined, qty: 2 },
    ]);
    expect(count).toBe(4);
    // The service's own tile and the tile for its length both count it, as they do for a saved row.
    expect(Object.fromEntries(tiles)).toEqual({ "service:thai": 2, "service:thai:90": 2, "extra:Water": 2 });
  });

  it("adds to the row the server stacks on, and to a new one when that row has its own price, discount or is full", () => {
    expect(bill([line({})], water).steps).toEqual(new Map([["line", 1]]));
    expect(bill([line({})], water).rows).toEqual([]);
    expect(bill([line({ kind: "room", name: "Lagoon Villa", propertyId: "villa", unitPrice: 900000 })], villa).steps).toEqual(new Map([["line", 1]]));
    for (const own of [{ discount: { kind: "percent", value: 10 } }, { priceOverride: { price: 1, note: "" } }, { unitPrice: 6000 }, { qty: 99 }]) {
      const { rows, steps } = bill([line(own)], water);
      expect(steps.size).toBe(0);
      expect(rows).toMatchObject([{ name: "Water", qty: 1 }]);
    }
  });

  it("adds up quantity taps and forgets a tap on a row that is gone", () => {
    const { steps, tiles, count } = bill([line({})], { step: "line", by: 1 } as never, { step: "line", by: 1 } as never, { step: "line", by: -1 } as never, { step: "gone", by: 1 } as never);
    expect(steps).toEqual(new Map([["line", 1]]));
    expect(Object.fromEntries(tiles)).toEqual({ "extra:Water": 1 });
    expect(count).toBe(1);
  });
});

describe("Checkout while a tap is being saved", () => {
  let root: Root;
  const saved = "fxbill000002" as OrderId; // Two coconut waters and a foot spa.
  function Page({ start }: { start: OrderId | null }) {
    const [orderId, setOrderId] = useState(start);
    return createElement(CheckoutView, { orderId, onOrderChange: setOrderId, onPaid: () => {} });
  }
  const show = async (backend: CheckoutFixture, start: OrderId | null = null) => {
    await act(async () => root.render(createElement(FixtureProvider, { backend }, createElement(Page, { start }))));
    await settle();
  };
  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(200); });
  const panel = () => document.querySelector<HTMLElement>('aside[aria-label="Order"]')!;
  const rows = () => [...panel().querySelectorAll("li")].map((row) => row.querySelector("button")!.textContent!);
  const tile = (name: string) => [...document.querySelectorAll<HTMLElement>("#checkout-catalog button")].find((el) => el.textContent?.replace(/^\d+ on the order/, "").startsWith(name))!;
  const named = (name: string) => [...panel().querySelectorAll<HTMLButtonElement>("button")].find((el) => el.getAttribute("aria-label") === name || el.textContent?.startsWith(name));
  const press = (el: HTMLElement | undefined) => act(async () => el!.click());
  /** Holds the next answers of a write until `release`, then sends or refuses them. */
  function hold() {
    let release!: (refusal?: string) => void;
    const answer = new Promise<string | undefined>((resolve) => { release = resolve; });
    return { release, wait: async () => { const refusal = await answer; if (refusal) throw new ConvexError(refusal); } };
  }

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    root = createRoot(document.body.appendChild(document.createElement("div")));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("shows a sale's first item at once and keeps it on screen until the new order's bill arrives", async () => {
    const backend = await createFixtureBackend();
    const save = hold();
    backend.override(addItem, async (args, next) => { await save.wait(); return next(args); });
    const loaded = backend.override(getOrder, () => undefined);
    await show(backend);
    await press(tile("Thai massage 60"));
    expect(rows()).toEqual([expect.stringMatching(/^Thai massage 60.*Adding…$/)]);
    expect(tile("Thai massage 60").textContent).toMatch(/^1 on the order/);
    expect(document.querySelector('[aria-label^="View order"]')?.getAttribute("aria-label")).toBe("View order 1 item · New order, total updating · open the order");
    // No amount and nothing to pay with until the server has answered.
    expect(panel().textContent).not.toContain("฿");
    expect(named("Cash")).toBeUndefined();
    // Saved, but the new order's bill is still loading: the row must not blink away.
    save.release();
    await settle();
    expect(rows()).toEqual([expect.stringMatching(/Adding…$/)]);
    await act(async () => loaded());
    await settle();
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain("฿1,200");
    expect(panel().textContent).not.toContain("Adding…");
    expect(tile("Thai massage 60").textContent).toMatch(/^1 on the order/);
    expect(named("Cash")?.disabled).toBe(false);
  });

  it("steps a quantity at once, with the old amounts marked and payment locked until the answer", async () => {
    const backend = await createFixtureBackend();
    const save = hold();
    await show(backend, saved);
    backend.override(updateLine, async (args, next) => { await save.wait(); return next(args); });
    const quantity = () => panel().querySelector("output")!.textContent;
    const due = () => panel().querySelector<HTMLElement>('[data-testid="order-due"]')!;
    const before = due().textContent;
    expect(quantity()).toBe("2");
    await press(named("One more"));
    await press(named("One more"));
    expect(quantity()).toBe("4");
    expect(due().textContent).toBe(before);
    expect(due().getAttribute("aria-busy")).toBe("true");
    expect(panel().textContent).toContain("Balance due · updating…");
    expect(named("Cash")?.disabled).toBe(true);
    save.release();
    await settle();
    expect(quantity()).toBe("4");
    expect(due().textContent).not.toBe(before);
    expect(due().getAttribute("aria-busy")).toBeNull();
    expect(named("Cash")?.disabled).toBe(false);
  });

  it("takes a refused item and quantity back, and keeps the reason on screen through the next save", async () => {
    const backend = await createFixtureBackend();
    const refused = hold();
    const next = hold();
    await show(backend, saved);
    const start = rows();
    backend.override(updateLine, async () => { await refused.wait(); return null as never; });
    backend.override(addItem, async (args, send) => { await next.wait(); return send(args); });
    await press(named("One more"));
    await press(tile("Thai massage 60"));
    expect(panel().querySelector("output")!.textContent).toBe("3");
    expect(rows()).toHaveLength(start.length + 1);
    refused.release("Only 2 left.");
    await settle();
    expect(panel().querySelector("output")!.textContent).toBe("2");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Only 2 left.");
    // The item tapped after it is still being saved, then stays; the reason is still there to read.
    expect(rows().at(-1)).toMatch(/Adding…$/);
    next.release();
    await settle();
    expect(rows().at(-1)).toContain("฿1,200");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Only 2 left.");
  });
});
