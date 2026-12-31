// @vitest-environment happy-dom
import { seedTestBranch } from '../../convex/testing/staff.test-support';
import { useQuery } from "convex/react";
import { act } from "../support/checkout-act";
import { act as actNow, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "convex/_generated/api";
import type { FunctionArgs } from "convex/server";
import type { Id } from "convex/_generated/dataModel";
import type { OrderId, OrderView, PaymentAttemptView } from "@/components/checkout/types";
import { FixtureProvider } from "../support/convex-client";
import { PayPanel } from "@/components/checkout/PayPanel";
import { deviceKey, resumeMode } from "@/components/checkout/pay-desk";
import { claimTabKey, resetTabKey } from "@/components/checkout/pay-desk-tab";
import { deskStep, equalParts, externalTenderSlots, methodsWithinRows, paidFundingRows, stillToCharge } from "@/components/checkout/pay-desk-rules";
import { cashNotes } from "@/components/checkout/checkout-ui";
import { resetTillAdmission } from "@/components/checkout/pay-desk-backend";
import { payRefusal, tillLabelOf } from "@/components/checkout/pay-desk-attempts";
import { resortTodayIso } from "convex/shared/time";
import { createPayDeskBackend } from "../support/paydesk-backend";

/*
 * The pay desk (v27 Paying, D18): Card in two taps, cash received and change,
 * resume on the same till, another till's payment, a lost answer, split with a reload, money taken
 * but the sale not saved, Pay the room first, and a device that isn't a till yet or was retired.
 * Every step crosses the registered Convex functions through the checkout's own Convex hooks.
 */

let root: Root;
type Desk = Awaited<ReturnType<typeof createPayDeskBackend>>;
const ACKNOWLEDGE = "commerce/tills:acknowledge";
const START = "pos/commands/startPaymentAttempt:startPaymentAttempt";
const ARM = "pos/commands/armPaymentLeg:armPaymentLeg";
const RECORD = "pos/commands/recordPaymentLeg:recordPaymentLeg";
const SETTLE = "pos/commands/settleOrder:settlePaymentAttempt";
/** The panel's own two calls: start and arm, then record the last part and settle. The four above are for one step alone. */
const START_ARM = "pos/commands/oneCallPayment:startAndArm";
const RECORD_SETTLE = "pos/commands/oneCallPayment:recordAndSettle";

const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button")];
const button = (text: string) => buttons().find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === text);
const text = () => document.body.textContent ?? "";
const tick = (ms = 50) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const settle = async () => { for (let i = 0; i < 12; i++) await tick(); };
/** Each tap a person makes, in order: the journey's tap list. */
let taps: string[] = [];
const tap = async (label: string) => {
  await settle();
  const target = button(label);
  expect(target, `${label} in: ${text()}`).toBeTruthy();
  expect(target!.disabled, `${label} enabled`).toBe(false);
  taps.push(label);
  await act(async () => target!.click());
  await settle();
};
const input = (selector: string, value: string) => act(async () => {
  const el = document.querySelector<HTMLInputElement>(selector)!;
  expect(el, selector).toBeTruthy();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const chip = async (group: string, label: string) => {
  const el = document.querySelector(`[aria-label="${group}"]`)!;
  expect(el, group).toBeTruthy();
  await act(async () => [...el.querySelectorAll("button")].find((b) => b.textContent === label)!.click());
};
const count = (desk: Desk, ...names: string[]) => desk.calls.filter((call) => names.includes(call.name)).length;
/** The next of these calls never reaches the server. */
const neverArrives = (desk: Desk, name: string) => desk.sendFirst(name, async () => { throw new Error("Connection lost"); });
const lost = () => document.querySelector('[data-testid="pay-offline"]')?.textContent;

type CreditProps = Pick<ComponentProps<typeof PayPanel>, "credit" | "paidCreditTender">;

function Probe({ orderId, mode, onBack, onPaid, resume, credit }: { orderId: OrderId; mode: ComponentProps<typeof PayPanel>["mode"]; onBack: () => void; onPaid: () => void; resume?: boolean; credit?: CreditProps }) {
  const view: OrderView | null | undefined = useQuery(api.pos.orders.getOrder, { orderId });
  if (!view) return null;
  // The order panel reopens an attempt in its own mode (resumeMode), as after a reload.
  const opened = resume && view.paymentAttempt ? resumeMode(view.paymentAttempt.legs) : mode;
  return createElement(PayPanel, { view, mode: opened, onBack, onPaid, ...credit });
}

async function mount(desk: Desk, orderId: OrderId, mode: ComponentProps<typeof PayPanel>["mode"], resume = false, credit?: CreditProps) {
  const onBack = vi.fn();
  const onPaid = vi.fn();
  const provider = { backend: desk };
  await act(async () => root.render(createElement(FixtureProvider, provider, createElement(Probe, { orderId, mode, onBack, onPaid, resume, credit }))));
  await settle();
  return { onBack, onPaid };
}

/** A reload: the page goes, the same till (localStorage) comes back to the same order. */
async function reload(desk: Desk, orderId: OrderId) {
  await act(async () => root.unmount());
  resetTillAdmission();
  // A new page keeps nothing it read: every reader starts from loading, as on the live transport.
  desk.forget();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  return mount(desk, orderId, "cash", true);
}

/** Product sales on or off (the owner's switch), as a settings row. */
const productSales = (desk: Desk, flag: "everyone" | "off") => desk.t.run(async (ctx) => {
  const row = (await ctx.db.query("commerceSettings").first())!;
  await ctx.db.patch(row._id, { saleSwitches: { ...row.saleSwitches, products: flag } });
});

/** A product sale: the owner can switch product sales off after the card was charged (the sale can't be saved as it is). */
async function productOrder(desk: Desk, price: number) {
  await productSales(desk, "everyone");
  const orderId = await desk.order([{ name: "Tote", price }]);
  await desk.t.run(async (ctx) => {
    const branchId = await seedTestBranch(ctx);
    const productId = await ctx.db.insert("products", { categoryId: await ctx.db.insert("productCategories", { name: "Shop", sort: 0 }), name: "Tote", status: "active", vatProfile: "standard", options: [], minPrice: price, maxPrice: price, variantCount: 1, sort: 0, revision: 0 });
    const variantId = await ctx.db.insert("productVariants", { productId, optionValueIds: [], label: "Tote", price, status: "active", revision: 0 });
    await ctx.db.insert("stockLevels", { branchId, productId, variantId, onHand: 5, revision: 0 });
    const line = (await ctx.db.query("orderLines").first())!;
    await ctx.db.patch(line._id, { kind: "product", variantId });
  });
  await desk.refresh();
  return { orderId };
}

// The attempt panel is a lazy chunk; load it once so React.lazy resolves within a tick.
beforeAll(async () => {
  await Promise.all([import("@/components/checkout/PayDeskPanel"), import("@/components/checkout/PayRecovery"), import("@/components/checkout/PayDeskNotices")]);
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(new Date("2026-11-19T07:00:00Z"));
  localStorage.setItem("checkout.deviceKey", "front-desk-ipad-0000000000000001");
  sessionStorage.clear();
  resetTillAdmission();
  resetTabKey();
  taps = [];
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

describe("pay desk rules", () => {
  it("shows a fresh instruction only for a part armed by this panel", () => {
    const leg = { key: "k-1", direction: "collect" as const, method: "card" as const, amount: 120000, state: "instructed" as const, received: null, change: null, reference: null, instructedAt: 1 };
    const attempt = { attemptId: "a" as Id<"paymentAttempts">, orderId: "o" as OrderId, status: "collecting" as const, ownerRevision: 0, tillLabel: "", staffName: "", mine: true, due: 120000, legs: [leg], vouchers: [], refusal: null, recovery: null, startedAt: 0 };
    expect(deskStep(attempt, new Set(["k-1"]))).toEqual({ kind: "instruct", leg });
    expect(deskStep(attempt, new Set())).toEqual({ kind: "checkPrevious", leg });
    // Sent before a handover: armed here once, but the server says check, so it never instructs again.
    const handedBack = { ...leg, checkPrevious: true };
    expect(deskStep({ ...attempt, ownerRevision: 4, legs: [handedBack] }, new Set(["k-1"]))).toEqual({ kind: "checkPrevious", leg: handedBack });
    expect(deskStep({ ...attempt, legs: [{ ...leg, state: "taken" }] }, new Set())).toEqual({ kind: "settle" });
    expect(deskStep({ ...attempt, legs: [{ ...leg, state: "declined" }] }, new Set())).toEqual({ kind: "plan" });
    expect(deskStep({ ...attempt, mine: false }, new Set())).toEqual({ kind: "elsewhere" });
    expect(deskStep({ ...attempt, status: "recovering", legs: [] }, new Set())).toEqual({ kind: "settle" });
    expect(stillToCharge({ ...attempt, legs: [{ ...leg, amount: 50000, state: "taken" }] }, 0)).toBe(70000);
    expect(resumeMode([{ method: "card", state: "taken" }, { method: "transfer", state: "planned" }])).toBe("split");
    expect(resumeMode([{ method: "cash", state: "declined" }])).toBe("cash");
  });

  it("reserves split and recovery slots only for paid funding", () => {
    const voucher = { voucherId: "v" as Id<"vouchers">, paid: 50, goodwill: 0, maskedCode: "" };
    const goodwill = { paid: 0, goodwill: 100 };
    const mixed = { paid: 50, goodwill: 50 };

    expect(externalTenderSlots({ vouchers: [], credit: { paid: 1 } })).toBe(2);
    expect(externalTenderSlots({ vouchers: [] })).toBe(3);
    expect(externalTenderSlots({ vouchers: [], credit: goodwill })).toBe(3);
    expect(externalTenderSlots({ vouchers: [voucher], credit: mixed })).toBe(1);

    const kept = [{ method: "cash" as const }, { method: "card" as const }];
    const all = ["cash", "card", "transfer"] as const;
    expect(methodsWithinRows(kept, paidFundingRows({ vouchers: [], credit: mixed }), all)).toEqual(["cash", "card"]);
    expect(methodsWithinRows(kept, paidFundingRows({ vouchers: [], credit: goodwill }), all)).toEqual(all);
  });

  it("keeps the receipt within three payment rows and maps the server's refusals", () => {
    expect(methodsWithinRows([{ method: "cash" }, { method: "card" }], 1, ["cash", "promptpay", "card", "transfer"])).toEqual(["cash", "card"]);
    expect(methodsWithinRows([{ method: "cash" }], 0, ["cash", "promptpay"])).toEqual(["cash", "promptpay"]);
    expect(payRefusal({ code: "payment_handed_over", message: "" })).toEqual({ code: "PAYMENT_HANDED_OVER" });
    expect(payRefusal({ code: "TILL_NEEDS_RELOAD", message: "Reload" })).toEqual({ code: "TILL_NEEDS_RELOAD" });
    const shortages = [{ variantId: "v1", label: "Natural", quantity: 2, sellable: 1 }];
    expect(payRefusal({ code: "stock_short", message: "Not enough stock.", shortages } as never)).toEqual({ code: "STOCK_SHORT", shortages });
    expect(payRefusal({ code: "pay_room_first", message: "Pay the room first." })).toEqual({ code: "SERVER", reason: "pay_room_first", message: "Pay the room first." });
  });
});

describe("this browser and this tab", () => {
  /** A LockManager whose locks other pages can hold, for duplicated tabs. */
  function fakeLocks() {
    const held = new Set<string>();
    const locks = {
      held,
      request(name: string, options: { ifAvailable?: boolean; signal?: AbortSignal }, callback: (lock: object | null) => unknown) {
        if (held.has(name)) {
          if (options.signal) return new Promise((_, reject) => options.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))));
          return Promise.resolve(callback(null));
        }
        held.add(name);
        return Promise.resolve(callback({ name }));
      },
    };
    vi.spyOn(navigator, "locks", "get").mockReturnValue(locks as unknown as LockManager);
    return locks;
  }

  it("keeps the device key and this tab's key across a reload, and gives a duplicated tab its own", async () => {
    vi.useRealTimers();
    const locks = fakeLocks();
    const device = deviceKey();
    expect(device).toMatch(/^[A-Za-z0-9_-]{20,128}$/);
    expect(deviceKey()).toBe(device);
    const tab = await claimTabKey();
    expect(tab).toMatch(/^[A-Za-z0-9_-]{20,128}$/);
    expect(tab).not.toBe(device);
    // A reload: the page it replaces lets go of the key, sessionStorage keeps it.
    resetTabKey();
    locks.held.clear();
    expect(await claimTabKey()).toBe(tab);
    // A duplicated tab copies sessionStorage, but the original page still holds the key.
    resetTabKey();
    const duplicate = await claimTabKey();
    expect(duplicate).toMatch(/^[A-Za-z0-9_-]{20,128}$/);
    expect(duplicate).not.toBe(tab);
    expect(sessionStorage.getItem("checkout.tabKey")).toBe(duplicate);
    expect(deviceKey()).toBe(device);
  });

  it("shows another tab's payment as in progress elsewhere, never as this tab's", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
    await mount(desk, orderId, "card");
    expect(text()).toContain("Charge ฿1,200 on the terminal");
    // A second tab of the same browser and person opens the same order.
    await act(async () => root.unmount());
    sessionStorage.clear();
    resetTabKey();
    desk.forget();
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await mount(desk, orderId, "card", true);
    expect(text()).toMatch(/Payment in progress on Till \d+ · Ploy/);
    expect(text()).not.toContain("on the terminal");
    expect(text()).not.toContain("Check previous payment");
    expect(button("Taken")).toBeUndefined();
    expect(count(desk, START_ARM, ARM)).toBe(1);
  }, 30000);

  it("makes a new device a till as the pay panel opens, then takes the payment on it", async () => {
    const desk = await createPayDeskBackend({ newDevice: true });
    const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
    // Another till was here first: this device gets its own, found by its key.
    await desk.otherAcknowledgedTill();
    const { onPaid } = await mount(desk, orderId, "card");
    const mine = localStorage.getItem("checkout.tillId");
    expect((await desk.tills()).filter((till) => till.key === "payment")).toHaveLength(2);
    expect(count(desk, ACKNOWLEDGE)).toBe(1);
    expect(text()).toContain("Charge ฿1,200 on the terminal");
    await tap("Confirm ฿1,200");
    expect(onPaid).toHaveBeenCalledOnce();
    expect((await desk.attempts())[0]).toMatchObject({ status: "settled", tillId: mine });
  }, 30000);

  it("asks for a reload when the device couldn't become a till, and takes the payment after it", async () => {
    const desk = await createPayDeskBackend({ newDevice: true });
    const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
    desk.sendFirst(ACKNOWLEDGE, async () => { throw new Error("Connection lost"); });
    await mount(desk, orderId, "card");
    expect(document.querySelector('[data-testid="till-reload"]')?.textContent).toContain("Reload this till to take payments again");
    expect(text()).not.toContain("on the terminal");
    expect(await desk.attempts()).toHaveLength(0);
    await reload(desk, orderId);
    expect(text()).toContain("Collect ฿1,200 cash");
    expect(count(desk, ACKNOWLEDGE)).toBe(1);
  }, 30000);

  it("says a retired till can't take payment, instead of asking for a reload that wouldn't help", async () => {
    const desk = await createPayDeskBackend({ role: "manager" });
    const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
    await desk.rawMutation(api.commerce.tills.retire, { tillId: localStorage.getItem("checkout.tillId") as Id<"tills">, reason: "Lost tablet" });
    await mount(desk, orderId, "card");
    expect(document.querySelector('[data-testid="till-retired"]')?.textContent).toContain("This till can't take payment any more");
    expect(document.querySelector('[data-testid="till-reload"]')).toBeNull();
    expect(text()).not.toContain("on the terminal");
    expect(await desk.attempts()).toHaveLength(0);
    expect(count(desk, ACKNOWLEDGE)).toBe(0);
  }, 30000);
});

