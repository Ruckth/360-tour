// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Stepper from "@/components/admin/customer-visit/page/Stepper";

let root: Root, width = 390;
const queries: EventTarget[] = [];
const turn = (to: number) => act(async () => { width = to; for (const query of queries) query.dispatchEvent(new Event("change")); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => {
    const target = new EventTarget();
    queries.push(target);
    return Object.defineProperty(target, "matches", { get: () => width < Number(/[\d.]+/.exec(query)![0]) * 16 });
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => { void act(() => root.unmount()); document.body.replaceChildren(); vi.unstubAllGlobals(); });

it("a phone turned sideways with the list of steps open is left with neither the list nor the layer behind it, also once it is turned back", async () => {
  const steps = [{ id: "note", label: "Note", state: "open", mine: true, by: null, at: null }] as unknown as ComponentProps<typeof Stepper>["steps"];
  await act(async () => root.render(createElement(Stepper, { steps, currentId: "note", shownId: "note", onPick: () => {} })));
  await act(async () => document.querySelector<HTMLElement>("[aria-label='All steps']")!.click());
  expect(document.querySelector("[role=dialog]")).not.toBeNull();
  expect(document.querySelector(".fixed.inset-0")).not.toBeNull();
  // The narrowest phones on their side, and turned back.
  for (const width of [667, 390]) {
    await turn(width);
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(document.querySelector(".fixed.inset-0")).toBeNull();
  }
});
