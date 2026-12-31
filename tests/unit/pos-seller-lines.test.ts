// @vitest-environment happy-dom
import { act } from "../support/checkout-act";
import { createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { withCommerceMessages } from "../support/commerce-intl";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/platform/localized-navigation", () => ({ Link: ({ children, ...props }: { children: ReactNode }) => createElement("a", props, children) }));
import type { Id } from "convex/_generated/dataModel";
import { getFunctionName } from "convex/server";
import type { OrderId } from "@/components/checkout/types";
import { StaffTag } from "@/components/admin/StaffTag";
import { SellerSheet } from "@/components/checkout/SellerSheet";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { ReceiptView } from "@/components/checkout/ReceiptView";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { api } from "convex/_generated/api";
import { FixtureProvider } from "../support/convex-client";
import { createFixtureBackend, type CheckoutFixture } from "../support/checkout-backend";
import { CATALOG } from "../support/checkout-data";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { PAY_DEFAULTS, type Group } from "convex/shared/staffPay/programme";
import { resortTodayIso } from "convex/shared/time";
import { staffAccessFor } from "./admin-shell-convex";

// The page keeps its view in the address: the browser fixtures' stand-in router reads and records it.
vi.mock("@/platform/navigation", () => import("../browser/navigation-mock"));

let root: Root;
const render = (element: ReturnType<typeof createElement>) => act(async () => root.render(element));
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(200); });
function type(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
const button = (scope: ParentNode, label: string) =>
  [...scope.querySelectorAll("button")].find((el) => (el.getAttribute("aria-label") ?? el.textContent?.trim())?.startsWith(label)) as HTMLButtonElement | undefined;
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  root = withCommerceMessages(createRoot(document.body.appendChild(document.createElement("div"))));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const [nok, ploy] = CATALOG.staff;

describe("StaffTag", () => {
  it("shows a photo and first name, Choose when nobody is set, and is a button only when tappable", async () => {
    const onClick = vi.fn();
    await render(createElement("div", null,
      createElement(StaffTag, { staff: { name: "Bee Sukjai", color: "#0f766e" } }),
      createElement(StaffTag, { staff: null, onClick }),
      createElement(StaffTag, { staff: { name: "Kanya Dee", color: "#b45309" }, suffix: "(default)", muted: true, chevron: true, onClick }),
    ));
    const [plain, empty, suggested] = [...document.body.querySelectorAll("div > div > *")];
    expect(plain.tagName).toBe("SPAN");
    expect(plain.textContent).toBe("BSBee");
    expect(empty.tagName).toBe("BUTTON");
    expect(empty.textContent).toBe("Choose");
    expect(suggested.textContent).toBe("KDKanya (default)");
    expect(suggested.querySelector(".text-muted-foreground")).not.toBeNull();
    await click(suggested);
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe("Sold by on the till", () => {
  function Page({ start }: { start: OrderId }) {
    const [orderId, setOrderId] = useState<OrderId | null>(start);
    return createElement(CheckoutView, { orderId, onOrderChange: setOrderId, onPaid: () => {} });
  }
  /** An order with a stay add-on and a custom extra; the signed-in owner is linked to Nok. */
  async function till(backend: CheckoutFixture, as?: "cashier") {
    const orderId = await order(backend);
    const page = createElement(FixtureProvider, { backend }, createElement(Page, { start: orderId }));
    if (as) await backend.setStaff({ role: as, email: `${as}@example.com` });
    await render(as ? createElement(StaffAccessProvider, { access: staffAccessFor(as) }, page) : page);
    return orderId;
  }
  async function order(backend: CheckoutFixture) {
    await backend.insertFixtureRows([
      { alias: "addon-bbq", table: "stayAddOns", fields: {
        name: "BBQ set", description: "", price: 150000, currency: "THB", chargeUnit: "per_evening", vatProfile: "standard",
        noticeHours: 0, limit: { kind: "none" }, propertyScope: "all", propertyIds: [], requiresConfirmation: false,
        questionPreferences: {}, status: "active", revision: 1, createdAt: Date.now(), updatedAt: Date.now(),
      } },
      { alias: "link-nok", table: "serviceStaffIdentities", fields: { staffId: nok._id, tokenIdentifier: "https://test.clerk.dev|preview@example.com" } },
    ]);
    const adding = backend.useActions().addItem({ item: { kind: "stay_addon", stayAddOnId: "addon-bbq" as Id<"stayAddOns">, qty: 1 } });
    await vi.advanceTimersByTimeAsync(200);
    const { orderId } = await adding;
    const extra = backend.useActions().addItem({ orderId, item: { kind: "extra", name: "Gift basket", price: 100000 } });
    await vi.advanceTimersByTimeAsync(200);
    await extra;
    return orderId;
  }
  // The first sale loads every backend module, and commission panels load on demand: neither is part of any test's time.
  beforeAll(async () => {
    await Promise.all([import("@/components/checkout/CommissionLineEditor"), import("@/components/checkout/ReceiptCommission")]);
    vi.useFakeTimers();
    await order(await createFixtureBackend());
    vi.useRealTimers();
  }, 60_000);
  const panel = () => document.querySelector<HTMLElement>('aside[aria-label="Order"]')!;
  const row = (name: string) => [...panel().querySelectorAll("li")].find((li) => li.querySelector("button")?.textContent?.startsWith(name))!;

  it("shows nothing with the switch off", async () => {
    vi.stubEnv("STAFF_PAY_ENABLED", "false");
    await till(await createFixtureBackend());
    expect(row("BBQ set").textContent).not.toContain("Sold by");
    expect(row("Gift basket").textContent).not.toContain("Sold by");
    expect(panel().textContent).not.toContain("Commission on this bill");
  });

  it("names the till's own person as the default on sold rows only, and saves a pick from the photo grid", async () => {
    vi.stubEnv("STAFF_PAY_ENABLED", "true");
    const backend = await createFixtureBackend();
    await till(backend);
    expect(row("BBQ set").textContent).toContain("Sold by");
    expect(row("BBQ set").textContent).toContain("Nok (default)");
    expect(row("Gift basket").textContent).not.toContain("Sold by");

    await click(button(row("BBQ set"), "Sold by"));
    expect(dialog()?.textContent).toContain("Who sold this?");
    expect(dialog()?.textContent).toContain("BBQ set");
    expect(button(dialog()!, `${nok.name}, At this till`)).toBeDefined();
    await click(button(dialog()!, ploy.name));
    await settle();
    expect(dialog()).toBeNull();
    expect(row("BBQ set").textContent).toContain(ploy.name);
    expect(row("BBQ set").textContent).not.toContain("(default)");
    const lines = await backend.fixtureRows("orderLines");
    expect(lines.find((line) => line.name === "BBQ set")?.sellerId).toBe(ploy._id);

    // Use default clears the pick: the payment method determines the seller again.
    await click(button(row("BBQ set"), "Sold by"));
    expect(dialog()?.textContent).toContain("Till payments credit the cashier. Guest payments on desk bills credit the staff member who created the bill.");
    await click(button(dialog()!, "Use default"));
    await settle();
    expect(dialog()).toBeNull();
    expect(row("BBQ set").textContent).toContain("Nok (default)");
    const cleared = await backend.fixtureRows("orderLines");
    expect(cleared.find((line) => line.name === "BBQ set")?.sellerId).toBeUndefined();
  });

  it("can retry the same seller after a draft save fails", async () => {
    const onSave = vi.fn().mockResolvedValueOnce("Try again").mockResolvedValueOnce(null);
    const onOpenChange = vi.fn();
    await render(createElement(SellerSheet, {
      open: true, onOpenChange, lineName: "BBQ set", staff: CATALOG.staff, current: null, viewerStaffId: nok._id, onSave,
    }));
    await click(button(dialog()!, ploy.name));
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe("Try again");
    await click(button(dialog()!, ploy.name));
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  /** Stay add-ons earn 10% in a "Team" group, and Nok is in it from the 1st of this month. */
  async function payRates(backend: CheckoutFixture) {
    const call = async (name: string, args: Record<string, unknown>) => {
      const done = backend.runFixtureMutation(name, args);
      await vi.advanceTimersByTimeAsync(200);
      return done;
    };
    const ten = { kind: "percent", bps: 1000 } as const;
    const team: Group = { id: "team", name: "Team", overrides: [], rates: { service: ten, product: ten, package: ten, session: ten, stayAddon: ten } };
    await call("services/pay/programme:save", { expectedVersion: 0, expectedInForce: 0, expectedScheduled: [],
      programme: { ...PAY_DEFAULTS, groups: [team, ...PAY_DEFAULTS.groups] }, reason: "Opening rates" });
    await call("services/pay/plans:set", { staffId: nok._id, expectedLatestRowId: null, change: { group: { groupId: "team" } },
      effectiveFrom: `${resortTodayIso().slice(0, 7)}-01`, reason: "Starting plan" });
  }

  it("shows the owner the bill's commission, with the till's default seller, and saves a line rate with a reason", async () => {
    vi.stubEnv("STAFF_PAY_ENABLED", "true");
    const backend = await createFixtureBackend();
    await payRates(backend);
    await till(backend);
    await settle();
    const aside = panel().querySelector('[data-testid="commission-aside"]')!;
    expect(aside.textContent).toContain("Commission on this bill");
    // ฿1,500 with VAT included: 10% of ฿1,401.87.
    expect(aside.textContent).toBe(`Commission on this bill${nok.name} (default)฿140.19`);

    await click(row("BBQ set").querySelector("button"));
    const editor = () => [...row("BBQ set").querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].find((el) => el.textContent?.startsWith("Commission"))!;
    await click(editor());
    await click(row("BBQ set").querySelector('[aria-label="Percent"]'));
    const save = () => button(row("BBQ set"), "Save commission")!;
    expect(save().disabled).toBe(true);
    await click(button(row("BBQ set"), "Staff sale"));
    await click(save());
    await settle();
    const rules = await backend.fixtureRows("commissionSourceRules");
    expect(rules).toMatchObject([{ override: { kind: "percent", bps: 1000 }, reason: "Staff sale", revision: 1 }]);
  });

  it("shows each paid line's commission on the receipt, screen only", async () => {
    vi.stubEnv("STAFF_PAY_ENABLED", "true");
    const backend = await createFixtureBackend();
    await payRates(backend);
    const orderId = await order(backend);
    const view = (await backend.readFixtureQuery(getFunctionName(api.pos.orders.getOrder), { orderId })) as { order: { revision: number }; totals: { due: number } };
    const paying = backend.useActions().takePayment({ orderId, expectedRevision: view.order.revision, expectedDue: view.totals.due,
      idempotencyKey: `pay:${orderId}`, tenders: [{ method: "cash", amount: view.totals.due }] });
    await vi.advanceTimersByTimeAsync(200);
    await paying;
    // The commission ledger catches up after payment.
    await vi.advanceTimersByTimeAsync(1000);
    await render(createElement(FixtureProvider, { backend }, createElement(ConfirmProvider, null,
      createElement(ReceiptView, { orderId, onNewSale: () => {}, onOpenOrder: () => {} }))));
    await settle();
    const details = [...document.querySelectorAll('[data-testid="receipt-commission"]')];
    expect(details.map((el) => el.textContent)).toEqual([`Commission${nok.name} ฿140.19 (10%)Change`]);
    expect(details[0]!.closest("li")?.textContent).toContain("BBQ set");
    expect(document.querySelector('[aria-label="Receipt"]')?.textContent).not.toContain("Commission");
  });

  it("never shows a cashier the commission", async () => {
    vi.stubEnv("STAFF_PAY_ENABLED", "true");
    const backend = await createFixtureBackend();
    await payRates(backend);
    await till(backend, "cashier");
    await settle();
    expect(row("BBQ set").textContent).toContain("Sold by");
    expect(panel().textContent).not.toContain("Commission on this bill");
    await click(row("BBQ set").querySelector("button"));
    expect(row("BBQ set").textContent).not.toContain("Commission");
  });

  it("offers Use default only once someone was picked", async () => {
    vi.stubEnv("STAFF_PAY_ENABLED", "true");
    await till(await createFixtureBackend());
    await click(button(row("BBQ set"), "Sold by"));
    expect(button(dialog()!, "Use default")).toBeUndefined();
  });
});

describe("SellerSheet on a paid bill", () => {
  it("needs a person and a reason before Save, and shows a refusal inline", async () => {
    const onSave = vi.fn<(sellerId: Id<"staff">, reason: string) => Promise<string | null>>().mockResolvedValue("Kanya is already the seller.");
    await render(createElement(SellerSheet, {
      open: true, onOpenChange: () => {}, lineName: "Lemongrass oil", paid: true, staff: CATALOG.staff,
      current: nok._id, viewerStaffId: nok._id, onSave,
    }));
    const save = () => button(dialog()!, "Save")!;
    expect(save().disabled).toBe(true);
    await click(button(dialog()!, ploy.name));
    expect(save().disabled).toBe(true);
    await click(button(dialog()!, "Wrong person"));
    expect(dialog()!.querySelector<HTMLInputElement>("input")!.value).toBe("Wrong person");
    expect(save().disabled).toBe(false);
    type(dialog()!.querySelector<HTMLInputElement>("input")!, "  ");
    await act(async () => {});
    expect(save().disabled).toBe(true);
    type(dialog()!.querySelector<HTMLInputElement>("input")!, "Shared sale");
    await act(async () => {});
    await click(save());
    expect(onSave).toHaveBeenCalledWith(ploy._id, "Shared sale");
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe("Kanya is already the seller.");
  });
});