describe("another till's payment (astra r1 m9)", () => {
  it("names the till once the server sends its label, and says another till until then", async () => {
    expect(tillLabelOf({ tillLabel: "Front desk iPad" })).toBe("Front desk iPad");
    expect(tillLabelOf({ tillId: "t1" })).toBe("");
    const { InProgressElsewhere } = await import("@/components/checkout/PayRecovery");
    const attempt = { attemptId: "a1", orderId: "o1", status: "collecting", ownerRevision: 0, staffName: "Nok", mine: false, due: 0, legs: [], vouchers: [], refusal: null, recovery: null, startedAt: 0 } as unknown as PaymentAttemptView;
    const desk = await createPayDeskBackend();
    const render = (tillLabel: string) => act(async () => root.render(createElement(FixtureProvider, { backend: desk },
      createElement(InProgressElsewhere, { attempt: { ...attempt, tillLabel } }))));
    await render("Front desk iPad");
    expect(text()).toContain("Payment in progress on Front desk iPad · Nok");
    expect(text()).not.toContain("another till");
    await render("");
    expect(text()).toContain("Payment in progress on another till · Nok");
  });
});

/** A dense stay with a room-bill tote: too large to pay in one go (v27 Settlement). */
async function denseStay() {
  const desk = await createPayDeskBackend();
  const orderId = await desk.order([{ name: "Tote", price: 35000 }]);
  // A dense stay with a room-bill item: too large to pay in one go (v27 Settlement).
  await desk.t.run(async (ctx) => {
    const propertyId = await ctx.db.insert("properties", { slug: "villa", name: "Villa 12", tagline: "", description: "", pricePerNight: 30000, currency: "THB", maxGuests: 4, bedrooms: 2, bathrooms: 2, area: 100, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: "active" });
    const bookingId = await ctx.db.insert("bookings", { propertyId, guestName: "Guest", guestPhone: "0812345678", guestPhoneDigits: "0812345678", checkIn: "2026-11-18", checkOut: "2026-11-20", guests: 2, nights: 601, subtotal: 60000, discountAmount: 0, total: 60000, amountPaid: 0, amountRefunded: 0, currency: "THB", paymentStatus: "pending", confirmationCode: "STAY", accessToken: "test-only", status: "confirmed", createdAt: Date.now() });
    const productId = await ctx.db.insert("products", { categoryId: await ctx.db.insert("productCategories", { name: "Shop", sort: 0 }), name: "Tote", status: "active", vatProfile: "standard", options: [], minPrice: 35000, maxPrice: 35000, variantCount: 1, sort: 0, revision: 0 });
    const variantId = await ctx.db.insert("productVariants", { productId, optionValueIds: [], label: "Tote", price: 35000, status: "active", revision: 0 });
    // In stock, so the pay panel's stock check has nothing to ask before Pay the room first.
    await ctx.db.insert("stockLevels", { branchId: await seedTestBranch(ctx), productId, variantId, onHand: 5, revision: 0 });
    const line = (await ctx.db.query("orderLines").first())!;
    await ctx.db.patch(line._id, { kind: "product", variantId });
    return bookingId;
  }).then((bookingId) => desk.otherTill("ploy@example.com").mutation(api.pos.commands.attach.attach, { orderId, bookingId }));
  return { desk, orderId };
}

