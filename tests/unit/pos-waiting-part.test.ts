// @vitest-environment happy-dom
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { createElement, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { CheckoutDraftProvider } from "@/components/checkout/CheckoutDrafts";
import { CheckoutView, useCatalog } from "@/components/checkout/CheckoutView";
import { OrderPanel } from "@/components/checkout/OrderPanel";
import { resetTillAdmission } from "@/components/checkout/pay-desk-backend";
import { resetTabKey } from "@/components/checkout/pay-desk-tab";
import type { OrderId } from "@/components/checkout/types";
import type { Run } from "@/components/checkout/useOrderWrites";
import { resolveCommerceSettings } from "../../convex/commerce/model";
import { act } from "../support/checkout-act";
import { withCommerceMessages } from "../support/commerce-intl";
import { FixtureProvider } from "../support/convex-client";
import { createPayDeskBackend } from "../support/paydesk-backend";

// The page keeps its view in the address: the browser fixtures' stand-in router reads and records it.
vi.mock("@/platform/navigation", () => import("../browser/navigation-mock"));

/*
 * A payment part that waits for its answer, on the order sheet: closing and opening the sheet in the same tab comes
 * back to the same instruction, a reload never does, and "Add or change" records Not taken before the bill opens again.
 */

let root: Root;
let desk: Awaited<ReturnType<typeof createPayDeskBackend>>;
const sheet: { toggle?: (open: boolean) => void } = {};
const text = () => document.body.textContent ?? "";
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name);
const settle = async () => { for (let i = 0; i < 12; i++) await act(async () => { await vi.advanceTimersByTimeAsync(50); }); };
/** Until code that loads on first use shows this. */
const shown = async (selector: string) => {
  for (let i = 0; i < 20 && !document.querySelector(selector); i++) { await act(() => vi.dynamicImportSettled()); await settle(); }
  expect(document.querySelector(selector), `${selector} in: ${text()}`).toBeTruthy();
};
const tap = async (name: string) => {
  await settle();
  for (let i = 0; i < 20 && !button(name); i++) { await act(() => vi.dynamicImportSettled()); await settle(); }
  const target = button(name);
  expect(target, `${name} in: ${text()}`).toBeTruthy();
  expect(target!.disabled, `${name} enabled`).toBe(false);
  await act(async () => target!.click());
  await settle();
};
const typeInto = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const cash = () => document.querySelector<HTMLInputElement>('[data-testid="pay-instruction"] input')!;
const legs = async () => (await desk.attempts()).at(-1)!.legs.map(({ method, state }) => [method, state]);

/** The order sheet over a page that stays: its drafts live as long as Checkout is open. */
function Sheet({ orderId }: { orderId: OrderId }) {
  const view = useQuery(api.pos.orders.getOrder, { orderId, view: "checkout" });
  const catalog = useCatalog();
  const [open, setOpen] = useState(true);
  useEffect(() => { sheet.toggle = setOpen; }, []);
  const run: Run = async (task) => { await task(orderId, {}); return true; };
  return createElement(CheckoutDraftProvider, null, open && view ? createElement(OrderPanel, { view, title: view.order.title, catalog, run, onPaid: vi.fn() }) : null);
}
const show = async (orderId: OrderId) => {
  await act(async () => root.render(createElement(FixtureProvider, { backend: desk }, createElement(ConfirmProvider, null, createElement(Sheet, { orderId })))));
  await settle();
};
const reopen = async () => { await act(async () => sheet.toggle!(false)); await settle(); await act(async () => sheet.toggle!(true)); await settle(); };

