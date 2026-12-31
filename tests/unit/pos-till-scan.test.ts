// @vitest-environment happy-dom
import { api } from "convex/_generated/api";
import { createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import commerce from "../../messages/commerce/en.json";
import en from "../../messages/en.json";
import { act } from "../support/checkout-act";
import { createFixtureBackend } from "../support/checkout-backend";
import { FixtureProvider } from "../support/convex-client";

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
const key = (target: HTMLElement, value: string, gap: number) => act(async () => {
  const event = new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true });
  Object.defineProperty(event, "timeStamp", { value: (clock += gap) });
  target.dispatchEvent(event);
  if (value === "Enter" && !event.defaultPrevented) target.click();
});
const wait = () => act(async () => { await vi.advanceTimersByTimeAsync(600); });
async function scan(code: string, target: HTMLElement = document.body) {
  clock += 5_000;
  for (const char of code) await key(target, char, 10);
  await key(target, "Enter", 10);
  await wait();
}

const branchId = "branch" as never;
/** The page as the app draws it: the till's words around the fixture's data. */
const page = (backend: Parameters<typeof FixtureProvider>[0]["backend"], child: ReactNode) => createElement(IntlProvider,
  { locale: "en", timeZone: "Asia/Bangkok", messages: { ...en, ...commerce } } as unknown as ComponentProps<typeof IntlProvider>,
  createElement(FixtureProvider, { backend }, child));
const card = { variantId: "variant" as never, productName: "Sun lotion", label: "Sun lotion", sku: "SUN", price: 25000, onHand: 4, needsRecount: false };

it("adds what a scanned code names, twice for twice, and says a code nothing has", async () => {
  const backend = await createFixtureBackend();
  const access = { canSell: { products: true, vouchers: false, sessionPackages: false, mixedPackages: false, credit: false, memberships: false }, branches: [{ branchId, name: "Main" }] };
  backend.override(api.commerce.settings.getAccess, (args, next) => ({ ...(next(args) as object), ...access }) as never);
  backend.override(api.pos.retail.scanned, ({ code }) => Promise.resolve(code === "8850000000017" ? [card] : []) as never);
  const added: unknown[] = [];
  backend.override(api.pos.retail.add, (args) => { added.push(args); return Promise.resolve({ orderId: "order", lineId: "line" }) as never; });
  // A client.query reads the override too.
  const query = backend.client.query.bind(backend.client);
  vi.spyOn(backend.client, "query").mockImplementation(((ref: never, args: never) => {
    if (String((ref as { [name: symbol]: string })[Symbol.for("functionName")]) === "pos/retail:scanned") {
      return Promise.resolve((args as { code: string }).code === "8850000000017" ? [card] : []);
    }
    return query(ref, args);
  }) as never);
  await act(async () => root.render(page(backend, createElement(CheckoutView, { orderId: null, onOrderChange: () => {}, onPaid: () => {}, retail: true }))));
  await wait();
  await wait();

  await scan("8850000000017");
  expect(added).toHaveLength(1);
  expect(added[0]).toMatchObject({ branchId, variantId: "variant", quantity: 1, expectedPrice: 25000 });
  await scan("8850000000017");
  expect(added).toHaveLength(2);
  await scan("4006381333931");
  expect(added).toHaveLength(2);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("4006381333931");
  // A gift slip's QR is the voucher's whole code: whoever reads it can spend it.
  await scan("GV-7K2M-Q9XD");
  expect(document.body.textContent).not.toMatch(/7K2M|Q9XD/);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("gift voucher");
  // With a button in focus the scan still only adds: its Enter presses nothing.
  const tile = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("Thai massage"))!;
  const pressed = vi.fn();
  tile.addEventListener("click", pressed);
  tile.focus();
  await scan("8850000000017", tile);
  expect(pressed).not.toHaveBeenCalled();
  expect(added).toHaveLength(3);
  // In the search box the code is a search, not a sale.
  await scan("8850000000017", document.querySelector<HTMLInputElement>('input[type="search"]')!);
  expect(added).toHaveLength(3);
});

it("never adds to a bill while it is being paid", async () => {
  const backend = await createFixtureBackend();
  const access = { canSell: { products: true, vouchers: false, sessionPackages: false, mixedPackages: false, credit: false, memberships: false }, branches: [{ branchId, name: "Main" }] };
  backend.override(api.commerce.settings.getAccess, (args, next) => ({ ...(next(args) as object), ...access }) as never);
  const lookup = vi.spyOn(backend.client, "query");
  await act(async () => root.render(page(backend, createElement(CheckoutView, { orderId: null, onOrderChange: () => {}, onPaid: () => {}, retail: true }))));
  await wait();
  await wait();
  const panel = document.body.appendChild(document.createElement("div"));
  panel.setAttribute("data-pay-open", "");
  // Nor does its Enter confirm: the button in focus is not pressed.
  const confirm = panel.appendChild(document.createElement("button"));
  const pressed = vi.fn();
  confirm.addEventListener("click", pressed);
  confirm.focus();
  await scan("8850000000017", confirm);
  expect(pressed).not.toHaveBeenCalled();
  expect(lookup).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Finish the payment");
});

it("leaves no unpaid bill after a price question, and Keep it takes it back", async () => {
  const backend = await createFixtureBackend();
  const { useState } = await import("react");
  function Till() {
    const [orderId, setOrderId] = useState<never | null>(null);
    return createElement(CheckoutView, { orderId, onOrderChange: setOrderId as never, onPaid: () => {} });
  }
  await act(async () => root.render(page(backend, createElement(Till))));
  await wait();
  const press = async (text: string) => {
    const button = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(text))!;
    expect(button, `${text}: ${document.body.textContent}`).toBeTruthy();
    await act(async () => button.click());
    await wait();
  };
  const newest = async () => (await backend.fixtureRows("orders")).sort((a, b) => Number(b.orderNumber) - Number(a.orderNumber))[0].status;
  await press("Thai massage");
  await press("60 min");
  await press("New order");
  expect(await newest()).toBe("discarded");
  expect(document.body.textContent).toContain("wasn’t kept");
  await press("Keep it");
  expect(await newest()).toBe("draft");
});
