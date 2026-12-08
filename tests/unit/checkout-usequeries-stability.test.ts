// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { PackedLotEditor } from "@/components/checkout/PackedLotEditor";
import { RecollectionTakeBack } from "@/components/checkout/RecollectionTakeBack";

// The real convex/react (not mocked), so its useQueries subscription runs as in production.
// A fresh request object on every render loops to React #301 ("Too many re-renders") here.
const backend = { value: undefined as unknown, error: null as Error | null };
const listeners = new Set<() => void>();
const watched: { name: string; args: unknown }[] = [];
let subscriptions = 0;

const client = {
  watchQuery: (query: FunctionReference<"query">, args: unknown) => {
    watched.push({ name: getFunctionName(query), args });
    return {
      localQueryResult: () => {
        if (backend.error) throw backend.error;
        return backend.value;
      },
      onUpdate: (callback: () => void) => {
        subscriptions += 1;
        listeners.add(callback);
        return () => void listeners.delete(callback);
      },
      journal: () => undefined,
    };
  },
} as unknown as ConvexReactClient;

type Answer = { value?: unknown; error?: Error };
const answer = (next: Answer) => act(async () => {
  backend.value = next.value;
  backend.error = next.error ?? null;
  listeners.forEach((listener) => listener());
});

const button = (label: string) =>
  [...document.querySelectorAll("button")].find((element) => element.textContent?.trim() === label)!;

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  backend.value = undefined;
  backend.error = null;
  watched.length = 0;
  subscriptions = 0;
  listeners.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  listeners.clear();
  vi.unstubAllGlobals();
});

describe("checkout useQueries stability under the real ConvexProvider", () => {
  it("settles PackedLotEditor across closed, loading, loaded, and error states", async () => {
    type Props = ComponentProps<typeof PackedLotEditor>;
    const renderEditor = async (passes = 3) => {
      for (let pass = 0; pass < passes; pass++) {
        const line = { _id: "line_1" } as Props["line"];
        await act(async () => {
          root.render(createElement(ConvexProvider, { client }, createElement(PackedLotEditor, { line, disabled: false })));
        });
      }
    };

    await renderEditor();
    expect(watched).toEqual([]);
    expect(subscriptions).toBe(0);
    expect(button("Confirm packed lots")).toBeDefined();

    await act(async () => button("Confirm packed lots").click());
    await renderEditor();
    expect(subscriptions).toBe(1);
    expect(watched.every((call) => call.name === "pos/orders:packedLotOptions")).toBe(true);
    expect(document.body.textContent).toContain("Loading packed lot options…");

    await answer({
      value: {
        revision: 2,
        packing: [],
        parts: [{ contentKey: "oil", label: "Massage oil", units: 1, lots: [{ lotId: "lot_1", code: "LOT-A", quantity: 4 }] }],
      },
    });
    await renderEditor();
    expect(subscriptions).toBe(1);
    expect(document.body.textContent).toContain("LOT-A · 4 available");

    await answer({ error: new Error("branch access revoked") });
    await renderEditor();
    expect(subscriptions).toBe(1);
    expect(document.body.textContent).toContain("Packed lots are unavailable.");
  });

  it("settles RecollectionTakeBack across idle, loading, and loaded lot lookups", async () => {
    type Props = ComponentProps<typeof RecollectionTakeBack>;
    const renderTakeBack = async (passes = 3) => {
      for (let pass = 0; pass < passes; pass++) {
        // Fresh prop object each pass to prove memoization keys on primitive IDs/flags, not object identity.
        const handover = {
          _id: "handover_1",
          revision: 4,
          contents: [{ contentKey: "oil", unpaid: 2, withGuest: 2 }],
        } as Props["handover"];
        const line = { name: "Massage oil" } as Props["line"];
        await act(async () => {
          root.render(createElement(ConvexProvider, { client }, createElement(RecollectionTakeBack, { handover, line, disabled: false })));
        });
      }
    };

    await renderTakeBack();
    await act(async () => button("Take back items").click());
    await renderTakeBack();
    expect(watched).toEqual([]);
    expect(subscriptions).toBe(0);

    await act(async () => button("Back to stock").click());
    await renderTakeBack();
    expect(subscriptions).toBe(1);
    expect(watched.every((call) => call.name === "pos/commands/adjust:takeBackLots")).toBe(true);
    expect(document.body.textContent).toContain("Checking original lots…");

    await answer({
      value: {
        tracked: true,
        lots: [
          { lotId: "lot_a", code: "LOT-A", quantity: 1, expiresAt: 2_000_000_000_000 },
          { lotId: "lot_b", code: "LOT-B", quantity: 1, expiresAt: 2_100_000_000_000 },
        ],
      },
    });
    await renderTakeBack();
    expect(subscriptions).toBe(1);
    expect(document.querySelector('[aria-label="Returned units for lot LOT-A"]')).not.toBeNull();

    await answer({ error: new Error("lot lookup failed") });
    await renderTakeBack();
    expect(subscriptions).toBe(1);
    expect(document.body.textContent).toContain("Couldn’t read the original lots for this charge.");
  });
});
