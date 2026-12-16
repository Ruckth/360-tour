// @vitest-environment happy-dom
import { act } from "../support/checkout-act";
import { createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "convex/_generated/dataModel";
import type { OrderId } from "@/components/checkout/types";
import { StaffTag } from "@/components/admin/StaffTag";
import { SellerSheet } from "@/components/checkout/SellerSheet";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { FixtureProvider } from "../support/convex-client";
import { createFixtureBackend, type CheckoutFixture } from "../support/checkout-backend";
import { CATALOG } from "../support/checkout-data";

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
  root = createRoot(document.body.appendChild(document.createElement("div")));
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
  async function till(backend: CheckoutFixture) {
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
    await render(createElement(FixtureProvider, { backend }, createElement(Page, { start: orderId })));
    return orderId;
  }
  const panel = () => document.querySelector<HTMLElement>('aside[aria-label="Order"]')!;
  const row = (name: string) => [...panel().querySelectorAll("li")].find((li) => li.querySelector("button")?.textContent?.startsWith(name))!;

  it("shows nothing with the switch off", async () => {
    vi.stubEnv("STAFF_PAY_ENABLED", "false");
    await till(await createFixtureBackend());
    expect(row("BBQ set").textContent).not.toContain("Sold by");
    expect(row("Gift basket").textContent).not.toContain("Sold by");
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
