// @vitest-environment happy-dom
import { useQuery } from "convex/react";
import { insertFixture } from "../../convex/testing/completeFixture.test-support";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { CustomerLedger } from "@/components/admin/customers/CustomerLedger";
import ApprovalsList from "@/components/checkout/ApprovalsList";
import { CheckoutDraftProvider } from "@/components/checkout/CheckoutDrafts";
import CheckoutVouchers from "@/components/checkout/CheckoutVouchers";
import { useCatalog } from "@/components/checkout/CheckoutView";
import EditHistory from "@/components/checkout/EditHistory";
import { OrderPanel } from "@/components/checkout/OrderPanel";
import { ReceiptView } from "@/components/checkout/ReceiptView";
import { resetTillAdmission } from "@/components/checkout/pay-desk-backend";
import { resetTabKey } from "@/components/checkout/pay-desk-tab";
import type { OrderId } from "@/components/checkout/types";
import type { Run } from "@/components/checkout/useOrderWrites";
import { SITE_DEFAULTS } from "convex/shared/siteSettings";
import { act } from "../support/checkout-act";
import { withCommerceMessages } from "../support/commerce-intl";
import { FixtureProvider } from "../support/convex-client";
import { createPayDeskBackend } from "../support/paydesk-backend";

/* Gift vouchers as staff use them, on Checkout's own screens over the registered Convex functions. */

type Desk = Awaited<ReturnType<typeof createPayDeskBackend>>;
let root: Root;
let desk: Desk;

