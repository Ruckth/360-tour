// @vitest-environment happy-dom
import { act } from "../support/checkout-act";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { createElement, type ComponentProps, type ReactElement, type ReactNode, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { CatalogPane } from "@/components/checkout/CatalogPane";
import { CheckoutDraftProvider } from "@/components/checkout/CheckoutDrafts";
import { OrderPanel } from "@/components/checkout/OrderPanel";
import { ReceiptView } from "@/components/checkout/ReceiptView";
import { receiptText } from "@/components/checkout/checkout-ui";
import type { Catalog, OrderId, OrderView } from "@/components/checkout/types";
import { createFixtureBackend, type CheckoutFixture } from "../support/checkout-backend";
import { FixtureProvider } from "../support/convex-client";

vi.mock("@/platform/localized-navigation", () => ({
  Link: ({ children, ...props }: { children: ReactNode }) => createElement("a", props, children),
}));

let root: Root;
let latestView: OrderView | null | undefined;

const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(200); });
async function run<T>(promise: Promise<T>) {
  await tick();
  return await promise;
}
function Probe({ orderId }: { orderId: OrderId }) {
  const read = useQuery(api.pos.orders.getOrder, { orderId });
  useEffect(() => { latestView = read; });
  return null;
}
const show = (backend: CheckoutFixture, child: ReactElement) =>
  act(async () => root.render(createElement(FixtureProvider, { backend }, child)));

const sampleCatalog = (stayAddOns: Catalog["stayAddOns"] = []): Catalog =>
  ({
    services: [],
    rooms: [],
    stayAddOns,
    extras: [],
    staff: [],
    frequent: [],
  }) as unknown as Catalog;

const bbqAddOn: Catalog["stayAddOns"][number] = {
  _id: "sao0bbq" as Id<"stayAddOns">,
  name: "BBQ set",
  description: "Charcoal grill set up by your villa.",
  price: 150_000,
  currency: "THB",
  chargeUnit: "per_evening",
  vatProfile: "standard",
  limit: { kind: "per_stay", max: 3 },
  propertyScope: "all",
  propertyIds: [],
  requiresConfirmation: false,
  imageUrl: undefined,
};

const celebrationAddOn: Catalog["stayAddOns"][number] = {
  _id: "sao0cele" as Id<"stayAddOns">,
  name: "Celebration set",
  description: "Cake and room decoration.",
  price: 250_000,
  currency: "THB",
  chargeUnit: "per_stay",
  vatProfile: "exempt",
  limit: { kind: "per_stay", max: 1 },
  propertyScope: "all",
  propertyIds: [],
  requiresConfirmation: true,
  imageUrl: undefined,
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  latestView = undefined;
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Checkout Extras tab & Stay add-on quantity sheet", () => {
  it("keeps the 4th tab named Extras, renders Stay add-ons group and Custom item, and saves once from the quantity sheet", async () => {
    const onAdd = vi.fn();
    await act(async () =>
      root.render(
        createElement(CatalogPane, {
          catalog: sampleCatalog([bbqAddOn, celebrationAddOn]),
          lines: [],
          onAdd,
        }),
      ),
    );

    const tabs = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].map((el) => el.textContent?.trim());
    expect(tabs[3]).toBe("Extras");

    const extrasTab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (el) => el.textContent?.trim() === "Extras",
    )!;
    await act(async () => extrasTab.click());

    const catalogText = document.getElementById("checkout-catalog")?.textContent ?? "";
    expect(catalogText).toContain("Stay add-ons");
    expect(catalogText).toContain("BBQ set");
    expect(catalogText).toContain("Celebration set");
    expect(catalogText).toContain("VAT exempt");
    expect(catalogText).toContain("Custom item");

    // Clicking BBQ set opens the quantity sheet without calling onAdd yet.
    const bbqTile = [...document.querySelectorAll<HTMLButtonElement>("#checkout-catalog button")].find((b) =>
      b.textContent?.includes("BBQ set"),
    )!;
    await act(async () => bbqTile.click());
    expect(onAdd).not.toHaveBeenCalled();

    // Stepping quantity up updates local preview without calling onAdd.
    const plusBtn = document.querySelector<HTMLButtonElement>('button[aria-label="One more evening"]')!;
    await act(async () => plusBtn.click());
    expect(onAdd).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("2 × ฿1,500 = ฿3,000");

    // Enter a short note and submit once.
    const noteInput = document.querySelector<HTMLInputElement>('input[placeholder*="Sat 16 Jan"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(noteInput, "Thu 14 Jan");
      noteInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const addBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Add to order · ฿3,000"),
    )!;
    await act(async () => addBtn.click());

    expect(onAdd).toHaveBeenCalledExactlyOnceWith({
      kind: "stay_addon",
      stayAddOnId: bbqAddOn._id,
      qty: 2,
      note: "Thu 14 Jan",
    });
  });

  it("blocks adding when the stay add-on maximum is already reached on the order", async () => {
    const onAdd = vi.fn();
    const existingLine = {
      _id: "line1" as Id<"orderLines">,
      kind: "stay_addon",
      stayAddOnId: celebrationAddOn._id,
      name: celebrationAddOn.name,
      unitPrice: celebrationAddOn.price,
      qty: 1,
      net: celebrationAddOn.price,
    } as unknown as OrderView["lines"][number];

    await act(async () =>
      root.render(
        createElement(CatalogPane, {
          catalog: sampleCatalog([celebrationAddOn]),
          lines: [existingLine],
          onAdd,
        }),
      ),
    );

    const extrasTab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (el) => el.textContent?.trim() === "Extras",
    )!;
    await act(async () => extrasTab.click());

    const celeTile = [...document.querySelectorAll<HTMLButtonElement>("#checkout-catalog button")].find((b) =>
      b.textContent?.includes("Celebration set"),
    )!;
    await act(async () => celeTile.click());

    expect(document.querySelector('[role="alert"]')?.textContent).toContain("maximum of 1");
    const submitBtn = document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submitBtn.disabled).toBe(true);
  });
});