describe("taking a payment", () => {
  it("takes a card in two taps, with the part armed on the server before the instruction shows", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
    taps.push("Card"); // The order panel's Card tap opens this panel.
    const { onPaid } = await mount(desk, orderId, "card");
    expect(text()).toContain("Charge ฿1,200 on the terminal");
    const [armed] = await desk.attempts();
    expect(armed.legs).toMatchObject([{ method: "card", amount: 120000, state: "instructed" }]);
    expect((await desk.orderDoc(orderId))?.activeAttemptId).toBe(armed._id);
    await tap("Confirm ฿1,200");
    expect(taps).toEqual(["Card", "Confirm ฿1,200"]);
    expect(onPaid).toHaveBeenCalledOnce();
    expect(await desk.payments()).toMatchObject([{ method: "card", amount: 120000 }]);
    expect((await desk.attempts())[0]).toMatchObject({ status: "settled", legs: [{ state: "taken" }] });
  }, 30000);

  it("collects cash with what was handed over and the change on the same panel", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Tea", price: 60000 }]);
    const { onPaid } = await mount(desk, orderId, "cash");
    expect(text()).toContain("Collect ฿600 cash");
    await tap("฿1,000");
    expect(document.querySelector('[data-testid="cash-change"]')?.textContent).toBe("฿400");
    await tap("Confirm · ฿600 cash received");
    expect(onPaid).toHaveBeenCalledOnce();
    expect(await desk.payments()).toMatchObject([{ method: "cash", amount: 60000, received: 100000 }]);
  }, 30000);

  it("resumes on the same till after a reload with Check previous payment, never a second charge", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Tea", price: 490000 }]);
    await mount(desk, orderId, "card");
    expect(text()).toContain("Charge ฿4,900 on the terminal");
    const { onPaid } = await reload(desk, orderId);
    expect(text()).toContain("Check previous payment");
    expect(text()).toContain("Card ฿4,900 · 14:00");
    expect(text()).not.toContain("on the terminal");
    expect(button("Cash")?.disabled).toBe(true);
    expect(count(desk, START_ARM, ARM)).toBe(1);
    await tap("Taken");
    expect(onPaid).toHaveBeenCalledOnce();
    expect(count(desk, START_ARM, ARM)).toBe(1);
    expect(await desk.payments()).toHaveLength(1);
  }, 30000);

  it("shows another till's payment as in progress elsewhere; a manager takes over with Check previous", async () => {
    const desk = await createPayDeskBackend({ role: "manager" });
    const orderId = await desk.order([{ name: "Tea", price: 260000 }]);
    const other = desk.otherTill("nok@example.com");
    await desk.t.run(async (ctx) => ctx.db.insert("staffGrants", { branchIds: [await seedTestBranch(ctx)], email: "nok@example.com", tokenIdentifier: "https://test.clerk.dev|nok@example.com", role: "cashier", revision: 1, createdAt: 0, updatedAt: 0, updatedByEmail: "system:seed" }));
    const order = (await desk.orderDoc(orderId))!;
    const till2 = await desk.otherAcknowledgedTill();
    const started = await other.mutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, {
      orderId, ...till2, clientKey: "other-till", expectedRevision: order.revision, expectedDue: 260000, businessDate: resortTodayIso(),
      customers: [], vouchers: [], legs: [{ key: "card-1", method: "card", amount: 260000 }],
    });
    if (started.status !== "ready") throw new Error(JSON.stringify(started));
    await other.mutation(api.pos.commands.armPaymentLeg.armPaymentLeg, { attemptId: started.attempt.attemptId, ownerRevision: 0, ...till2, legKey: "card-1" });
    const { onPaid } = await mount(desk, orderId, "card", true);
    expect(text()).toMatch(/Payment in progress on Till \d+ · Nok/);
    expect(button("Take over")?.disabled).toBe(true);
    await act(async () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await tap("Take over");
    expect(text()).toContain("Check previous payment");
    expect(text()).not.toContain("on the terminal");
    await tap("Not taken");
    await tap("Card");
    expect(text()).toContain("Charge ฿2,600 on the terminal");
    await tap("Confirm ฿2,600");
    expect(onPaid).toHaveBeenCalledOnce();
    expect(await desk.payments()).toMatchObject([{ method: "card", amount: 260000 }]);
  }, 30000);

  it("keeps a lost answer retryable: Retry sends the same step and the sale is recorded once", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
    const { onPaid } = await mount(desk, orderId, "promptpay");
    expect(text()).toContain("Request ฿1,200 by PromptPay");
    desk.loseNext(RECORD_SETTLE);
    desk.loseNext(RECORD);
    await tap("Confirm ฿1,200");
    expect(lost()).toContain("No answer from the server");
    expect(onPaid).not.toHaveBeenCalled();
    await tap("Retry");
    expect(onPaid).toHaveBeenCalledOnce();
    expect(count(desk, RECORD_SETTLE)).toBe(2);
    expect(count(desk, SETTLE)).toBe(0);
    expect(await desk.payments()).toHaveLength(1);
  }, 30000);

  it("says when the till is offline", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
    await mount(desk, orderId, "card");
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await act(async () => window.dispatchEvent(new Event("offline")));
    expect(document.querySelector('[data-testid="pay-offline"]')?.textContent).toContain("Offline");
  }, 30000);

  it.each([true, false])("offers a third split part only when credit is a discount (paid=%s)", async (paidCreditTender) => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
    await mount(desk, orderId, "split", false, { credit: 20000, paidCreditTender });

    expect(document.querySelectorAll('[data-testid="split-part"]')).toHaveLength(2);
    expect(Boolean(button("Add payment"))).toBe(!paidCreditTender);
    if (!paidCreditTender) {
      await tap("Add payment");
      expect(document.querySelectorAll('[data-testid="split-part"]')).toHaveLength(3);
    }
  });

  it("splits across parts, survives a reload with the taken part locked, and changes the untouched rest", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Robe", price: 300000 }, { name: "Oil", price: 200000 }]);
    await mount(desk, orderId, "split");
    await chip("Payment 1 method", "Card");
    await chip("Payment 2 method", "Transfer");
    await input('[aria-label="Payment 1 amount"]', "3000");
    expect(document.querySelector('[data-testid="split-remaining"]')?.textContent).toBe("Covered · ฿5,000 in 2 payments");
    await tap("Charge ฿3,000");
    expect(text()).toContain("Charge ฿3,000 on the terminal");
    await tap("Confirm ฿3,000");
    expect(text()).toContain("Card ฿3,000 · taken");
    const { onPaid } = await reload(desk, orderId);
    expect(text()).toContain("Card ฿3,000 · taken");
    expect(document.querySelector('[aria-label="Payment 2 method"] [aria-pressed="true"], [aria-label="Payment 2 method"] [data-state="on"]')?.textContent).toBe("Transfer");
    await chip("Payment 2 method", "PromptPay");
    await tap("Charge ฿2,000");
    expect(text()).toContain("Request ฿2,000 by PromptPay");
    await tap("Confirm ฿2,000");
    expect(onPaid).toHaveBeenCalledOnce();
    expect(await desk.payments()).toMatchObject([{ method: "card", amount: 300000 }, { method: "promptpay", amount: 200000 }]);
  }, 30000);

  it("shows a fresh instruction only when its own arm call armed the part: a second tab's Charge reconciles (sol r1 B1)", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Robe", price: 300000 }, { name: "Oil", price: 200000 }]);
    await mount(desk, orderId, "split");
    await chip("Payment 1 method", "Card");
    await input('[aria-label="Payment 1 amount"]', "3000");
    // Another tab on this till taps the same Charge a moment earlier: its arm wins.
    desk.sendFirst(START_ARM, (args) => desk.rawMutation(api.pos.commands.oneCallPayment.startAndArm, args as FunctionArgs<typeof api.pos.commands.oneCallPayment.startAndArm>));
    await tap("Charge ฿3,000");
    expect(text()).not.toContain("Charge ฿3,000 on the terminal");
    expect(text()).toContain("Check previous payment");
    expect(text()).toContain("Card ฿3,000 · 14:00");
    expect((await desk.attempts())[0].legs.filter((leg) => leg.state === "instructed")).toHaveLength(1);
  }, 30000);

  it("a reload during a give-back asks what the terminal shows, never to refund again; done, it says what was given back (astra r1 B2, m7)", async () => {
    const desk = await createPayDeskBackend();
    const { orderId } = await productOrder(desk, 190000);
    await mount(desk, orderId, "card");
    expect(text()).toContain("Charge ฿1,900 on the terminal");
    // The owner switches product sales off after the card was charged.
    await productSales(desk, "off");
    await act(() => desk.refresh());
    await tap("Confirm ฿1,900");
    expect(text()).toContain("Money taken · sale not saved");
    await tap("Give all the money back");
    expect(text()).toContain("Refund ฿1,900 on the terminal");
    const { onPaid } = await reload(desk, orderId);
    expect(text()).toContain("Check previous refund");
    expect(text()).toContain("Card ฿1,900 · 14:00");
    expect(text()).toContain("What does the terminal show?");
    expect(text()).not.toContain("on the terminal");
    await tap("Given back");
    expect(text()).not.toContain("Nothing was taken");
    const given = document.querySelector('[data-testid="money-given-back"]')?.textContent ?? "";
    expect(given).toContain("Card ฿1,900 taken");
    expect(given).toContain("Card ฿1,900 given back");
    expect(given).toContain("Kept · ฿0");
    expect(onPaid).not.toHaveBeenCalled();
    expect(await desk.payments()).toHaveLength(0);
  }, 30000);

  it("reloads a split exactly as planned: the untouched rest keeps its method and amount (astra r1 M4)", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Robe", price: 300000 }, { name: "Oil", price: 200000 }]);
    await mount(desk, orderId, "split");
    await chip("Payment 1 method", "Card");
    await chip("Payment 2 method", "Transfer");
    await input('[aria-label="Payment 1 amount"]', "3000");
    await tap("Charge ฿3,000");
    await tap("Confirm ฿3,000");
    const { onPaid } = await reload(desk, orderId);
    expect(text()).toContain("Card ฿3,000 · taken");
    const parts = [...document.querySelectorAll('[data-testid="split-part"][data-state="planned"]')];
    expect(parts.map((part) => part.querySelector("h3")?.textContent)).toEqual(["Payment 2 · rest"]);
    expect(text()).not.toContain("Payment 3");
    expect(document.querySelector('[aria-label="Payment 2 amount"]')?.textContent).toBe("2,000");
    expect(document.querySelector('[aria-label="Payment 2 method"] [data-state="on"]')?.textContent).toBe("Transfer");
    await chip("Payment 2 method", "PromptPay");
    expect(text()).not.toContain("Enter an amount");
    await tap("Charge ฿2,000");
    await tap("Confirm ฿2,000");
    expect(onPaid).toHaveBeenCalledOnce();
    expect(await desk.payments()).toMatchObject([{ method: "card", amount: 300000 }, { method: "promptpay", amount: 200000 }]);
  }, 30000);

  it("after a reload, Check previous cash shows the change for what was handed over (astra r1 M6)", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Robe", price: 500000 }]);
    await mount(desk, orderId, "cash");
    await input('input[inputmode="decimal"]', "5500");
    expect(document.querySelector('[data-testid="cash-change"]')?.textContent).toBe("฿500");
    expect((await desk.attempts())[0].legs[0]).toMatchObject({ tendered: 550000 });
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith("checkout.cash.")) sessionStorage.removeItem(key);
    }
    const { onPaid } = await reload(desk, orderId);
    expect(text()).toContain("Check previous cash");
    expect(document.querySelector<HTMLInputElement>('[data-testid="check-previous"] input')?.value).toBe("5500");
    expect(document.querySelector('[data-testid="check-previous"] [data-testid="cash-change"]')?.textContent).toBe("฿500");
    await input('[data-testid="check-previous"] input', "4000");
    expect(button("Short ฿1,000")?.disabled).toBe(true);
    await input('[data-testid="check-previous"] input', "5500");
    await tap("Taken");
    expect(onPaid).toHaveBeenCalledOnce();
    expect(await desk.payments()).toMatchObject([{ method: "cash", amount: 500000, received: 550000 }]);
  }, 30000);

  it("keeps a corrected drawer amount across a second reload and records it on Taken (r3 major)", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Robe", price: 500000 }]);
    await mount(desk, orderId, "cash");
    await input('input[inputmode="decimal"]', "5500");
    await reload(desk, orderId);
    await input('[data-testid="check-previous"] input', "5600");
    expect(document.querySelector('[data-testid="check-previous"] [data-testid="cash-change"]')?.textContent).toBe("฿600");
    // Saved on the server too, for a reload that loses this tab's draft.
    expect((await desk.attempts())[0].legs[0]).toMatchObject({ tendered: 560000 });
    await reload(desk, orderId);
    expect(document.querySelector<HTMLInputElement>('[data-testid="check-previous"] input')?.value).toBe("5600");
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith("checkout.cash.")) sessionStorage.removeItem(key);
    }
    const { onPaid } = await reload(desk, orderId);
    expect(document.querySelector<HTMLInputElement>('[data-testid="check-previous"] input')?.value).toBe("5600");
    expect(document.querySelector('[data-testid="check-previous"] [data-testid="cash-change"]')?.textContent).toBe("฿600");
    await tap("Taken");
    expect(onPaid).toHaveBeenCalledOnce();
    expect(await desk.payments()).toMatchObject([{ method: "cash", amount: 500000, received: 560000 }]);
  }, 30000);

  it("leaves the drawer amount blank after a reload once the correction was short (r3 major)", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Robe", price: 500000 }]);
    await mount(desk, orderId, "cash");
    await input('input[inputmode="decimal"]', "5500");
    await reload(desk, orderId);
    await input('[data-testid="check-previous"] input', "4000");
    expect((await desk.attempts())[0].legs[0].tendered).toBeUndefined();
    await reload(desk, orderId);
    expect(document.querySelector<HTMLInputElement>('[data-testid="check-previous"] input')?.value).toBe("");
    expect(button("Short ฿5,000")?.disabled).toBe(true);
  }, 30000);

  it("requires a drawer amount when the previous cash instruction has no saved tender", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
    await mount(desk, orderId, "cash");
    await reload(desk, orderId);
    const check = document.querySelector('[data-testid="check-previous"]');
    expect(check?.querySelector("input")?.value).toBe("");
    expect(check?.querySelector<HTMLButtonElement>('[data-testid="previous-taken"]')?.disabled).toBe(true);
    expect(await desk.payments()).toEqual([]);
  }, 30000);

  it("starts nothing while disconnected: the methods are off and the banner says why (astra r1 M5)", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await mount(desk, orderId, "split");
    expect(document.querySelector('[data-testid="pay-offline"]')?.textContent).toContain("New payments can't start until the connection is back");
    for (const label of ["Cash", "PromptPay", "Card", "Transfer", "Split payment"]) expect(button(label)?.disabled, label).toBe(true);
    expect(count(desk, START_ARM, START)).toBe(0);
  }, 30000);

  it("shows Money taken · sale not saved with what was kept, and finishes the sale once", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
    const me = desk.otherTill("ploy@example.com");
    const customerId = await me.mutation(api.pos.customers.createCustomer, { name: "Maya Lin" });
    await me.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId });
    const { onPaid } = await mount(desk, orderId, "card");
    // Another screen corrects Maya's profile between the terminal charge and settlement.
    await desk.t.run((ctx) => ctx.db.patch(customerId, { revision: 1 }));
    await act(() => desk.refresh());
    await tap("Confirm ฿1,200");
    expect(onPaid).not.toHaveBeenCalled();
    expect(text()).toContain("Money taken · sale not saved");
    expect(text()).toContain("Card · ฿1,200 kept");
    expect(text()).toContain("What changed: The customer changed.");
    await tap("Finish sale");
    expect(onPaid).toHaveBeenCalledOnce();
    expect(await desk.payments()).toMatchObject([{ method: "card", amount: 120000 }]);
  }, 30000);

  it("offers Pay the room first before any instruction, then charges the room alone", async () => {
    const { desk, orderId } = await denseStay();
    taps.push("Card");
    const { onPaid } = await mount(desk, orderId, "card");
    expect(text()).toContain("This bill is too large to pay in one go");
    expect(text()).not.toContain("on the terminal");
    expect(await desk.attempts()).toHaveLength(0);
    await tap("Pay the room first");
    expect(text()).toContain("Charge ฿600 on the terminal");
    expect(document.querySelector('[data-testid="linked-shop"]')?.textContent).toContain("Shop & spa · ฿350");
    await tap("Confirm ฿600");
    expect(taps).toEqual(["Card", "Pay the room first", "Confirm ฿600"]);
    expect(onPaid).toHaveBeenCalledOnce();
    expect(await desk.payments()).toMatchObject([{ method: "card", amount: 60000 }]);
  }, 30000);

  it("retries a lost Pay the room first with its original key and revision (sol r1 minor)", async () => {
    const { desk, orderId } = await denseStay();
    const SPLIT = "pos/commands/splitStayPayment:splitStayPayment";
    const { onPaid } = await mount(desk, orderId, "card");
    desk.loseNext(SPLIT);
    await tap("Pay the room first");
    expect(document.querySelector('[data-testid="pay-offline"]')?.textContent).toContain("No answer from the server");
    await tap("Retry");
    const sent = desk.calls.filter((call) => call.name === SPLIT).map((call) => call.args as { clientKey: string; expectedRevision: number });
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(text()).toContain("Charge ฿600 on the terminal");
    await tap("Confirm ฿600");
    expect(onPaid).toHaveBeenCalledOnce();
  }, 30000);


  // Each of the two calls and each step alone, lost on the way there or on the way back: never a second sale, never a second charge.
  const LOST = [
    ["the answer to starting", { answers: [START_ARM], checks: true }],
    ["starting, on its way there", { calls: [START_ARM] }],
    ["every answer while starting", { answers: [START_ARM, START], retry: true, checks: true }],
    ["starting at all", { calls: [START_ARM, START], retry: true }],
    ["the answer to arming alone", { calls: [START_ARM], answers: [ARM], retry: true, checks: true }],
    ["arming alone, on its way there", { calls: [START_ARM, ARM], retry: true }],
  ] as [string, { calls?: string[]; answers?: string[]; retry?: boolean; checks?: boolean }][];
  it.each((["card", "cash"] as const).flatMap((method) => LOST.map(([what, how]) => [method, what, how] as const)))(
    "starts a %s payment once when this is lost: %s", async (method, _what, { calls = [], answers = [], retry = false, checks = false }) => {
      const desk = await createPayDeskBackend();
      const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
      calls.forEach((name) => neverArrives(desk, name));
      answers.forEach((name) => desk.loseNext(name));
      const { onPaid } = await mount(desk, orderId, method);
      if (retry) {
        expect(lost()).toContain("No answer from the server");
        expect(text()).not.toMatch(/on the terminal|Collect ฿1,200/);
        await tap("Retry");
        // Nothing is known to have started: the same payment is sent again, not a new one.
        const sent = desk.calls.filter((call) => call.name === START_ARM).map((call) => call.args);
        if (answers.includes(START)) expect(sent).toEqual([sent[0], sent[0]]);
      }
      expect(lost()).toBeUndefined();
      expect((await desk.attempts()).map((attempt) => attempt.legs.map((leg) => leg.state))).toEqual([["instructed"]]);
      if (checks) {
        // The instruction may have been acted on: it is checked, never shown a second time.
        expect(document.querySelector('[data-testid="check-previous"]')).not.toBeNull();
        expect(text()).not.toMatch(/on the terminal|Collect ฿1,200/);
        if (method === "cash") await input('[data-testid="check-previous"] input', "1200");
        await tap("Taken");
      } else {
        expect(text()).toMatch(/Charge ฿1,200 on the terminal|Collect ฿1,200/);
        await tap(method === "card" ? "Confirm ฿1,200" : "Confirm · ฿1,200 cash received");
      }
      expect(onPaid).toHaveBeenCalledOnce();
      expect(await desk.payments()).toMatchObject([{ method, amount: 120000 }]);
      expect(await desk.attempts()).toMatchObject([{ status: "settled", legs: [{ state: "taken" }] }]);
    }, 30000);

  it.each((["card", "cash"] as const).flatMap((method) => ([
    ["the answer to Confirm", { answers: [RECORD_SETTLE] }],
    ["Confirm, on its way there", { calls: [RECORD_SETTLE] }],
    ["every answer after Confirm", { answers: [RECORD_SETTLE, RECORD], retry: true }],
    ["Confirm at all", { calls: [RECORD_SETTLE, RECORD], retry: true, nothing: true }],
    ["the answer to saving alone", { calls: [RECORD_SETTLE], answers: [SETTLE], retry: true }],
    ["saving alone, on its way there", { calls: [RECORD_SETTLE, SETTLE], retry: true }],
  ] as [string, { calls?: string[]; answers?: string[]; retry?: boolean; nothing?: boolean }][]).map(([what, how]) => [method, what, how] as const)))(
    "records a %s payment once when this is lost: %s", async (method, _what, { calls = [], answers = [], retry = false, nothing = false }) => {
      const desk = await createPayDeskBackend();
      const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
      const { onPaid } = await mount(desk, orderId, method);
      calls.forEach((name) => neverArrives(desk, name));
      answers.forEach((name) => desk.loseNext(name));
      await tap(method === "card" ? "Confirm ฿1,200" : "Confirm · ฿1,200 cash received");
      if (retry) {
        expect(lost()).toContain("No answer from the server");
        expect(onPaid).not.toHaveBeenCalled();
        // What the guest paid is on record as soon as one call got through, whether or not the sale is saved.
        expect((await desk.attempts())[0].legs).toMatchObject([{ state: nothing ? "instructed" : "taken" }]);
        await tap("Retry");
      }
      expect(lost()).toBeUndefined();
      expect(onPaid).toHaveBeenCalledOnce();
      expect(await desk.payments()).toMatchObject([{ method, amount: 120000 }]);
      expect(await desk.attempts()).toMatchObject([{ status: "settled", legs: [{ state: "taken" }] }]);
      const sent = desk.calls.filter((call) => call.name === RECORD_SETTLE).map((call) => call.args);
      expect(sent).toEqual(sent.map(() => sent[0]));
    }, 30000);

  it("takes no money when the bill changed a moment before the payment started", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
    desk.sendFirst(START_ARM, () => desk.rawMutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: "extra", name: "Oil", price: 50000 } }));
    await mount(desk, orderId, "card");
    expect(text()).toContain("The order changed");
    expect(text()).not.toContain("on the terminal");
    expect(await desk.attempts()).toHaveLength(0);
    await tap("Card");
    await tap("Confirm ฿1,700");
    expect(await desk.payments()).toMatchObject([{ method: "card", amount: 170000 }]);
  }, 30000);

  it("records what the guest was asked for: a reopened panel never turns PromptPay into the card it opens on, nor moves the day", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Massage", price: 500000 }]);
    await mount(desk, orderId, "promptpay");
    expect(text()).toContain("Request ฿5,000 by PromptPay");
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    const { onPaid } = await mount(desk, orderId, "card");
    expect(document.querySelector('[data-testid="check-previous"]')?.textContent).toMatch(/PromptPay ฿5,000 · \d\d:\d\d/);
    expect(button("Card")?.disabled).toBe(true);
    // The panel stays open across Bangkok midnight before the cashier answers.
    const day = (await desk.attempts())[0].reviewedRequest.businessDate;
    vi.setSystemTime(Date.now() + 86_400_000);
    await tap("Taken");
    expect(onPaid).toHaveBeenCalledOnce();
    const [payment] = await desk.payments();
    expect(payment).toMatchObject({ method: "promptpay", amount: 500000 });
    expect(resortTodayIso((payment as { effectiveAt?: number }).effectiveAt)).toBe(day);
  }, 30000);

  it("changes the method only once the first part is answered Not taken, and records only the second", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
    const { onPaid, onBack } = await mount(desk, orderId, "card");
    expect(button("Card")?.getAttribute("aria-pressed")).toBe("true");
    for (const label of ["Cash", "PromptPay", "Transfer", "Split payment"]) expect(button(label)?.disabled, label).toBe(true);
    await tap("Not taken");
    await tap("Cash");
    expect(button("Cash")?.getAttribute("aria-pressed")).toBe("true");
    await tap("Confirm · ฿1,200 cash received");
    expect(onPaid).toHaveBeenCalledOnce();
    expect(onBack).not.toHaveBeenCalled();
    expect(await desk.payments()).toMatchObject([{ method: "cash", amount: 120000 }]);
  }, 30000);

  it("leaves on Escape while nothing is asked for, freeing the order; not while a part is out", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
    const { onBack } = await mount(desk, orderId, "card");
    const escape = async () => {
      const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      await act(async () => { document.activeElement!.dispatchEvent(event); });
      await settle();
      return event.defaultPrevented;
    };
    button("Confirm ฿1,200")!.focus();
    expect(await escape()).toBe(false);
    expect(onBack).not.toHaveBeenCalled();
    await tap("Not taken");
    button("Card")!.focus();
    expect(await escape()).toBe(true);
    expect(onBack).toHaveBeenCalledOnce();
    expect((await desk.attempts())[0].status).toBe("cancelled");
    expect((await desk.orderDoc(orderId))?.activeAttemptId).toBeUndefined();
  }, 30000);

  it.each([["cash", "Confirm · ฿1,200 cash received"], ["card", "Confirm ฿1,200"]] as const)("shows Saving on the tapped %s Confirm until the answer is there", async (mode, label) => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
    const { onPaid } = await mount(desk, orderId, mode);
    const confirm = () => document.querySelector<HTMLButtonElement>('[data-testid="pay-confirm"]');
    // Getting ready is not saving: only the tapped button says so.
    expect(confirm()!.textContent).toBe(label);
    const answer = Promise.withResolvers<void>();
    desk.sendFirst(RECORD_SETTLE, async () => { await answer.promise; });
    // React's own act: the shared one waits for the answer.
    await actNow(async () => confirm()!.click());
    expect(confirm()!.disabled).toBe(true);
    expect(confirm()!.textContent).toBe("Saving…");
    expect(confirm()!.querySelector("svg, [data-slot=spinner]")).not.toBeNull();
    expect(button("Not taken")?.textContent).toBe("Not taken");
    await act(async () => answer.resolve());
    await settle();
    expect(onPaid).toHaveBeenCalledOnce();
  }, 30000);

  it("opens cash at the amount due; a note sets what was handed over, typing replaces it, and too little can't be confirmed", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
    const { onPaid } = await mount(desk, orderId, "cash");
    const box = () => document.querySelector<HTMLInputElement>('[data-testid="pay-instruction"] input')!;
    const change = () => document.querySelector('[data-testid="cash-change"]')?.textContent;
    const confirm = () => document.querySelector<HTMLButtonElement>('[data-testid="pay-confirm"]')!;
    expect(box().value).toBe("1200");
    expect(confirm().disabled).toBe(false);
    await tap("฿1,500");
    expect(button("฿1,500")?.getAttribute("aria-pressed")).toBe("true");
    expect(change()).toBe("฿300");
    await tap("฿2,000");
    expect(change()).toBe("฿800");
    await input('[data-testid="pay-instruction"] input', "1100");
    expect(confirm().textContent).toBe("Short ฿100");
    expect(confirm().disabled).toBe(true);
    await tap("฿1,500");
    await tap("Confirm · ฿1,200 cash received");
    expect(onPaid).toHaveBeenCalledOnce();
    expect(await desk.payments()).toMatchObject([{ method: "cash", amount: 120000, received: 150000 }]);
  }, 30000);

  it("splits with the rest on the last part, and refuses parts that already cover the bill", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
    const { onPaid } = await mount(desk, orderId, "split");
    await chip("Payment 2 method", "Card");
    // Not covered while payment 1 is still empty.
    expect(document.querySelector('[data-testid="split-remaining"]')).toBeNull();
    const charges = () => buttons().filter((b) => /^(Charge|Collect) /.test(b.textContent ?? ""));
    expect(charges().every((b) => b.disabled)).toBe(true);
    await input('[aria-label="Payment 1 amount"]', "1500");
    expect(text()).toContain("Over by ฿300");
    expect(charges().every((b) => b.disabled)).toBe(true);
    await input('[aria-label="Payment 1 amount"]', "500");
    expect(document.querySelector('[data-testid="split-remaining"]')?.textContent).toBe("Covered · ฿1,200 in 2 payments");
    expect(document.querySelector('[aria-label="Payment 2 amount"]')?.textContent).toBe("700");
    expect(await desk.attempts()).toHaveLength(0);
    desk.loseNext(RECORD);
    await tap("Collect ฿500");
    await tap("Confirm · ฿500 cash received");
    await tap("Retry");
    await tap("Charge ฿700");
    await tap("Confirm ฿700");
    expect(onPaid).toHaveBeenCalledOnce();
    expect(await desk.payments()).toMatchObject([{ method: "cash", amount: 50000 }, { method: "card", amount: 70000 }]);
  }, 30000);

  it("says Received today until another day is chosen, and records the payment on that day", async () => {
    const desk = await createPayDeskBackend();
    const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
    const { onPaid } = await mount(desk, orderId, "split");
    expect(text()).toContain("Received today");
    expect(document.querySelector('input[type="date"]')).toBeNull();
    await tap("Change date");
    const yesterday = resortTodayIso(Date.now() - 86_400_000);
    await input('input[type="date"]', yesterday);
    await tap("Card");
    expect(button("Change date")?.disabled).toBe(true);
    await tap("Confirm ฿1,200");
    expect(onPaid).toHaveBeenCalledOnce();
    const [payment] = await desk.payments();
    expect(resortTodayIso((payment as { effectiveAt?: number }).effectiveAt)).toBe(yesterday);
  }, 30000);
});