const text = () => document.body.textContent ?? "";
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button")];
const button = (name: string) => buttons().find((item) => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name);
const settle = async () => { for (let i = 0; i < 12; i++) await act(async () => { await vi.advanceTimersByTimeAsync(50); }); };
const tap = async (name: string) => {
  await settle();
  // A part that is still loading, or a write, can need longer than that on a busy machine.
  for (let i = 0; i < 20 && !button(name); i++) { await act(() => vi.dynamicImportSettled()); await settle(); }
  const target = button(name);
  expect(target, `${name} in: ${text()}`).toBeTruthy();
  expect(target!.disabled, `${name} enabled`).toBe(false);
  await act(async () => target!.click());
  await settle();
};
const field = (label: string) => {
  const found = [...document.querySelectorAll("label")].find((item) => item.textContent === label)!;
  expect(found, `${label} in: ${text()}`).toBeTruthy();
  return document.getElementById(found.htmlFor) as HTMLInputElement;
};
const type = (label: string, value: string) => act(async () => {
  const input = field(label);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const show = async (node: ReactNode) => {
  await act(async () => root.render(createElement(FixtureProvider, { backend: desk }, createElement(ConfirmProvider, null, node))));
  await settle();
};
const selling = (vouchers: "off" | "everyone") => desk.t.run(async (ctx) => {
  const row = (await ctx.db.query("commerceSettings").first())!;
  await ctx.db.patch(row._id, { saleSwitches: { ...row.saleSwitches, vouchers } });
}).then(() => desk.refresh());
const vouchers = () => desk.t.run((ctx) => ctx.db.query("vouchers").collect());
const codes = () => desk.t.run(async (ctx) => (await ctx.db.query("voucherCodes").collect()).map((row) => row.code));

/** Checkout's order side on this bill, as the page mounts it. */
const onPaid = vi.fn();
function Bill({ orderId }: { orderId: OrderId }) {
  const view = useQuery(api.pos.orders.getOrder, { orderId, view: "checkout" });
  const catalog = useCatalog();
  if (!view) return null;
  const run: Run = async (task) => { await task(orderId, {}); return true; };
  return createElement(CheckoutDraftProvider, null, createElement(OrderPanel, { view, title: view.order.title, catalog, run, onPaid }));
}
const bill = (orderId: OrderId) => show(createElement(Bill, { key: orderId, orderId }));
const receipt = (orderId: OrderId) => show(createElement(ReceiptView, { key: `receipt-${orderId}`, orderId, onNewSale: vi.fn(), onOpenOrder: vi.fn() }));

/** Sells a voucher on the Packages & gifts tab and takes the cash for it. Returns its bill. */
async function sellOnScreen(amount: string, name?: string) {
  let orderId: OrderId | null = null;
  const run: Run = async (task) => { orderId = (await task(undefined, {}) as { orderId: OrderId }).orderId; return true; };
  await show(createElement(CheckoutVouchers, { busy: false, run }));
  await act(async () => buttons().find((item) => item.textContent?.startsWith("Custom amount"))!.click());
  await type("Amount (฿)", amount);
  if (name) await type("For (optional)", name);
  await tap(`Add to order · ฿${Number(amount).toLocaleString("en")}`);
  expect(orderId).toBeTruthy();
  await bill(orderId!);
  await tap(`Cash ฿${Number(amount).toLocaleString("en")}`);
  await tap(`Confirm · ฿${Number(amount).toLocaleString("en")} cash received`);
  return orderId!;
}

beforeAll(async () => {
  await Promise.all([import("@/components/checkout/PayDeskPanel"), import("@/components/checkout/PayRecovery"), import("@/components/checkout/PayDeskNotices"), import("@/components/checkout/VoucherPanel"), import("@/components/checkout/TargetApproval")]);
});
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(new Date("2026-12-27T05:00:00Z"));
  localStorage.setItem("checkout.deviceKey", "front-desk-ipad-0000000000000001");
  sessionStorage.clear();
  resetTillAdmission();
  resetTabKey();
  onPaid.mockClear();
  desk = await createPayDeskBackend();
  await selling("everyone");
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

const sold = async (amount: string, name?: string) => {
  const orderId = await sellOnScreen(amount, name);
  const [voucher] = await vouchers();
  return { orderId, voucherId: voucher._id, code: (await codes())[0] };
};
/** Types a voucher's code on the bill, as a guest reads it out: small letters and no dashes. */
const useCode = async (code: string) => {
  if (!document.querySelector('[data-testid="voucher-code"]')) await tap("Use a voucher");
  await type("Gift voucher code", code.toLowerCase().replaceAll("-", " "));
  await tap("Use");
};
const rows = () => [...document.querySelectorAll('[data-testid="order-voucher"]')].map((row) => row.textContent);
const mask = (code: string) => `GV-••••-${code.slice(-4)}`;
const LIMIT = 60_000;

describe("a gift voucher at Checkout", () => {
  it("is sold, given on a slip, and pays part of a later bill with cash for the rest", async () => {
    const { orderId, voucherId, code } = await sold("1000", "Aunt Dao");
    expect(onPaid).toHaveBeenCalledOnce();
    await receipt(orderId);
    // The receipt shows no code until staff open the slip.
    expect(text()).not.toContain(code);
    await act(async () => buttons().find((item) => item.textContent?.trim() === "Gift slip")!.click());
    await settle();
    const slip = document.querySelector('[data-testid="gift-slip"]')!;
    expect(slip.querySelector('[data-testid="gift-slip-code"]')?.textContent).toBe(code);
    expect(slip.querySelector('[data-testid="gift-slip-business"]')?.textContent).toBe(SITE_DEFAULTS.businessName);
    for (const words of ["฿1,000", "For Aunt Dao", "Use by 27 Dec 2027", "Not for room stays"]) expect(slip.textContent).toContain(words);
    // Nothing on the slip leads to a web address.
    expect(slip.innerHTML).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
    // One close, and the receipt is back: the voucher's sheet was only the way to its slip.
    await act(async () => slip.querySelector<HTMLButtonElement>('button[aria-label="Close"], [data-slot="dialog-close"]')!.click());
    await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    const next = await desk.order([{ name: "Massage", price: 1_500_00 }]);
    await bill(next);
    await useCode("GV-AAAA-2222");
    expect(document.querySelector('[data-testid="voucher-code"]')?.textContent).toContain("No voucher has this code");
    await useCode(code);
    expect(rows()).toEqual([expect.stringContaining(`Voucher ${mask(code)}−฿1,000`)]);
    expect(text()).not.toContain(code);
    await tap("Cash ฿500");
    await tap("Confirm · ฿500 cash received");
    expect(onPaid).toHaveBeenCalledTimes(2);
    expect((await desk.payments()).filter((row) => row.orderId === next)).toEqual(expect.arrayContaining([
      expect.objectContaining({ method: "voucher", amount: 1_000_00 }), expect.objectContaining({ method: "cash", amount: 500_00 }),
    ]));
    expect((await vouchers()).find((row) => row._id === voucherId)).toMatchObject({ paidBalance: 0 });
    // Nothing left, so no slip: not from its receipt, not from its own sheet.
    await receipt(orderId);
    expect(button("Edit · History: Gift voucher")).toBeTruthy();
    expect(text()).not.toContain("Gift slip");
    await show(createElement(EditHistory, { target: { targetType: "voucher", targetId: voucherId }, title: "Gift voucher", onClose: vi.fn() }));
    expect(text()).toContain("฿0 left");
    expect(text()).not.toContain("Gift slip");
  }, LIMIT);

  it("covers a small bill alone and keeps the rest", async () => {
    const { voucherId, code } = await sold("1000");
    const next = await desk.order([{ name: "Tea", price: 300_00 }]);
    await bill(next);
    await useCode(code);
    expect(rows()[0]).toContain("−฿300");
    expect(rows()[0]).toContain("฿700 stays on it");
    // No other tender is asked for.
    expect(button("Cash ฿300")).toBeUndefined();
    expect(button("Use a voucher")).toBeUndefined();
    await tap("Pay ฿300 with voucher");
    await settle();
    const confirm = buttons().find((item) => /^Confirm/.test(item.textContent ?? ""));
    if (confirm) await act(async () => confirm.click());
    await settle();
    expect(onPaid).toHaveBeenCalledTimes(2);
    expect((await desk.payments()).filter((row) => row.orderId === next)).toMatchObject([{ method: "voucher", amount: 300_00 }]);
    expect((await vouchers()).find((row) => row._id === voucherId)).toMatchObject({ paidBalance: 700_00 });
  }, LIMIT);

  it("says under a named guest what they hold; a tap asks for the code or adds today's booking", async () => {
    const { voucherId } = await sold("1000");
    const next = await desk.order([{ name: "Tea", price: 300_00 }]);
    const visitId = await desk.t.run(async (ctx) => {
      const now = Date.now(), customerId = await ctx.db.insert("customers", { name: "Holder", createdBy: "test", createdAt: now, updatedAt: now });
      await ctx.db.patch(voucherId, { customerId });
      await ctx.db.patch(next, { customerId });
      const sale = (await ctx.db.get(voucherId))!;
      const serviceId = await ctx.db.insert("services", { slug: "thai", name: "Thai massage", description: "", category: "Spa", durationMin: 60, bufferMin: 0, price: 1_000_00, currency: "THB", staffIds: [], status: "active", createdAt: now, updatedAt: now });
      const staffId = await ctx.db.insert("staff", { name: "Nok", role: "Therapist", color: "#000000", status: "active", workingHours: [], breaks: [], createdAt: now, updatedAt: now });
      const packageId = await ctx.db.insert("packages", { name: "Five massages", status: "active", sort: 0, revision: 1 });
      const packageVersionId = await ctx.db.insert("packageVersions", { packageId, version: 1, name: "Five massages", price: 5_000_00, validityDays: 180, allowTransfer: true, contents: [], estimatedSplit: [] });
      const orderId = next, lineId = (await ctx.db.query("orderLines").withIndex("by_orderId", (q) => q.eq("orderId", next)).first())!._id;
      await ctx.db.insert("sessionGrants", {
        ownerId: customerId, orderId, lineId, contentKey: "massage", branchId: sale.branchId, packageVersionId, total: 5, used: 0, paidUnits: 5, goodwillUnits: 0, returnedUnits: 0,
        paidShare: 5_000_00, expiresAt: now + 86_400_000, issuedTerms: { expiresAt: now + 86_400_000, serviceIds: [serviceId], allowTransfer: true }, settingsRevision: sale.settingsRevision, terms: sale.terms, grantServiceIds: [], revision: 1,
      });
      return insertFixture(ctx, "appointments", { source: "admin", serviceId, staffId, attendeeId: customerId, guestName: "Holder", guestPhone: "", price: 1_000_00, currency: "THB", confirmationCode: "V-1", start: now + 3_600_000, end: now + 7_200_000, blockedUntil: now + 7_200_000, accessToken: "holder", status: "booked", paymentStatus: "unpaid", createdAt: now } as never);
    });
    await bill(next);
    const line = () => document.querySelector('[data-testid="guest-holds"]')?.textContent;
    for (let i = 0; i < 20 && !line(); i++) { await act(() => vi.dynamicImportSettled()); await settle(); }
    expect(line()).toBe("HasFive massages (5 left)฿1,000 voucher");
    expect(document.querySelector('[data-testid="voucher-code"]')).toBeNull();
    await tap("฿1,000 voucher");
    expect(document.querySelector('[data-testid="voucher-code"]')).toBeTruthy();
    expect(rows()).toEqual([]);
    await tap("Five massages (5 left)");
    await tap("Use for today’s 13:00 booking");
    const added = await desk.t.run(async (ctx) => (await ctx.db.query("orderLines").withIndex("by_orderId", (q) => q.eq("orderId", next)).collect()).find((row) => row.appointmentId === visitId));
    expect(added).toBeTruthy();
    // Nothing was applied by itself: no session is used and the voucher is untouched.
    expect(added!.coverage).toBeUndefined();
    expect((await vouchers())[0]).toMatchObject({ paidBalance: 1_000_00 });
  }, LIMIT);

  it("comes off again, and payment waits while its balance is still loading", async () => {
    const { code } = await sold("1000");
    const next = await desk.order([{ name: "Massage", price: 1_500_00 }]);
    await bill(next);
    await useCode(code);
    desk.override(api.pos.vouchers.onOrder, () => undefined);
    await bill(next);
    await act(() => desk.refresh());
    await settle();
    expect(button("Cash ฿1,500")?.disabled).toBe(true);
    desk.override(api.pos.vouchers.onOrder, (args, real) => real(args));
    await act(() => desk.refresh());
    await settle();
    expect(button("Cash ฿500")?.disabled).toBe(false);
    await tap(`Take off: Voucher ${mask(code)}`);
    expect(rows()).toEqual([]);
    expect(button("Cash ฿1,500")?.disabled).toBe(false);
  }, LIMIT);

  it("is gone when the bill is emptied: the next guest's bill has no voucher", async () => {
    const { code } = await sold("1000");
    const next = await desk.order([{ name: "Tea", price: 300_00 }]);
    await bill(next);
    await useCode(code);
    expect(rows()[0]).toContain("฿700 stays on it");
    const [line] = (await desk.t.run((ctx) => ctx.db.query("orderLines").collect())).filter((row) => row.orderId === next);
    await desk.rawMutation(api.pos.commands.removeLine.removeLine, { lineId: line._id });
    await desk.rawMutation(api.pos.commands.addItem.addItem, { orderId: next, item: { kind: "extra", name: "Oil", price: 1_400_00 } });
    await act(() => desk.refresh());
    await settle();
    expect(rows()).toEqual([]);
    expect(button("Cash ฿1,400")?.disabled).toBe(false);
  }, LIMIT);

  it("keeps the keyboard's place, says which voucher was taken, and that nothing is left on it", async () => {
    const { code } = await sold("1000");
    await bill(await desk.order([{ name: "Massage", price: 1_500_00 }]));
    await tap("Use a voucher");
    await act(async () => field("Gift voucher code").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(document.activeElement).toBe(button("Use a voucher"));
    const group = document.querySelector('[data-testid="order-vouchers"]')!;
    await useCode(code);
    expect(document.activeElement).toBe(group);
    expect(group.querySelector('[role="status"]')?.textContent).toBe(`Voucher ${mask(code)} · −฿1,000`);
    expect(rows()[0]).toContain("Nothing left on it");
    await tap(`Take off: Voucher ${mask(code)}`);
    expect(document.activeElement).toBe(group);
    expect(group.querySelector('[role="status"]')?.textContent).toBe("");
  }, LIMIT);

  it("is off with the reason on a bill that sells a voucher, and not there before the first one is sold", async () => {
    await selling("off");
    await bill(await desk.order([{ name: "Tea", price: 300_00 }]));
    expect(button("Use a voucher")).toBeUndefined();
    await selling("everyone");
    const { orderId } = await desk.rawMutation(api.pos.vouchers.addToOrder, { item: { amount: 500_00 } });
    await desk.refresh();
    await bill(orderId);
    expect(button("Use a voucher")?.disabled).toBe(true);
    expect(document.getElementById(button("Use a voucher")!.getAttribute("aria-describedby")!)?.textContent).toBe("Not for orders that sell voucher value");
    // Its VAT comes with what the voucher buys: none here, none on the receipt.
    expect(text()).not.toContain("VAT 7% included");
    const { orderId: mixed } = await desk.rawMutation(api.pos.vouchers.addToOrder, { orderId: await desk.order([{ name: "Massage", price: 1_070_00 }]), item: { amount: 500_00 } });
    await desk.refresh();
    await bill(mixed);
    expect(text()).toContain("VAT 7% included฿70");
  }, LIMIT);
});

describe("selling", () => {
  it("adds only a whole amount within the limits, for a guest on file", async () => {
    const guest = await desk.rawMutation(api.pos.customers.createCustomer, { name: "Noi Example" });
    await desk.rawMutation(api.commerce.vouchers.saveProduct, { name: "Spa gift", amount: 2_000_00, days: 90, onSale: true });
    await desk.rawMutation(api.commerce.vouchers.saveProduct, { name: "Old gift", amount: 3_000_00, days: 90, onSale: false });
    await desk.refresh();
    const run = vi.fn<Run>(async (task) => { await task(undefined, {}); return true; });
    await show(createElement(CheckoutVouchers, { busy: false, run }));
    expect(text()).toContain("Spa gift · Valid for 90 days");
    expect(text()).not.toContain("Old gift");
    await act(async () => buttons().find((item) => item.textContent?.startsWith("Custom amount"))!.click());
    await type("Amount (฿)", "50");
    expect(button("Add to order")?.disabled).toBe(true);
    expect(field("Amount (฿)").getAttribute("aria-invalid")).toBe("true");
    await act(async () => buttons().find((item) => item.textContent?.startsWith("฿2,000 voucher"))!.click());
    await type("For (optional)", "Noi");
    await tap("Choose Noi Example");
    expect(text()).toContain("For: Noi Example");
    await tap("Add to order · ฿2,000");
    expect(run).toHaveBeenCalledOnce();
    const [line] = await desk.t.run((ctx) => ctx.db.query("orderLines").collect());
    expect(line).toMatchObject({ kind: "voucher", unitPrice: 2_000_00, voucherSale: { customerId: guest } });
  }, LIMIT);
});

describe("changing a sold voucher", () => {
  const sheet = (voucherId: Id<"vouchers">) => show(createElement(EditHistory, { target: { targetType: "voucher", targetId: voucherId }, title: "Gift voucher", onClose: vi.fn() }));

  it("gives a new code once, on its slip, and never writes a code in the history", async () => {
    const { voucherId, code } = await sold("1000");
    await sheet(voucherId);
    await tap("Reissue code");
    await tap("Save");
    const [, fresh] = await codes();
    expect(fresh).not.toBe(code);
    expect(document.querySelector('[data-testid="gift-slip-code"]')?.textContent).toBe(fresh);
    expect(document.querySelector('[data-testid="gift-slip"]')?.textContent).toContain("The old code no longer works.");
    const history = document.querySelector('[data-testid="edit-history"]')!.textContent!;
    expect(history).toContain(mask(code));
    expect(history).toContain(mask(fresh));
    for (const full of [code, fresh]) expect(history).not.toContain(full);
  }, LIMIT);

  it("asks a manager when a cashier wants to add goodwill, and keeps what was typed when saving fails", async () => {
    const { voucherId } = await sold("1000");
    await act(() => desk.setStaff({ role: "cashier", email: "desk@example.com" }));
    await sheet(voucherId);
    // What only a manager may do isn't offered.
    expect(button("Reissue code")).toBeUndefined();
    await tap("Name");
    await type("Name", "Dao");
    desk.override(api.pos.commands.adjust.adjust, async () => { throw new Error("Connection lost"); });
    await tap("Save");
    expect(field("Name").value).toBe("Dao");
    expect(document.querySelector('[role="alert"]')).toBeTruthy();
    desk.override(api.pos.commands.adjust.adjust, (args, real) => real(args));
    await tap("Save");
    expect((await vouchers())[0]).toMatchObject({ name: "Dao", goodwillBalance: 0 });
    await tap("Add goodwill");
    await type("Goodwill amount", "200");
    await tap("Ask a manager");
    expect(text()).toContain("Sent to a manager");
    expect((await vouchers())[0]).toMatchObject({ goodwillBalance: 0 });
  }, LIMIT);

  it("shows a manager what a cashier asks for, and one tap changes the voucher", async () => {
    const { voucherId, code } = await sold("1000", "Aunt Dao");
    await act(() => desk.setStaff({ role: "cashier", email: "desk@example.com" }));
    await act(() => desk.setStaff({ role: "manager", email: "ploy@example.com" }));
    const asks = async (kind: "extend" | "addGoodwill", input: { lastDay: string } | { amount: number }) => {
      const { revision } = (await vouchers())[0];
      await act(() => desk.otherTill("desk@example.com").mutation(api.pos.commands.adjust.adjust, {
        target: { targetType: "voucher", targetId: voucherId }, kind, input, expectedRevision: revision, clientKey: `ask-${kind}`, reasonCode: "guestRequest",
      }));
    };
    const onDecided = vi.fn();
    function Queue() {
      const page = useQuery(api.pos.staffApprovals.pendingPage, { paginationOpts: { numItems: 20, cursor: null } });
      if (!page) return null;
      return createElement(ApprovalsList, { rows: page.page, selectedId: page.page[0]?._id ?? null, count: page.page.length, more: false, searching: false, loadingMore: false, onMore: vi.fn(), onSelect: vi.fn(), onDecided });
    }
    await asks("extend", { lastDay: "2028-01-31" });
    await show(createElement(Queue));
    await settle();
    expect(text()).toContain(`asks to extend · ${mask(code)} · Aunt Dao`);
    expect(text()).toContain("New last day: 31 Jan 2028");
    expect(text()).not.toContain(code);
    await tap("Approve");
    expect(onDecided).toHaveBeenLastCalledWith(expect.any(String), `Approved ${mask(code)} · Aunt Dao · extend`);
    expect((await vouchers())[0].effectiveExpiresAt).toBe(Date.parse("2028-02-01T00:00:00+07:00"));

    await asks("addGoodwill", { amount: 200_00 });
    await settle();
    expect(text()).toContain("Goodwill: ฿200");
    await tap("Decline");
    expect((await vouchers())[0]).toMatchObject({ goodwillBalance: 0 });
  }, LIMIT);

  it("says that a new last day moves on while the voucher stays paused", async () => {
    const { voucherId } = await sold("1000");
    const line = "While it stays paused, this day moves on.";
    await sheet(voucherId);
    await tap("Extend");
    expect(text()).not.toContain(line);
    await tap("Back");
    await tap("Pause");
    await tap("Save");
    await tap("Extend");
    expect(text()).toContain(line);
  }, LIMIT);

  it("opens from the guest's profile, where a lost code is replaced", async () => {
    const guest = await desk.rawMutation(api.pos.customers.createCustomer, { name: "Noi Example" });
    const { orderId } = await desk.rawMutation(api.pos.vouchers.addToOrder, { customerId: guest, item: { amount: 500_00 } });
    await desk.refresh();
    await bill(orderId);
    await tap("Cash ฿500");
    await tap("Confirm · ฿500 cash received");
    await desk.t.run(async (ctx) => ctx.db.patch((await ctx.db.query("staffGrants").first())!._id, { role: "owner", branchIds: [] }));
    await show(createElement(CustomerLedger, { customerId: guest }));
    const [code] = await codes();
    await tap(`Edit · History: ${mask(code)}`);
    await settle();
    expect(document.querySelector('[data-testid="voucher-panel"]')?.textContent).toContain("฿500 left");
    expect(button("Reissue code")).toBeTruthy();
  }, LIMIT);
});
