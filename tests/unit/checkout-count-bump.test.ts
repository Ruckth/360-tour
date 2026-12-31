// @vitest-environment happy-dom
// When staff add an item at Checkout, the phone bar's count and the tapped tile's badge bump once.
import { act } from "../support/checkout-act";
import type { Id } from "convex/_generated/dataModel";
import { createElement, useEffect, useState, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { Catalog, OrderId, OrderLine } from "@/components/checkout/types";
import { CatalogPane } from "@/components/checkout/CatalogPane";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { FixtureProvider } from "../support/convex-client";
import { createFixtureBackend, type CheckoutFixture } from "../support/checkout-backend";

// The page keeps its view in the address: the browser fixtures' stand-in router reads and records it.
vi.mock("@/platform/navigation", () => import("../browser/navigation-mock"));

let root: Root;
let animate: MockInstance<Element["animate"]>;
let played: { cancel: ReturnType<typeof vi.fn> }[];

/** The elements that got the count bump (scale 1.35), in order. */
const bumped = () => animate.mock.calls.flatMap((call, i) => (JSON.stringify(call[0]).includes("scale(1.35)") ? [animate.mock.contexts[i] as Element] : []));
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(200); });
function reduceMotion() {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("prefers-reduced-motion"), media: query, onchange: null, addEventListener() {}, removeEventListener() {},
    addListener() {}, removeListener() {}, dispatchEvent: () => false,
  }));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  played = [];
  animate = vi.spyOn(Element.prototype, "animate").mockImplementation(() => {
    const animation = { cancel: vi.fn(), finished: Promise.resolve() };
    played.push(animation);
    return animation as unknown as Animation;
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("catalog tile badge", () => {
  const thai = { _id: "svc0thai", name: "Thai massage", category: "Massage", description: "", durationMin: 60, price: 80000, currency: "THB", staffIds: [], options: [{ durationMin: 60, price: 80000 }] };
  const facial = { ...thai, _id: "svc0facial", name: "Facial", options: [{ durationMin: 60, price: 150000 }] };
  const catalog = { services: [thai, facial], rooms: [], extras: [], frequent: [] } as unknown as Catalog;
  const lines = (counts: { thai?: number; facial?: number }) => Object.entries(counts).map(([name, qty]) => (
    { _id: `line-${name}`, kind: "service", serviceId: name === "thai" ? thai._id : facial._id, durationMin: 60, qty }
  )) as unknown as OrderLine[];
  const render = (props: Partial<ComponentProps<typeof CatalogPane>>) =>
    act(async () => root.render(createElement(CatalogPane, { catalog, lines: [], onAdd: () => {}, ...props })));
  const badge = (name: string) => [...document.querySelectorAll("#checkout-catalog button")]
    .find((tile) => tile.textContent?.replace(/^\d+ on the order/, "").startsWith(name))!
    .querySelector<HTMLElement>("span.absolute");

  it("bumps only the badge whose count went up, once per increase", async () => {
    await render({ lines: lines({ thai: 1 }) });
    expect(bumped()).toEqual([]);
    await render({ lines: lines({ thai: 1, facial: 1 }) });
    expect(bumped()).toEqual([badge("Facial")]);
    await render({ lines: lines({ thai: 2, facial: 1 }) });
    expect(bumped()).toEqual([badge("Facial"), badge("Thai massage")]);
    // The same counts again (a re-render, the server repeating itself) don't bump.
    await render({ lines: lines({ thai: 2, facial: 1 }) });
    expect(bumped()).toHaveLength(2);
  });

  it("restarts a bump still playing instead of stacking a second one", async () => {
    await render({ lines: lines({ thai: 1 }) });
    await render({ lines: lines({ thai: 2 }) });
    await render({ lines: lines({ thai: 3 }) });
    expect(bumped()).toEqual([badge("Thai massage"), badge("Thai massage")]);
    expect(played[0].cancel).toHaveBeenCalledOnce();
    expect(played[1].cancel).not.toHaveBeenCalled();
  });

  it("doesn't bump on a decrease, on another sale, or when a loading order's counts arrive", async () => {
    await render({ lines: lines({ thai: 3 }) });
    await render({ lines: lines({ thai: 1 }) });
    // Another sale with more of it: a new order on screen, not an add.
    await render({ lines: lines({ thai: 4 }), saleId: 1 });
    // A reload: the order is still loading (no lines yet), then its lines arrive.
    await render({ lines: [], linesLoading: true, saleId: 2 });
    await render({ lines: lines({ thai: 5 }), saleId: 2 });
    expect(bumped()).toEqual([]);
    // Once known, the next add in that sale bumps as usual.
    await render({ lines: lines({ thai: 6 }), saleId: 2 });
    expect(bumped()).toEqual([badge("Thai massage")]);
  });

  it("never bumps with reduced motion", async () => {
    reduceMotion();
    await render({ lines: lines({ thai: 1 }) });
    await render({ lines: lines({ thai: 2, facial: 1 }) });
    expect(badge("Thai massage")?.textContent).toBe("2 on the order");
    expect(bumped()).toEqual([]);
  });
});

describe("phone View order bar", () => {
  const external: { go?: (orderId: OrderId | null) => void } = {};
  function Page({ start }: { start: OrderId | null }) {
    const [orderId, setOrderId] = useState<OrderId | null>(start);
    useEffect(() => { external.go = setOrderId; }, []);
    return createElement(CheckoutView, { orderId, onOrderChange: setOrderId, onPaid: () => {} });
  }
  const show = async (backend: CheckoutFixture, start: OrderId | null = null) => {
    await act(async () => root.render(createElement(FixtureProvider, { backend }, createElement(Page, { start }))));
    await settle();
  };
  const tap = async (name: string) => {
    const tile = [...document.querySelectorAll<HTMLElement>("#checkout-catalog button")].find((el) => el.textContent?.replace(/^\d+ on the order/, "").startsWith(name))!;
    await act(async () => tile.click());
    await settle();
  };
  /** The bar's "n items" line, the element that bumps. */
  const barCount = () => [...document.querySelectorAll('[aria-label^="View order"] span')].find((el) => /^\d+ items?$/.test(el.textContent ?? ""));
  const barBumps = () => bumped().filter((el) => el.matches('[aria-label^="View order"] span'));
  const saved = "fxbill000002" as OrderId;

  it("bumps once per add, from the sale's first item on", async () => {
    await show(await createFixtureBackend());
    expect(barCount()).toBeUndefined();
    await tap("Thai massage 60");
    expect(barCount()?.textContent).toBe("1 item");
    expect(barBumps()).toEqual([barCount()]);
    await tap("Thai massage 60");
    expect(barCount()?.textContent).toBe("2 items");
    expect(barBumps()).toEqual([barCount(), barCount()]);
  });

  it("doesn't bump when an order opens, on switching to a bigger order, or on a decrease", async () => {
    const backend = await createFixtureBackend();
    await show(backend, saved);
    expect(barCount()?.textContent).toBe("3 items");
    await act(async () => external.go!(null));
    await settle();
    expect(barCount()).toBeUndefined();
    await act(async () => external.go!(saved));
    await settle();
    expect(barCount()?.textContent).toBe("3 items");
    await act(async () => backend.useActions().removeLine({ lineId: "fxline000002" as Id<"orderLines"> }));
    await settle();
    expect(barCount()?.textContent).toBe("1 item");
    // Neither the bar nor a tile already on the order bumps as it opens, grows by switching, or shrinks.
    expect(bumped()).toEqual([]);
    // An add after that is a real change on the same order.
    await tap("Thai massage 60");
    expect(barCount()?.textContent).toBe("2 items");
    expect(barBumps()).toEqual([barCount()]);
  });

  it("never bumps with reduced motion", async () => {
    reduceMotion();
    await show(await createFixtureBackend());
    await tap("Thai massage 60");
    await tap("Thai massage 60");
    expect(barCount()?.textContent).toBe("2 items");
    expect(bumped()).toEqual([]);
  });
});