it("offers the next notes up for what is due", () => {
  expect(cashNotes(120000)).toEqual([150000, 200000]);
  expect(cashNotes(100000)).toEqual([150000, 200000]);
  expect(cashNotes(145000)).toEqual([150000, 200000]);
  expect(cashNotes(18000)).toEqual([20000, 50000]);
  expect(cashNotes(6000)).toEqual([10000, 50000]);
  expect(cashNotes(45000)).toEqual([50000, 100000]);
  expect(cashNotes(95000)).toEqual([100000, 200000]);
  expect(cashNotes(3030)).toEqual([10000, 50000]);
  expect(cashNotes(999900000)).toEqual([999950000, 1000000000]);
  expect(cashNotes(1000000000)).toEqual([]);
});

// W2B before payments go live (docs/commerce/deferred.md): the owner's Hand over, accepted at the
// chosen till, with two cashiers. The terminal instruction already shown stays locked over there.
describe("Hand over to another till", () => {
  it("cashier A hands a card payment to Till B mid-charge; cashier B accepts it, checks the terminal and finishes", async () => {
    const desk = await createPayDeskBackend({ role: "manager", email: "mali@example.com" });
    const tillB = await desk.otherAcknowledgedTill();
    const labelB = `Till ${(await desk.t.run((ctx) => ctx.db.get(tillB.tillId)))!.number}`;
    const orderId = await desk.order([{ name: "Tea", price: 120000 }]);
    await desk.setStaff({ role: "cashier", email: "ploy@example.com" });
    taps.push("Card");
    await mount(desk, orderId, "card");
    expect(text()).toContain("Charge ฿1,200 on the terminal");
    const [armed] = await desk.attempts();
    await tap("Hand over");
    expect(text()).toMatch(/This till is Till \d+\./);
    await tap(`Hand over to ${labelB}`);
    expect(text()).toContain(`Handed over to ${labelB}`);
    expect(button("Accept the payment")).toBeUndefined();
    expect(buttons().some((b) => b.textContent?.startsWith("Confirm"))).toBe(false);
    expect(taps).toEqual(["Card", "Hand over", `Hand over to ${labelB}`]);
    // Till A's next action is refused: the payment belongs to Till B now.
    const stale = await desk.rawMutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg, {
      attemptId: armed._id, ownerRevision: 0, tillId: localStorage.getItem("checkout.tillId")!, tabKey: await claimTabKey(), legKey: "card-1", kind: "collection", outcome: "taken",
    });
    expect(stale).toMatchObject({ status: "refused", code: "payment_handed_over" });

    // Cashier B on Till B (another browser): the payment waits for them.
    await act(async () => root.unmount());
    localStorage.setItem("checkout.deviceKey", tillB.load.deviceKey);
    localStorage.setItem("checkout.tillId", tillB.tillId);
    sessionStorage.clear();
    resetTillAdmission();
    resetTabKey();
    await desk.setStaff({ role: "cashier", email: "nok@example.com" });
    desk.forget();
    root = createRoot(document.body.appendChild(document.createElement("div")));
    taps = [];
    const { onPaid } = await mount(desk, orderId, "card", true);
    expect(text()).toContain("Handed over to this till");
    await tap("Accept the payment");
    expect(text()).toContain("Check previous payment");
    expect(text()).not.toContain("on the terminal");
    await tap("Taken");
    expect(taps).toEqual(["Accept the payment", "Taken"]);
    expect(onPaid).toHaveBeenCalledOnce();
    expect(count(desk, START_ARM, ARM)).toBe(1);
    expect(await desk.payments()).toMatchObject([{ method: "card", amount: 120000 }]);
    expect((await desk.attempts())[0]).toMatchObject({ status: "settled", ownerRevision: 2, tillId: tillB.tillId });
  }, 30000);
});

