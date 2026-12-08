// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { GUEST_MEMORY_KEY, rememberGuest } from "@/lib/booking/guest-memory";
import { useGuestSwitches, useRememberMeOffered } from "@/lib/booking/guest-switches";

// The real convex/react (not mocked), so its useQueries subscription runs as in production. Only the
// client is faked: every watched query answers from `backend`, and `answer` pushes an update.
const backend = { value: undefined as unknown, error: null as Error | null };
const listeners = new Set<() => void>();
const client = {
  watchQuery: () => ({
    localQueryResult: () => {
      if (backend.error) throw backend.error;
      return backend.value;
    },
    onUpdate: (callback: () => void) => {
      listeners.add(callback);
      return () => void listeners.delete(callback);
    },
    journal: () => undefined,
  }),
} as unknown as ConvexReactClient;
type Answer = { value?: unknown; error?: Error };
const set = (next: Answer) => {
  backend.value = next.value;
  backend.error = next.error ?? null;
};
const answer = (next: Answer) => act(async () => {
  set(next);
  listeners.forEach((listener) => listener());
});

const LOADING: Answer = {};
const FAILED: Answer = { error: new Error("publicSwitches failed") };
const OFF: Answer = { value: { rememberGuestDetails: false } };
const ON: Answer = { value: { rememberGuestDetails: true } };

let root: Root;
function Harness({ useHook }: { useHook: () => unknown; pass: number }) {
  return createElement("output", null, JSON.stringify(useHook() ?? null));
}
/** Mounts, then re-renders from the parent; a request that re-subscribes every render throws "Too many re-renders" here. */
async function mount(useHook: () => unknown, parentRenders = 2) {
  for (let pass = 0; pass <= parentRenders; pass++) {
    await act(async () => root.render(createElement(ConvexProvider, { client }, createElement(Harness, { useHook, pass }))));
  }
}
const shown = () => document.querySelector("output")?.textContent;
const kept = () => window.localStorage.getItem(GUEST_MEMORY_KEY) !== null;
const mia = { name: "Mia Chen", email: "mia@example.com", phone: "+66812345678" };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  backend.value = undefined;
  backend.error = null;
  window.localStorage.clear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  listeners.clear();
  vi.unstubAllGlobals();
});

describe("guest switches under the real Convex provider", () => {
  it.each([
    ["loading", LOADING, "null"],
    ["a failed read", FAILED, "null"],
    ["off", OFF, '{"rememberGuestDetails":false}'],
    ["on", ON, '{"rememberGuestDetails":true}'],
  ] as const)("mounts and re-renders without looping while %s", async (_state, state, expected) => {
    set(state);
    await mount(useGuestSwitches);
    expect(shown()).toBe(expected);
  });

  it("clears remembered details only on a real off answer, once per change to off", async () => {
    rememberGuest(mia);
    await mount(useRememberMeOffered);
    expect(shown()).toBe("false");
    expect(kept()).toBe(true);
    await answer(FAILED);
    expect(shown()).toBe("false");
    expect(kept()).toBe(true);
    await answer(ON);
    expect(shown()).toBe("true");
    expect(kept()).toBe(true);
    await answer(OFF);
    expect(shown()).toBe("false");
    expect(kept()).toBe(false);
    // Saved again while still off: re-renders and a new, equal off answer don't clear it again.
    rememberGuest(mia);
    await mount(useRememberMeOffered);
    await answer({ value: { rememberGuestDetails: false } });
    expect(kept()).toBe(true);
    // A later change to off, after an on period, clears again.
    await answer(ON);
    rememberGuest(mia);
    await answer(OFF);
    expect(kept()).toBe(false);
  });
});