describe("OrderPanel & ReceiptView for stay add-on sales", () => {
  it("renders linked stay card, VAT exempt line, voucher rule, and prints For stay + VAT exempt on the receipt", async () => {
    const backend = await createFixtureBackend();
    const [property] = await backend.fixtureRows("properties");
    const propertyId = property._id as Id<"properties">;
    const bookingId = "fxbkgStayAddOn1" as Id<"bookings">;
    const bbqId = "fxsaoBbq1" as Id<"stayAddOns">;
    const celeId = "fxsaoCele1" as Id<"stayAddOns">;
    await backend.insertFixtureRows([
      {
        alias: bookingId,
        table: "bookings",
        fields: {
          propertyId,
          guestName: "Ploy S.",
          guestPhone: "+66812345678",
          guestPhoneDigits: "66812345678",
          checkIn: "2027-01-14",
          checkOut: "2027-01-17",
          guests: 4,
          nights: 3,
          subtotal: 1_800_000,
          discountAmount: 0,
          total: 1_800_000,
          amountPaid: 1_800_000,
          amountRefunded: 0,
          currency: "THB",
          paymentStatus: "paid",
          confirmationCode: "CONF-2026-4KD7QM",
          accessToken: "test-receipt-stay",
          status: "confirmed",
          createdAt: Date.now(),
        },
      },
      {
        alias: bbqId,
        table: "stayAddOns",
        fields: {
          name: "BBQ set",
          description: "",
          price: 150_000,
          currency: "THB",
          chargeUnit: "per_evening",
          vatProfile: "standard",
          noticeHours: 24,
          limit: { kind: "none" },
          propertyScope: "all",
          propertyIds: [],
          requiresConfirmation: false,
          questionPreferences: {},
          status: "active",
          revision: 1,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      },
      {
        alias: celeId,
        table: "stayAddOns",
        fields: {
          name: "Celebration set",
          description: "",
          price: 250_000,
          currency: "THB",
          chargeUnit: "per_stay",
          vatProfile: "exempt",
          noticeHours: 48,
          limit: { kind: "none" },
          propertyScope: "all",
          propertyIds: [],
          requiresConfirmation: true,
          questionPreferences: {},
          status: "active",
          revision: 1,
          createdAt: Date.now() + 1,
          updatedAt: Date.now() + 1,
        },
      },
    ]);

    const actions = backend.useActions();
    const { orderId } = await run(
      actions.addItem({
        item: { kind: "stay_addon", stayAddOnId: bbqId, qty: 1, note: "Thu 14 Jan", tripBookingId: bookingId },
      }),
    );
    await run(
      actions.addItem({
        orderId,
        item: { kind: "stay_addon", stayAddOnId: celeId, qty: 1, note: "Sat 16 Jan" },
      }),
    );

    await show(backend, createElement(Probe, { orderId }));
    expect(latestView).toBeTruthy();

    // Verify OrderPanel renders linked stay card, VAT exempt row, and voucher rule.
    await show(
      backend,
      createElement(
        CheckoutDraftProvider,
        {} as ComponentProps<typeof CheckoutDraftProvider>,
        createElement(OrderPanel, {
          view: latestView!,
          title: latestView!.order.title,
          catalog: sampleCatalog(),
          run: async (task) => {
            await task(orderId, {});
            return true;
          },
          onPaid: () => {},
        }),
      ),
    );
    const panelText = document.body.textContent ?? "";
    expect(document.querySelector('[data-testid="linked-trip-stay"]')?.textContent).toContain("CONF-2026-4KD7QM");
    expect(panelText).toContain("unchanged");
    expect(panelText).toContain("VAT 7% included");
    expect(panelText).toContain("VAT exempt");
    expect(document.querySelector('[data-testid="voucher-stay-rule"]')?.textContent).toBe(
      "Vouchers can't be used on stay orders.",
    );

    // Settle and verify ReceiptView prints For stay, · VAT exempt on exempt line, and both VAT summary lines.
    await run(
      actions.settleOrder({
        orderId,
        expectedRevision: latestView!.order.revision,
        expectedDue: latestView!.totals.due,
        idempotencyKey: "stay-addon-receipt-001",
        tenders: [{ method: "cash", amount: latestView!.totals.due }],
      }),
    );
    await show(backend, createElement(Probe, { orderId }));
    await show(
      backend,
      createElement(
        ConfirmProvider,
        null,
        createElement(ReceiptView, { orderId, onNewSale: vi.fn(), onOpenOrder: vi.fn() }),
      ),
    );

    const articleText = document.querySelector("article.pos-receipt")?.textContent ?? "";
    expect(document.querySelector('[data-testid="receipt-for-stay"]')?.textContent).toBe("For stay CONF-2026-4KD7QM");
    expect(articleText).toContain("Celebration set");
    expect(articleText).toContain("per stay · Sat 16 Jan · VAT exempt");
    expect(articleText).toContain("VAT 7% included");
    expect(articleText).toContain("฿98.13");
    expect(document.querySelector('[data-testid="receipt-vat-exempt"]')?.textContent).toContain("VAT exempt");
    expect(document.querySelector('[data-testid="receipt-vat-exempt"]')?.textContent).toContain("฿2,500");

    // Shared plain-text receipt matches.
    const plain = receiptText(latestView!, "Auralis Cove Retreat");
    expect(plain).toContain("For stay CONF-2026-4KD7QM");
    expect(plain).toContain("VAT 7% included  ฿98.13");
    expect(plain).toContain("VAT exempt  ฿2,500");
  });

  it("omits VAT 7% included and prints only VAT exempt on a 100% exempt stay add-on receipt", async () => {
    const backend = await createFixtureBackend();
    const celeId = "fxsaoCeleOnly1" as Id<"stayAddOns">;
    await backend.insertFixtureRows([
      {
        alias: celeId,
        table: "stayAddOns",
        fields: {
          name: "Celebration set",
          description: "",
          price: 250_000,
          currency: "THB",
          chargeUnit: "per_stay",
          vatProfile: "exempt",
          noticeHours: 48,
          limit: { kind: "none" },
          propertyScope: "all",
          propertyIds: [],
          requiresConfirmation: true,
          questionPreferences: {},
          status: "active",
          revision: 1,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      },
    ]);

    const actions = backend.useActions();
    const { orderId } = await run(
      actions.addItem({ item: { kind: "stay_addon", stayAddOnId: celeId, qty: 1 } }),
    );
    await show(backend, createElement(Probe, { orderId }));
    await run(
      actions.settleOrder({
        orderId,
        expectedRevision: latestView!.order.revision,
        expectedDue: latestView!.totals.due,
        idempotencyKey: "stay-addon-exempt-only-001",
        tenders: [{ method: "cash", amount: latestView!.totals.due }],
      }),
    );
    await show(backend, createElement(Probe, { orderId }));
    await show(
      backend,
      createElement(
        ConfirmProvider,
        null,
        createElement(ReceiptView, { orderId, onNewSale: vi.fn(), onOpenOrder: vi.fn() }),
      ),
    );

    const articleText = document.querySelector("article.pos-receipt")?.textContent ?? "";
    expect(articleText).not.toContain("VAT 7% included");
    expect(document.querySelector('[data-testid="receipt-vat-exempt"]')?.textContent).toContain("VAT exempt");
    expect(document.querySelector('[data-testid="receipt-vat-exempt"]')?.textContent).toContain("฿2,500");

    const plain = receiptText(latestView!, "Auralis Cove Retreat");
    expect(plain).not.toContain("VAT 7% included");
    expect(plain).toContain("VAT exempt  ฿2,500");
  });
});