// PR 93 round 3 (astra B1, B2): a payment handed back to its original till, and the booking email choice.
describe("Hand back and the booking email choice", () => {
  const takeOver = api.pos.commands.handoverPaymentAttempt.takeOverPaymentAttempt;
  const release = api.pos.commands.handoverPaymentAttempt.releasePaymentAttempt;
  const emailBox = () => [...document.querySelectorAll("label")].find((l) => l.textContent?.includes("Send booking payment confirmation email"))?.querySelector("input") ?? null;

  /** Till B's cashier accepts the payment and sends it straight back to Till A without recording anything. */
  async function handBack(desk: Desk, orderId: OrderId, tillB: Awaited<ReturnType<Desk["otherAcknowledgedTill"]>>, tillA: string) {
    const [attempt] = await desk.attempts();
    await desk.setStaff({ role: "cashier", email: "nok@example.com" });
    const onB = { tillId: tillB.tillId, tabKey: tillB.tabKey };
    expect(await desk.rawMutation(takeOver, { ...onB, load: tillB.load, orderId, expectedOwnerRevision: attempt.ownerRevision })).toMatchObject({ status: "taken_over" });
    expect(await desk.rawMutation(release, { attemptId: attempt._id, ownerRevision: attempt.ownerRevision + 1, ...onB, nextTillId: tillA })).toMatchObject({ status: "released" });
    await desk.setStaff({ role: "cashier", email: "ploy@example.com" });
    await settle();
  }

  async function stayOrder(desk: Desk) {
    const orderId = await desk.order([{ name: "Tea", price: 65000 }]);
    const bookingId = await desk.t.run(async (ctx) => {
      const propertyId = await ctx.db.insert("properties", { slug: "villa", name: "Villa 12", tagline: "", description: "", pricePerNight: 30000, currency: "THB", maxGuests: 4, bedrooms: 2, bathrooms: 2, area: 100, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: "active" });
      return ctx.db.insert("bookings", { propertyId, guestName: "Guest", guestPhone: "0812345678", guestPhoneDigits: "0812345678", guestEmail: "guest@example.com", checkIn: "2026-11-01", checkOut: "2026-11-03", guests: 2, nights: 2, subtotal: 60000, discountAmount: 0, total: 60000, amountPaid: 0, amountRefunded: 0, currency: "THB", paymentStatus: "pending", confirmationCode: "STAY", accessToken: "test-only", status: "confirmed", createdAt: Date.now() });
    });
    await desk.otherTill("ploy@example.com").mutation(api.pos.commands.attach.attach, { orderId, bookingId });
    await desk.refresh();
    return { orderId, bookingId };
  }

  it("A → B → A on the still-open original panel: Check previous payment, never a second Charge (astra r3 B1)", async () => {
    const desk = await createPayDeskBackend({ role: "manager", email: "mali@example.com" });
    const tillB = await desk.otherAcknowledgedTill();
    const orderId = await desk.order([{ name: "Tea", price: 65000 }]);
    await desk.setStaff({ role: "cashier", email: "ploy@example.com" });
    taps.push("Card");
    const { onPaid } = await mount(desk, orderId, "card");
    expect(text()).toContain("Charge ฿650 on the terminal");
    await tap("Hand over");
    await tap(`Hand over to Till ${(await desk.t.run((ctx) => ctx.db.get(tillB.tillId)))!.number}`);
    await handBack(desk, orderId, tillB, localStorage.getItem("checkout.tillId")!);
    expect(text()).toContain("Handed over to this till");
    await tap("Accept the payment");
    expect(text()).toContain("Check previous payment");
    expect(text()).toContain("Card ฿650");
    expect(text()).not.toContain("on the terminal");
    expect(buttons().some((b) => b.textContent?.startsWith("Confirm"))).toBe(false);
    await tap("Taken");
    expect(onPaid).toHaveBeenCalledOnce();
    expect(count(desk, START_ARM, ARM)).toBe(1);
    expect(await desk.payments()).toMatchObject([{ method: "card", amount: 65000 }]);
  }, 30000);

  it("keeps a checked booking email across a reload and settles with it (astra r3 B2)", async () => {
    const desk = await createPayDeskBackend();
    const { orderId, bookingId } = await stayOrder(desk);
    await mount(desk, orderId, "card");
    expect(text()).toContain("on the terminal");
    expect(emailBox()?.checked).toBe(false);
    await act(async () => emailBox()!.click());
    await settle();
    expect(emailBox()?.checked).toBe(true);
    const { onPaid } = await reload(desk, orderId);
    expect(text()).toContain("Check previous payment");
    expect(emailBox()?.checked).toBe(true);
    await tap("Taken");
    expect(onPaid).toHaveBeenCalledOnce();
    expect((await desk.t.run((ctx) => ctx.db.get(bookingId)))?.confirmationEmailsQueuedAt).toBeDefined();
  }, 30000);

  it.each([[true, false], [false, true]])("sends what the box says at Retry, not at the Confirm that got no answer (%s, then %s)", async (first, then) => {
    const desk = await createPayDeskBackend();
    const { orderId, bookingId } = await stayOrder(desk);
    const { onPaid } = await mount(desk, orderId, "card");
    if (first) await act(async () => emailBox()!.click());
    await settle();
    for (const name of [RECORD_SETTLE, RECORD]) neverArrives(desk, name);
    await tap("Confirm ฿1,250");
    expect(lost()).toContain("No answer from the server");
    await act(async () => emailBox()!.click());
    await settle();
    expect(emailBox()?.checked).toBe(then);
    await tap("Retry");
    expect(onPaid).toHaveBeenCalledOnce();
    expect((await desk.t.run((ctx) => ctx.db.get(bookingId)))?.confirmationEmailsQueuedAt !== undefined).toBe(then);
  }, 30000);

  it("hands a checked booking email to the accepting till, which settles with it (astra r3 B2)", async () => {
    const desk = await createPayDeskBackend();
    const tillB = await desk.otherAcknowledgedTill();
    const { orderId, bookingId } = await stayOrder(desk);
    await desk.setStaff({ role: "cashier", email: "ploy@example.com" });
    await mount(desk, orderId, "card");
    await act(async () => emailBox()!.click());
    await settle();
    await tap("Hand over");
    await tap(`Hand over to Till ${(await desk.t.run((ctx) => ctx.db.get(tillB.tillId)))!.number}`);
    // Till B accepts it: the choice is on the attempt, so B sees it checked and settles with it.
    const [attempt] = await desk.attempts();
    expect(attempt).toMatchObject({ notifyGuest: true });
    await desk.setStaff({ role: "cashier", email: "nok@example.com" });
    const onB = { attemptId: attempt._id, tillId: tillB.tillId, tabKey: tillB.tabKey };
    const accepted = await desk.rawMutation(takeOver, { tillId: tillB.tillId, tabKey: tillB.tabKey, load: tillB.load, orderId, expectedOwnerRevision: 1 });
    expect(accepted).toMatchObject({ status: "taken_over", attempt: { notifyGuest: true } });
    await desk.rawMutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg, { ...onB, ownerRevision: 2, legKey: attempt.legs[0].key, kind: "collection", outcome: "taken" });
    expect(await desk.rawMutation(api.pos.commands.settleOrder.settlePaymentAttempt, { ...onB, ownerRevision: 2 })).toMatchObject({ status: "settled" });
    expect((await desk.t.run((ctx) => ctx.db.get(bookingId)))?.confirmationEmailsQueuedAt).toBeDefined();
  }, 30000);
});

it("splits a balance into equal parts to the satang, the last taking what is left over", () => {
  expect(equalParts(120000, 3)).toEqual([40000, 40000, 40000]);
  expect(equalParts(100001, 2)).toEqual([50000, 50001]);
  expect(equalParts(100000, 3)).toEqual([33333, 33333, 33334]);
});
