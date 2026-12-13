// @vitest-environment happy-dom
import { useQuery } from "convex/react";
import { act } from "../support/checkout-act";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { OrderId, OrderView } from "@/components/checkout/types";
import { FixtureProvider } from "../support/convex-client";
import { PayPanel } from "@/components/checkout/PayPanel";
import { resetLoadedPayMode } from "@/components/checkout/pay-desk";
import { resetTabKey } from "@/components/checkout/pay-desk-tab";
import { resetPinnedAccess } from "@/components/checkout/pay-desk-backend";
import { StockCheckNotice } from "@/components/checkout/PayStockBox";
import { writeStockMovement } from "../../convex/commerce/model";
import { seedTestBranch } from "../../convex/testing/staff.test-support";
import { createPayDeskBackend } from "../support/paydesk-backend";

/*
 * S4 · The Products box in the pay panel, on the real backend (pos.payDesk.stockLines): each stock
 * mode's view, methods off until the Warn tick, the tick clearing when numbers move, Block's Reduce
 * and Remove as order edits, stock that can't be read keeping methods off, and the collapsed view.
 */

let root: Root;
type Desk = Awaited<ReturnType<typeof createPayDeskBackend>>;
const ARM = "pos/commands/armPaymentLeg:armPaymentLeg";
const START = "pos/commands/startPaymentAttempt:startPaymentAttempt";
const UPDATE = "pos/commands/updateLine:updateLine";
const REMOVE = "pos/commands/removeLine:removeLine";

const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button")];
const button = (label: string) => buttons().find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === label);
const box = () => document.querySelector<HTMLElement>('[data-testid="pay-stock"]');
const boxText = () => box()?.textContent ?? "";
const tickBox = () => document.querySelector<HTMLInputElement>('[data-testid="pay-stock"] input[type="checkbox"]');
const tick = (ms = 50) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const settle = async () => { for (let i = 0; i < 12; i++) await tick(); };
const count = (desk: Desk, name: string) => desk.calls.filter((call) => call.name === name).length;
const methodsOff = () => ["Cash", "Card", "PromptPay", "Transfer"].every((label) => button(label)?.disabled);

function Probe({ orderId }: { orderId: OrderId }) {
  const view: OrderView | null | undefined = useQuery(api.pos.orders.getOrder, { orderId });
  if (!view) return null;
  return createElement(PayPanel, { view, mode: "card", onBack: vi.fn(), onPaid: vi.fn() });
}

async function mount(desk: Desk, orderId: OrderId) {
  await act(async () => root.render(createElement(FixtureProvider, { backend: desk }, createElement(Probe, { orderId }))));
  await settle();
}

type Shop = { branchId: Id<"branches">; variants: Id<"productVariants">[] };

/** Beach shop with products (onHand each), product sales on, the branch in `mode`. */
async function shop(desk: Desk, mode: "off" | "warn" | "block", onHand: number[]): Promise<Shop> {
  return desk.t.run(async (ctx) => {
    const branchId = await seedTestBranch(ctx);
    await ctx.db.patch(branchId, { name: "Beach shop" });
    const settings = (await ctx.db.query("commerceSettings").first())!;
    await ctx.db.patch(settings._id, { saleSwitches: { ...settings.saleSwitches, products: "everyone" } });
    await ctx.db.insert("stockBranchPolicies", { branchId, sellMode: mode, blockUnlockedAt: 1, revision: 1, changedBy: "seed", changedAt: Date.now(), directOrder: false, directReceipt: false });
    const categoryId = await ctx.db.insert("productCategories", { name: "Shop", sort: 0 });
    const variants: Id<"productVariants">[] = [];
    for (const [index, units] of onHand.entries()) {
      const name = ["Straw beach hat", "Coconut body scrub", "After-sun gel", "Beach tote", "Sun cream"][index];
      const productId = await ctx.db.insert("products", { categoryId, name, status: "active", vatProfile: "standard", options: [], minPrice: 45000, maxPrice: 45000, variantCount: 1, sort: index, revision: 0 });
      const variantId = await ctx.db.insert("productVariants", { productId, optionValueIds: [], label: name, productName: name, price: 45000, status: "active", revision: 0 });
      if (units) await writeStockMovement(ctx, { branchId, variantId, delta: units, kind: "opening", actor: "seed", sourceKey: `opening-${index}` });
      variants.push(variantId);
    }
    return { branchId, variants };
  });
}

async function order(desk: Desk, { branchId, variants }: Shop, quantities: number[]) {
  let orderId: Id<"orders"> | undefined;
  for (const [index, quantity] of quantities.entries()) {
    ({ orderId } = await desk.rawMutation(api.pos.retail.add, { branchId, orderId, variantId: variants[index], quantity, expectedPrice: 45000, clientKey: `pay-stock-line-${index}-of-order` }));
  }
  await desk.refresh();
  return orderId!;
}

