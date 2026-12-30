// @vitest-environment happy-dom
import { useQuery } from "convex/react";
import { act } from "../support/checkout-act";
import { createElement, useEffect } from "react";
import { createTranslator } from "use-intl";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CommerceCopy, OrderId, OrderView } from "@/components/checkout/types";
import { useOrderWrites } from "@/components/checkout/useOrderWrites";
import commerceTh from "../../messages/commerce/th.json";
import { FixtureProvider } from "../support/convex-client";
import { PayPanel } from "@/components/checkout/PayPanel";
import { resetTabKey } from "@/components/checkout/pay-desk-tab";
import { resetTillAdmission } from "@/components/checkout/pay-desk-backend";
import { PayStockBox, StockCheckNotice, type PayStock, type StockRow } from "@/components/checkout/PayStockBox";
import { CloseWithAttempt } from "@/components/checkout/PayDeskNotices";
import { writeStockMovement } from "../../convex/commerce/model";
import { seedTestBranch } from "../../convex/testing/staff.test-support";
import { createPayDeskBackend } from "../support/paydesk-backend";
import { resortDateTime, resortMidnight } from "convex/shared/time";

/*
 * S4 · The Products box in the pay panel, on the real backend (pos.payDesk.stockLines): each stock
 * mode's view, methods off until the Warn tick, the tick clearing when numbers move, Block's Reduce
 * and Remove as order edits, stock that can't be read keeping methods off, the collapsed view, and an
 * item a count pauses.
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

function Probe({ orderId, mode = "card" }: { orderId: OrderId; mode?: "card" | "none" | "split" }) {
  const view: OrderView | null | undefined = useQuery(api.pos.orders.getOrder, { orderId });
  if (!view) return null;
  return createElement(PayPanel, { view, mode, onBack: vi.fn(), onPaid: vi.fn() });
}

async function mount(desk: Desk, orderId: OrderId, mode?: "card" | "none" | "split") {
  await act(async () => root.render(createElement(FixtureProvider, { backend: desk }, createElement(Probe, { orderId, mode }))));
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

/** A whole-branch count that pauses sales at the branch, led by Nok; returns the open-round marker. */
function pauseBranch(desk: Desk, branchId: Id<"branches">) {
  return desk.t.run(async (ctx) => {
    const staffGrantId = await ctx.db.insert("staffGrants", {
      email: "nok@example.com", displayName: "Nok", role: "manager", tokenIdentifier: "lead-nok", branchIds: [branchId],
      createdAt: 1, updatedAt: 1, updatedByEmail: "seed",
    });
    await ctx.db.insert("stockGrants", {
      branchId, staffGrantId, roles: { requester: false, approver: false, buyer: false, receiver: false, lead: true }, revision: 1, changedBy: "seed", changedAt: 1,
    });
    const sessionId = await ctx.db.insert("stockCountSessions", {
      branchId, scope: { kind: "branch" }, blind: true, salesMode: "pause", state: "counting", open: true, recountUnits: 3,
      createdBy: "seed", createdByLabel: "Nok", startedAt: 1, lastActivityAt: 1, totals: { lines: 0, counted: 0, changed: 0, overRule: 0 },
      postedLines: 0, skippedLines: 0, revision: 0,
    });
    return ctx.db.insert("stockCountOpenRounds", { branchId, sessionId, scopeKind: "branch", acceptsNewStock: true, salesMode: "pause" });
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
  resetTillAdmission();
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
    // The tick binds the recorded count, so it shows beside sellable; the hint describes the checkbox.
    expect(document.querySelector('[data-testid="pay-stock-on-hand"]')?.textContent).toBe("1 on record");
    expect(document.getElementById(tickBox()!.getAttribute("aria-describedby")!)?.textContent).toContain("Tick only if every unit is in front of you");
    // The panel opened on Card but waits for the tick: nothing was started or armed.
    expect(count(desk, START)).toBe(0);
    expect(methodsOff()).toBe(true);
    await act(async () => tickBox()!.click());
    await settle();
    expect(methodsOff()).toBe(false);
    // Nothing is left to fix, so nothing is announced.
    expect(document.querySelector('[data-testid="pay-stock-status"]')?.textContent).toBe("");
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
    // The change carries the quantity it was worked out from, so a second till's stale press is refused.
    expect(desk.calls.find((call) => call.name === UPDATE)?.args).toMatchObject({ qtyChange: -2, expectedQty: 3 });
    expect(boxText()).toContain("Products · all in stock");
    expect(methodsOff()).toBe(false);

    // Stock runs out: only Remove line is offered, and it removes the row.
    await desk.t.run((ctx) => writeStockMovement(ctx, { branchId: store.branchId, variantId: store.variants[0], delta: -1, kind: "write_off", actor: "stock", sourceKey: "last" }));
    await act(() => desk.refresh());
    await settle();
    expect(button("Reduce to 0")).toBeUndefined();
    await act(async () => button("Remove line: Straw beach hat")!.click());
    await settle();
    expect(count(desk, REMOVE)).toBe(1);
    expect(desk.calls.find((call) => call.name === REMOVE)?.args).toMatchObject({ expected: { qty: 1, unitPrice: 45000 } });
    expect((await desk.t.run((ctx) => ctx.db.query("orderLines").collect())).map((line) => line.variantId)).toEqual([store.variants[1]]);
  }, 30000);

  it("an item a count pauses needs a fix in Off too: the till's refusal, Remove line, and no Reduce", async () => {
    const desk = await createPayDeskBackend();
    const store = await shop(desk, "off", [2, 12]);
    const orderId = await order(desk, store, [3, 1]);
    // A whole-branch count that pauses sales starts after the lines were added; Nok leads stock here.
    const pause = await pauseBranch(desk, store.branchId);
    await act(() => desk.refresh());
    await mount(desk, orderId);
    expect(boxText()).toContain("Being counted. Straw beach hat can't be sold until the count at Beach shop is finished. Ask Nok.");
    expect(boxText()).toContain("Being counted. Coconut body scrub can't be sold");
    expect(box()?.querySelector("h3")?.textContent).toBe("Products · 2 can't be sold now");
    expect(methodsOff()).toBe(true);
    // Short stock would offer Reduce to 2; a paused item can only leave the order.
    expect(button("Reduce to 2")).toBeUndefined();
    expect(button("Remove line: Straw beach hat")).toBeDefined();

    // The count ends: the same order sells again.
    await desk.t.run((ctx) => ctx.db.delete(pause));
    await act(() => desk.refresh());
    await settle();
    expect(boxText()).not.toContain("Being counted");
    expect(methodsOff()).toBe(false);
  }, 30000);

  it.each(["warn", "block"] as const)("%s: a paused item with stock is not called in stock: the title counts it and the hint says to fix it", async (mode) => {
    const desk = await createPayDeskBackend();
    const store = await shop(desk, mode, [5, 12]);
    const orderId = await order(desk, store, [1, 1]);
    await pauseBranch(desk, store.branchId);
    await act(() => desk.refresh());
    await mount(desk, orderId);
    expect(box()?.querySelector("h3")?.textContent).toBe("Products · 2 can't be sold now");
    expect(document.querySelector('[data-testid="pay-stock-status"]')?.textContent).toBe("Fix the products listed to take payment.");
    // Its count isn't shown as good news.
    for (const count of document.querySelectorAll('[data-testid="pay-stock-count"]')) expect(count.className).not.toContain("emerald");
    expect(methodsOff()).toBe(true);
  }, 30000);

  it("a Thai till adding a paused item reads the refusal in Thai", async () => {
    const desk = await createPayDeskBackend();
    const store = await shop(desk, "warn", [5]);
    await pauseBranch(desk, store.branchId);
    const thai: CommerceCopy = {
      t: createTranslator({ locale: "th", messages: commerceTh, namespace: "Commerce" }) as unknown as CommerceCopy["t"],
      money: String, date: String,
    };
    const errors: string[] = [];
    let writes: ReturnType<typeof useOrderWrites> | undefined;
    function Till() {
      const current = useOrderWrites(null, () => {}, (message) => { if (message) errors.push(message); }, undefined, undefined, thai);
      useEffect(() => { writes = current; });
      return null;
    }
    await act(async () => root.render(createElement(Till)));
    await act(async () => {
      await writes!.run(() => desk.rawMutation(api.pos.retail.add, { branchId: store.branchId, variantId: store.variants[0], quantity: 1, expectedPrice: 45000, clientKey: "thai-till-paused" }));
    });
    expect(errors).toEqual(["กำลังนับสต็อก Straw beach hat ยังขายไม่ได้จนกว่าการนับที่ Beach shop จะเสร็จ สอบถาม Nok"]);
  }, 30000);

  it("warn: a tick voided by new numbers stays void when they change back", async () => {
    const desk = await createPayDeskBackend();
    const store = await shop(desk, "warn", [2]);
    const orderId = await order(desk, store, [3]);
    await mount(desk, orderId);
    await act(async () => tickBox()!.click());
    await settle();
    const move = async (delta: number, key: string) => {
      await desk.t.run((ctx) => writeStockMovement(ctx, { branchId: store.branchId, variantId: store.variants[0], delta, kind: delta < 0 ? "write_off" : "direct_receipt", actor: "stock", sourceKey: key }));
      await act(() => desk.refresh());
      await settle();
    };
    await move(-1, "two-to-one");
    await move(1, "one-to-two");
    expect(tickBox()!.checked).toBe(false);
    expect(boxText()).toContain("Stock changed while you were checking. Check again.");
    expect(methodsOff()).toBe(true);
    expect(count(desk, START)).toBe(0);
  }, 30000);

  it("block: a product in a package and on several rows names them and offers only Back to order", async () => {
    const desk = await createPayDeskBackend();
    const store = await shop(desk, "block", [1]);
    const orderId = await order(desk, store, [1]);
    const [productRow] = await desk.t.run((ctx) => ctx.db.query("orderLines").collect());
    await desk.t.run(async (ctx) => {
      const packageId = await ctx.db.insert("packages", { name: "Beach kit", status: "active", sort: 0, revision: 0 });
      const packageVersionId = await ctx.db.insert("packageVersions", {
        packageId, version: 1, name: "Beach kit", price: 45000, validityDays: 180, allowTransfer: false, estimatedSplit: [],
        contents: [{ kind: "product", contentKey: "hat", variantId: store.variants[0], units: 2 }],
      });
      await ctx.db.patch(packageId, { currentVersionId: packageVersionId });
      await ctx.db.insert("orderLines", { orderId, kind: "package", name: "Beach kit", packageVersionId, qty: 1, unitPrice: 45000, catalogUnitPrice: 45000, currency: "THB", createdAt: Date.now() });
    });
    // Any edit refreshes the order's total with the package row on it.
    await desk.rawMutation(api.pos.commands.updateLine.updateLine, { lineId: productRow._id, discount: { type: "amount", value: 1000 } });
    await act(() => desk.refresh());
    await mount(desk, orderId);
    expect(boxText()).toContain("Inside package Beach kit");
    expect(boxText()).toContain("On 2 rows of the order. Change them there.");
    expect(button("Back to order")).toBeTruthy();
    expect(buttons().some((b) => /^Remove|^Reduce/.test(b.getAttribute("aria-label") ?? b.textContent ?? ""))).toBe(false);
    expect(methodsOff()).toBe(true);
  }, 30000);

  it("a started payment hides Reduce and Remove: the order holds it, so Back to order is the way out", async () => {
    const desk = await createPayDeskBackend();
    const store = await shop(desk, "warn", [1]);
    await order(desk, store, [3]);
    const lines = await desk.t.run((ctx) => ctx.db.query("orderLines").collect());
    const row: StockRow = {
      variantId: store.variants[0], label: "Straw beach hat", quantity: 3, onHand: 1, held: 0, sellable: 1, limit: 1, protected: false, packed: false, confirm: true,
      lines: [{ lineId: lines[0]._id, units: 3, package: false, name: "Straw beach hat", qty: 3, unitPrice: 45000 }],
    };
    const onBack = vi.fn();
    const stock = {
      goods: true, state: "ready", ready: false, review: undefined, needs: new Map([[row.variantId, "fix"]]), ticked: () => false, changed: () => false, toggle: vi.fn(),
      lines: { sellMode: "block", branchId: store.branchId, branchName: "Beach shop", branchUnavailable: false, rows: [row] },
    } as unknown as PayStock;
    await act(async () => root.render(createElement(FixtureProvider, { backend: desk }, createElement(PayStockBox, { stock, disabled: false, locked: true, onBack }))));
    await settle();
    expect(boxText()).toContain("Payment has started. Go back to the order to change it.");
    expect(button("Reduce to 1")).toBeUndefined();
    expect(button("Remove line: Straw beach hat")).toBeUndefined();
    await act(async () => button("Back to order")!.click());
    expect(onBack).toHaveBeenCalledOnce();
  }, 30000);

  it("nothing to charge: a lot expiring within ten minutes doesn't stop a sale that settles at once", async () => {
    const desk = await createPayDeskBackend();
    const store = await shop(desk, "warn", [0]);
    await desk.t.run(async (ctx) => {
      await ctx.db.insert("stockTracking", { variantId: store.variants[0], enabledBy: "seed", enabledAt: Date.now() });
      await writeStockMovement(ctx, { branchId: store.branchId, variantId: store.variants[0], delta: 3, kind: "opening", actor: "seed", sourceKey: "soon", lotReceipt: { code: "L-SOON", expiresAt: Date.now() + 5 * 60_000 } });
    });
    const orderId = await order(desk, store, [1]);
    const [line] = await desk.t.run((ctx) => ctx.db.query("orderLines").collect());
    await desk.rawMutation(api.pos.commands.updateLine.updateLine, { lineId: line._id, discount: { type: "percent", value: 10000 } });
    await act(() => desk.refresh());
    await mount(desk, orderId, "none");
    expect(boxText()).toContain("From lot L-SOON");
    expect(boxText()).not.toContain("expire before the ten-minute checkout hold");
    await act(async () => button("Close ฿0")!.click());
    await settle();
    expect((await desk.orderDoc(orderId))?.status).toBe("paid");
  }, 30000);

  it("close ฿0 with products opens the pay panel, where the stock check comes first", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await order(desk, await shop(desk, "warn", [1]), [3]);
    // Only the rows matter here: an order with a product row.
    const view = { order: { _id: orderId, revision: 1 }, lines: [{ kind: "product" }] } as unknown as OrderView;
    const onReview = vi.fn();
    await act(async () => root.render(createElement(FixtureProvider, { backend: desk }, createElement(CloseWithAttempt, { view, disabled: false, onPaid: vi.fn(), onReview, mode: "ready" }))));
    await settle();
    await act(async () => button("Close ฿0")!.click());
    await settle();
    expect(onReview).toHaveBeenCalledOnce();
    expect(count(desk, START)).toBe(0);
  }, 30000);

  it("a lot crossing the hold's edge is re-checked on time, keeping the last answer meanwhile", async () => {
    // A quarter to midnight: today's lot is good for fifteen more minutes.
    vi.setSystemTime(resortDateTime("2026-11-19", "23:45"));
    const desk = await createPayDeskBackend();
    const store = await shop(desk, "warn", [0]);
    await desk.t.run(async (ctx) => {
      await ctx.db.insert("stockTracking", { variantId: store.variants[0], enabledBy: "seed", enabledAt: Date.now() });
      await writeStockMovement(ctx, { branchId: store.branchId, variantId: store.variants[0], delta: 3, kind: "opening", actor: "seed", sourceKey: "quarter", lotReceipt: { code: "L-QTR", expiresAt: resortMidnight("2026-11-19") } });
    });
    const orderId = await order(desk, store, [1]);
    await mount(desk, orderId, "split");
    expect(boxText()).toContain("Products · all in stock");
    const seen: string[] = [];
    const watch = new MutationObserver(() => seen.push(boxText()));
    watch.observe(document.body, { subtree: true, childList: true, characterData: true });
    // Five minutes on, the lot ends inside a new checkout hold.
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000 + 1_000); });
    await settle();
    watch.disconnect();
    expect(boxText()).toContain("Some units expire before the ten-minute checkout hold ends.");
    expect(seen.some((text) => text.includes("Checking stock"))).toBe(false);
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
    expect(boxText()).toContain("Lots can't go below zero in any mode.");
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
    expect(notice).toContain("Straw beach hat: sold 3, 1 was sellable.");
  }, 30000);
});
