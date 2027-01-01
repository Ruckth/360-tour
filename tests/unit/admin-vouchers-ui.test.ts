// @vitest-environment happy-dom
import { api, internal } from "convex/_generated/api";
import { makeFunctionReference } from "convex/server";
import { createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { AdminVouchersView } from "@/components/admin/AdminVouchersView";
import { act, track } from "../support/checkout-act";
import { withCommerceMessages } from "../support/commerce-intl";
import { createTestConvex, FixtureProvider } from "../support/convex-client";
import { bangkok, voucherDesk } from "../support/voucher-desk-fixture";

/* Staff bookings › Packages & vouchers over the registered Convex functions. */

vi.mock("@/platform/link", () => ({ default: ({ children, ...props }: { children: ReactNode }) => createElement("a", props, children) }));

let root: Root;
let desk: Awaited<ReturnType<typeof voucherDesk>>;
let client: ReturnType<typeof createTestConvex>;
const text = () => document.body.textContent ?? "";
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button")];
const button = (name: string) => buttons().find((item) => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name);
const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); }); };
const tap = async (name: string) => {
  for (let i = 0; i < 20 && !button(name); i++) await settle();
  expect(button(name), `${name} in: ${text()}`).toBeTruthy();
  expect(button(name)!.disabled, `${name} enabled`).toBe(false);
  await act(async () => button(name)!.click());
  await settle();
};
const field = (label: string) => document.getElementById([...document.querySelectorAll("label")].find((item) => item.textContent === label)!.htmlFor) as HTMLInputElement;
const type = (label: string, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(label), value);
  field(label).dispatchEvent(new Event("input", { bubbles: true }));
});
const show = async () => {
  await act(async () => root.render(createElement(FixtureProvider, { backend: client }, createElement(AdminVouchersView))));
  await settle();
};
const templates = () => desk.t.run((ctx) => ctx.db.query("voucherTemplates").collect());

beforeAll(() => import("@/components/checkout/VoucherLookup"));
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  desk = await voucherDesk();
  // The page as this branch's manager sees it.
  client = createTestConvex({
    query: (name, args) => desk.manager.query(makeFunctionReference<"query">(name), args),
    mutation: (name, args) => track((async () => {
      const result = await desk.manager.mutation(makeFunctionReference<"mutation">(name), args);
      await client.refresh();
      return result;
    })()),
  });
  root = withCommerceMessages(createRoot(document.body.appendChild(document.createElement("div"))));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("makes a voucher while selling is off, says so, and links to the switch", async () => {
  await desk.selling("off");
  await show();
  expect(document.querySelector('[data-testid="vouchers-selling"]')?.textContent).toBe("Selling is off: Checkout shows no gift vouchers yet. The owner changes this in Checkout rules.");
  expect(document.querySelector('[data-testid="vouchers-selling"] a')?.getAttribute("href")).toBe("/admin/settings?tab=checkoutRules");
  expect(text()).toContain("No vouchers yet.");
  await tap("Add voucher");
  expect(field("Days valid").value).toBe("365");
  await type("Name", "Birthday gift");
  await type("Amount (฿)", "20001");
  expect(button("Save")?.disabled).toBe(true);
  expect(field("Amount (฿)").getAttribute("aria-invalid")).toBe("true");
  await type("Amount (฿)", "2,000");
  await tap("180");
  await tap("Save");
  expect(text()).toContain("Birthday gift saved.");
  expect(await templates()).toMatchObject([{ name: "Birthday gift", faceValue: 2_000_00, validityDays: 180, status: "active" }]);
  expect((await desk.t.run((ctx) => ctx.db.query("commerceSettings").first()))?.saleSwitches.vouchers).toBe("off");
}, 30_000);

it("changes one for later sales, takes it off sale and shows who changed what", async () => {
  await desk.manager.mutation(api.commerce.vouchers.saveProduct, { name: "Spa gift", amount: 1_000_00, days: 90, onSale: true });
  await show();
  await tap("Change Spa gift");
  await type("Amount (฿)", "1500");
  await act(async () => field("On sale at Checkout").click());
  // Someone else saved it meanwhile: this save is refused and nothing typed is lost.
  const [{ _id }] = await templates();
  await desk.manager.mutation(api.commerce.vouchers.saveProduct, { templateId: _id, expectedRevision: 1, name: "Spa day gift", amount: 1_000_00, days: 90, onSale: true });
  await tap("Save");
  expect(document.querySelector('[role="alert"]')).toBeTruthy();
  expect(field("Amount (฿)").value).toBe("1500");
  await tap("Cancel");
  await act(() => client.refresh());
  await tap("Change Spa day gift");
  await type("Amount (฿)", "1500");
  await act(async () => field("On sale at Checkout").click());
  await tap("Save");
  expect(await templates()).toMatchObject([{ faceValue: 1_500_00, status: "archived" }]);
  expect(text()).toContain("Off sale");
  await tap("Change Spa day gift");
  await tap("Show history");
  for (let i = 0; i < 20 && !document.querySelector('[data-testid="history-change"]'); i++) await settle();
  expect(text()).toContain("Price: ฿1,000 → ฿1,500");
}, 30_000);

it("finds a sold voucher by its code and shows what ended unused", async () => {
  const { voucherId, code } = await desk.sell();
  await desk.sell({ item: { amount: 700_00 } });
  await show();
  expect(document.querySelector('[data-testid="vouchers-expired"]')?.textContent).toContain("This month฿0 · 0 vouchers");
  await tap("Find a voucher");
  await type("Gift voucher code", code.toLowerCase().replaceAll("-", ""));
  await tap("Check balance");
  for (let i = 0; i < 20 && !document.querySelector('[data-testid="voucher-panel"]'); i++) await settle();
  const panel = () => document.querySelector('[data-testid="voucher-panel"]')?.textContent;
  expect(panel()).toContain("฿1,000 left");
  expect(text()).not.toContain(code);
  // A year later both have ended: the figure counts them, and the sheet says what was lost.
  desk.at(bangkok("2027-12-28T12:00:00"));
  await desk.t.mutation(internal.pos.vouchers.expireVouchers, {});
  await act(() => client.refresh());
  await settle();
  expect(document.querySelector('[data-testid="vouchers-expired"]')?.textContent).toContain("This month฿1,700 · 2 vouchers");
  expect((await desk.voucher(voucherId)).status).toBe("expired");
  expect(panel()).toContain("฿1,000 was unused when it expired");
}, 30_000);

it("says what is still owed, with goodwill and ended packages apart, and nothing to who can't see amounts", async () => {
  await show();
  const owed = () => document.querySelector('[data-testid="still-owed"]')?.textContent;
  expect(owed()).toContain("Nothing now.");
  const { voucherId } = await desk.sell();
  await desk.change(voucherId, { kind: "addGoodwill", input: { amount: 50_00 } });
  await act(() => client.refresh());
  await settle();
  expect(owed()).toContain("฿1,000");
  expect(owed()).toContain("Gift vouchers฿1,000This month: sold ฿1,000 · used ฿0");
  expect(owed()).toContain("Goodwill, not counted above: ฿50, given by the resort.");
  // Nobody bought a package or credit: no empty rows for them.
  expect(owed()).not.toMatch(/Package sessions|Credit|refunded|Ended/);
  await desk.t.run(async (ctx) => {
    const grant = (await ctx.db.query("staffGrants").withIndex("by_email", (q) => q.eq("email", "manager@example.com")).unique())!;
    await ctx.db.patch(grant._id, { customerAccess: ["book"] });
  });
  await act(() => client.refresh());
  await settle();
  expect(owed()).toBeUndefined();
}, 30_000);