beforeAll(async () => {
  await Promise.all([import("@/components/checkout/PayDeskPanel"), import("@/components/checkout/PayRecovery"), import("@/components/checkout/PayDeskNotices"), import("@/components/checkout/pay-desk-attempts"), import("@/components/checkout/pay-desk-tab")]);
});
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(new Date("2026-11-19T07:00:00Z"));
  localStorage.setItem("checkout.deviceKey", "front-desk-ipad-0000000000000001");
  sessionStorage.clear();
  resetLoadedPayMode();
  resetPinnedAccess();
  resetTabKey();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("pay panel · Products box", () => {
  it("all in stock: one line per product with its count, and the panel opened on Card arms at once", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await order(desk, await shop(desk, "warn", [5, 12]), [1, 1]);
    await mount(desk, orderId);
    expect(boxText()).toContain("Products · all in stock");
    expect(document.querySelector('[data-testid="pay-stock-mode"]')?.textContent).toBe("Warn");
    expect([...document.querySelectorAll('[data-testid="pay-stock-count"]')].map((el) => el.textContent)).toEqual(["5 sellable", "12 sellable"]);
    expect(count(desk, ARM)).toBe(1);
    expect(document.body.textContent).toContain("Charge ฿900 on the terminal");
  }, 30000);

  it("collapses four or more products in stock to one line", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await order(desk, await shop(desk, "warn", [5, 5, 5, 5]), [1, 1, 1, 1]);
    await mount(desk, orderId);
    expect(boxText()).toContain("4 products · all in stock");
    expect(document.querySelectorAll('[data-testid="pay-stock-line"]')).toHaveLength(0);
  }, 30000);

  it("warn: methods stay off until the tick, and the tick goes with the first arm so the server never asks again", async () => {
    const desk = await createPayDeskBackend();
    const store = await shop(desk, "warn", [1, 12]);
    const orderId = await order(desk, store, [3, 1]);
    await mount(desk, orderId);
    expect(boxText()).toContain("Products · 1 short");
    expect(boxText()).toContain("1 sellable · short 2");
    expect(boxText()).toContain("Yes, 3 × Straw beach hat are here");
    expect(boxText()).toContain("Tick the products in hand to take payment.");
    // The panel opened on Card but waits for the tick: nothing was started or armed.
    expect(count(desk, START)).toBe(0);
    expect(methodsOff()).toBe(true);
    await act(async () => tickBox()!.click());
    await settle();
    expect(methodsOff()).toBe(false);
    await act(async () => button("Card")!.click());
    await settle();
    const arm = desk.calls.find((call) => call.name === ARM)!.args as { stockReview?: unknown };
    expect(arm.stockReview).toEqual([{ variantId: store.variants[0], quantity: 3, onHandSeen: 1 }]);
    expect(document.body.textContent).toContain("Charge ฿1,800 on the terminal");
    expect(document.body.textContent).not.toContain("Check the products in hand");
  }, 30000);

  it("warn: the tick clears when the numbers change, with Check again", async () => {
    const desk = await createPayDeskBackend();
    const store = await shop(desk, "warn", [2]);
    const orderId = await order(desk, store, [3]);
    await mount(desk, orderId);
    await act(async () => tickBox()!.click());
    await settle();
    expect(tickBox()!.checked).toBe(true);
    // A room-bill handover takes one while the cashier is looking.
    await desk.t.run((ctx) => writeStockMovement(ctx, { branchId: store.branchId, variantId: store.variants[0], delta: -1, kind: "write_off", actor: "stock", sourceKey: "moved-away" }));
    await act(() => desk.refresh());
    await settle();
    expect(tickBox()!.checked).toBe(false);
    expect(boxText()).toContain("Stock changed while you were checking. Check again.");
    expect(methodsOff()).toBe(true);
  }, 30000);

  it("block: Reduce to the sellable count and Remove line are order edits; other branches show as information", async () => {
    const desk = await createPayDeskBackend();
    const store = await shop(desk, "block", [5, 12]);
    const orderId = await order(desk, store, [3, 1]);
    // Stock drops to 1 after the lines were added; another branch has 8.
    await desk.t.run(async (ctx) => {
      await writeStockMovement(ctx, { branchId: store.branchId, variantId: store.variants[0], delta: -4, kind: "write_off", actor: "stock", sourceKey: "loss" });
      const resort = await seedTestBranch(ctx, "main-resort");
      await ctx.db.patch(resort, { name: "Main resort" });
      await writeStockMovement(ctx, { branchId: resort, variantId: store.variants[0], delta: 8, kind: "opening", actor: "seed", sourceKey: "resort" });
    });
    await act(() => desk.refresh());
    await mount(desk, orderId);
    expect(document.querySelector('[data-testid="pay-stock-mode"]')?.textContent).toBe("Block");
    expect(boxText()).toContain("Not enough stock at Beach shop. Reduce or remove the line.");
    expect(boxText()).toContain("Main resort has 8 sellable.");
    expect(methodsOff()).toBe(true);
    expect(count(desk, START)).toBe(0);
    await act(async () => button("Reduce to 1")!.click());
    await settle();
    expect(desk.calls.find((call) => call.name === UPDATE)?.args).toMatchObject({ qtyChange: -2 });
    expect(boxText()).toContain("Products · all in stock");
    expect(methodsOff()).toBe(false);

    // Stock runs out: only Remove line is offered, and it removes the row.
    await desk.t.run((ctx) => writeStockMovement(ctx, { branchId: store.branchId, variantId: store.variants[0], delta: -1, kind: "write_off", actor: "stock", sourceKey: "last" }));
    await act(() => desk.refresh());
    await settle();
    expect(button("Reduce to 0")).toBeUndefined();
    await act(async () => button("Remove line")!.click());
    await settle();
    expect(count(desk, REMOVE)).toBe(1);
    expect((await desk.t.run((ctx) => ctx.db.query("orderLines").collect())).map((line) => line.variantId)).toEqual([store.variants[1]]);
  }, 30000);

  it("off: grey numbers, the Off line, and nothing to tick or fix", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await order(desk, await shop(desk, "off", [1]), [3]);
    await mount(desk, orderId);
    expect(document.querySelector('[data-testid="pay-stock-mode"]')?.textContent).toBe("Off");
    expect(document.querySelector('[data-testid="pay-stock-off"]')?.textContent).toBe("Stock mode is Off at Beach shop. This sale won't be checked.");
    expect(document.querySelector('[data-testid="pay-stock-count"]')?.className).toContain("text-muted-foreground");
    expect(tickBox()).toBeNull();
    expect(count(desk, ARM)).toBe(1);
  }, 30000);

  it("protected stock in Warn (lots) offers Reduce or Remove with the reason, not the tick", async () => {
    const desk = await createPayDeskBackend();
    const store = await shop(desk, "warn", [0]);
    await desk.t.run(async (ctx) => {
      await ctx.db.insert("stockTracking", { variantId: store.variants[0], enabledBy: "seed", enabledAt: Date.now() });
      await writeStockMovement(ctx, { branchId: store.branchId, variantId: store.variants[0], delta: 5, kind: "opening", actor: "seed", sourceKey: "lot", lotReceipt: { code: "L-0415", expiresAt: Date.now() + 120 * 86_400_000 } });
    });
    const orderId = await order(desk, store, [5]);
    await desk.t.run(async (ctx) => {
      const [lot] = await ctx.db.query("stockLotBalances").collect();
      await writeStockMovement(ctx, { branchId: store.branchId, variantId: store.variants[0], delta: -1, kind: "write_off", actor: "stock", sourceKey: "lot-loss", lotAllocations: [{ lotId: lot.lotId, quantity: 1 }] });
    });
    await act(() => desk.refresh());
    await mount(desk, orderId);
    expect(boxText()).toContain("From lot L-0415");
    expect(boxText()).toContain("Lots can't go below zero, even in Warn.");
    expect(button("Reduce to 4")).toBeTruthy();
    expect(tickBox()).toBeNull();
    expect(methodsOff()).toBe(true);
  }, 30000);

  it("stock unknown: a failed read keeps the methods off (fail closed)", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await order(desk, await shop(desk, "warn", [5]), [1]);
    desk.override(api.pos.payDesk.stockLines, () => { throw new Error("Stock can't be read"); });
    await mount(desk, orderId);
    expect(box()?.dataset.state).toBe("unknown");
    expect(boxText()).toContain("Stock unknown");
    expect(methodsOff()).toBe(true);
    expect(count(desk, START)).toBe(0);
  }, 30000);

  it("after a Warn sale past sellable, the receipt says stock needs a check", async () => {
    const desk = await createPayDeskBackend();
    const store = await shop(desk, "warn", [1]);
    const orderId = await order(desk, store, [3]);
    await mount(desk, orderId);
    await act(async () => tickBox()!.click());
    await settle();
    await act(async () => button("Card")!.click());
    await settle();
    await act(async () => button("Confirm ฿1,350")!.click());
    await settle();
    expect((await desk.orderDoc(orderId))?.status).toBe("paid");
    await act(async () => root.render(createElement(FixtureProvider, { backend: desk }, createElement(StockCheckNotice, { orderId }))));
    await settle();
    const notice = document.querySelector('[data-testid="receipt-stock-check"]')?.textContent ?? "";
    expect(notice).toContain("Paid, but stock needs a check");
    expect(notice).toContain("Straw beach hat: sold 3, 1 were sellable.");
  }, 30000);
});
