// @vitest-environment happy-dom
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { act } from "../support/checkout-act";
import { createFixtureBackend } from "../support/checkout-backend";
import { FixtureProvider } from "../support/convex-client";

// The page keeps its view in the address: the browser fixtures' stand-in router reads and records it.
vi.mock("@/platform/navigation", () => import("../browser/navigation-mock"));

let root: Root;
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

let clock = 10_000;
/** A key on `target`; Enter presses a button unless something held it back, as in a browser. */
const key = (target: HTMLElement, value: string, gap: number) => act(async () => {
  const event = new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true });
  Object.defineProperty(event, "timeStamp", { value: (clock += gap) });
  target.dispatchEvent(event);
  if (value === "Enter" && !event.defaultPrevented) target.click();
});

it("adds nothing when a barcode is scanned right after a tile was tapped, and still adds on a person's Enter", async () => {
  const backend = await createFixtureBackend();
  const addItem = vi.spyOn(backend.useActions(), "addItem");
  await act(async () => root.render(createElement(FixtureProvider, { backend }, createElement(CheckoutView, { orderId: null, onOrderChange: () => {}, onPaid: () => {} }))));
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  const tile = [...document.querySelectorAll<HTMLButtonElement>("#checkout-catalog button:not([aria-expanded]):not([disabled])")].find((item) => item.textContent?.includes("Add to order"))!;
  expect(tile, document.body.textContent ?? "").toBeTruthy();
  await act(async () => { tile.focus(); tile.click(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  expect(addItem).toHaveBeenCalledTimes(1);
  for (const char of "8850000000017") await key(tile, char, 10);
  await key(tile, "Enter", 10);
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  expect(addItem).toHaveBeenCalledTimes(1);
  await key(tile, "Enter", 2000);
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  expect(addItem).toHaveBeenCalledTimes(2);
});