beforeAll(async () => {
  await Promise.all([import("@/components/checkout/PayDeskPanel"), import("@/components/checkout/PayRecovery"), import("@/components/checkout/PayDeskNotices")]);
});
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(new Date("2026-12-27T05:00:00Z"));
  localStorage.setItem("checkout.deviceKey", "front-desk-ipad-0000000000000001");
  sessionStorage.clear();
  resetTillAdmission();
  resetTabKey();
  desk = await createPayDeskBackend();
  root = withCommerceMessages(createRoot(document.body.appendChild(document.createElement("div"))));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a payment part that waits", () => {
  it("shows the same cash instruction, with the cash typed so far, when the sheet opens again in this tab", async () => {
    const orderId = await desk.order([{ name: "Spa oil", price: 60000 }]);
    await show(orderId);
    await tap("Cash ฿600");
    await shown('[data-testid="pay-instruction"] input');
    await typeInto(cash(), "1000");
    await settle();
    await reopen();
    expect(document.querySelector('[data-testid="check-previous"]')).toBeNull();
    expect(cash().value).toBe("1000");
    expect(text()).toContain("฿400");
    await tap("Confirm · ฿600 cash received");
    expect(await legs()).toEqual([["cash", "taken"]]);
  });

  it("asks what happened after a reload, never repeating the instruction", async () => {
    const orderId = await desk.order([{ name: "Spa oil", price: 60000 }]);
    await show(orderId);
    await tap("Cash ฿600");
    await act(async () => root.unmount());
    resetTillAdmission();
    desk.forget();
    root = withCommerceMessages(createRoot(document.body.appendChild(document.createElement("div"))));
    await show(orderId);
    expect(document.querySelector('[data-testid="check-previous"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="pay-instruction"]')).toBeNull();
  });

  it("records Not taken, then opens the bill again, on Add or change", async () => {
    const orderId = await desk.order([{ name: "Spa oil", price: 60000 }]);
    await show(orderId);
    await tap("Cash ฿600");
    await tap("Add or change");
    expect(await legs()).toEqual([["cash", "declined"]]);
    expect((await desk.attempts()).at(-1)!.status).toBe("cancelled");
    expect((await desk.orderDoc(orderId))?.activeAttemptId).toBeUndefined();
    expect(button("Cash ฿600")?.disabled).toBe(false);
  });

  it("offers no way back to the bill once one part of a split was taken, or after a reload", async () => {
    const orderId = await desk.order([{ name: "Spa oil", price: 60000 }]);
    await show(orderId);
    await tap("Split payment");
    await typeInto(document.querySelector<HTMLInputElement>('[aria-label="Payment 1 amount"]')!, "200");
    await tap("Collect ฿200");
    expect(button("Add or change")).toBeTruthy();
    await tap("Confirm · ฿200 cash received");
    await tap("Charge ฿400");
    expect(text()).toContain("Request ฿400 by PromptPay");
    expect(button("Not taken, add or change")).toBeUndefined();
  });

  it("asks for money that arrived, not for a terminal, when a PromptPay or transfer is checked", async () => {
    for (const [method, question] of [["PromptPay", "Did the money arrive?"], ["Transfer", "Did the money arrive?"], ["Card", "What does the terminal show?"]] as const) {
      const orderId = await desk.order([{ name: "Spa oil", price: 60000 }]);
      await show(orderId);
      await tap(method);
      await act(async () => root.unmount());
      root = withCommerceMessages(createRoot(document.body.appendChild(document.createElement("div"))));
      await show(orderId);
      const check = document.querySelector('[data-testid="check-previous"]')!;
      expect(check.textContent, method).toContain(question);
      expect(check.querySelector("input") !== null, `${method}: a terminal reference`).toBe(method === "Card");
    }
  });
});

describe("a change refused while a payment waits", () => {
  it("says so until the payment is over, then no longer", async () => {
    const orderId = await desk.order([{ name: "Spa oil", price: 60000 }]);
    await act(async () => root.render(createElement(FixtureProvider, { backend: desk }, createElement(ConfirmProvider, null, createElement(CheckoutDraftProvider, null, createElement(CheckoutView, { orderId, onOrderChange: vi.fn(), onPaid: vi.fn() }))))));
    await settle();
    await tap("Cash ฿600");
    await act(async () => [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((tab) => tab.textContent === "Extras")!.click());
    await tap("Custom item");
    await typeInto(document.querySelector<HTMLInputElement>("#custom-item-name")!, "Towel");
    await typeInto(document.querySelector<HTMLInputElement>("#custom-item-price")!, "100");
    await tap("Add to order");
    const banner = "Resolve the payment in progress before changing this order.";
    expect(text()).toContain(banner);
    await tap("Add or change");
    await settle();
    expect(text()).not.toContain(banner);
  });
});

describe("a guest's invite credit", () => {
  it("waits for a tick, says until when, and pays its part of the bill", async () => {
    const orderId = await desk.order([{ name: "Spa oil", price: 60000 }]);
    const voucherId = await desk.t.run(async (ctx) => {
      const now = Date.now();
      const customerId = await ctx.db.insert("customers", { name: "Mia", createdBy: "ploy@example.com", createdAt: now, updatedAt: now });
      await ctx.db.patch(orderId, { customerId });
      const creditId = await ctx.db.insert("affiliateCredits", {
        sourceKey: "order:reward", snapshot: { capturedAt: now, candidates: [], flags: [] }, state: "approved",
        eligibleNet: 20000, approvedNet: 20000, eligible: true, revision: 1, createdAt: now, updatedAt: now,
      });
      const { revision: settingsRevision, ...resolved } = resolveCommerceSettings(null);
      const terms = { ...resolved, saleSwitches: undefined };
      const branch = (await ctx.db.query("branches").first())!;
      return await ctx.db.insert("vouchers", {
        faceValue: 20000, paidBalance: 0, goodwillBalance: 20000, issuedExpiresAt: now + 30 * 86_400_000, effectiveExpiresAt: now + 30 * 86_400_000,
        status: "active", branchId: branch._id, customerId, name: "Resort credit", source: { kind: "referral", creditId }, revision: 0, settingsRevision, terms,
      });
    });
    await desk.refresh();
    await show(orderId);
    await shown('[data-testid="use-reward"]');
    const offer = document.querySelector('[data-testid="use-reward"]')!;
    expect(offer.textContent).toContain("Use invite credit · ฿200 available");
    expect(offer.textContent).toContain("Until 26 Jan");
    expect(button("Cash ฿600")).toBeTruthy();
    await act(async () => offer.querySelector<HTMLInputElement>("input")!.click());
    await tap("Cash ฿400");
    await tap("Confirm · ฿400 cash received");
    expect((await desk.t.run((ctx) => ctx.db.get(voucherId as Id<"vouchers">)))!.goodwillBalance).toBe(0);
  });
});
