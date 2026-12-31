// @vitest-environment happy-dom
import { act } from "../support/checkout-act";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { createElement, type ComponentProps, type ReactElement, type ReactNode, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { withCommerceMessages } from "../support/commerce-intl";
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
import { resolveCommerceSettings } from "../../convex/commerce/model";

// The page keeps its view in the address: the browser fixtures' stand-in router reads and records it.
vi.mock("@/platform/navigation", () => import("../browser/navigation-mock"));

vi.mock("@/platform/localized-navigation", () => ({
  Link: ({ children, ...props }: { children: ReactNode }) => createElement("a", props, children),
}));

let root: Root;
let latestView: OrderView | null | undefined;

const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(200); });
async function openStayAddOnTile(tile: HTMLButtonElement) {
  await act(async () => {
    tile.click();
    await import("@/components/checkout/StayAddOnSheet");
    await Promise.resolve();
  });
}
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
  root = withCommerceMessages(createRoot(document.body.appendChild(document.createElement("div"))));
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
    await openStayAddOnTile(bbqTile);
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

  it("asks for the stays again at Bangkok midnight, and yesterday's guests go at once", async () => {
    vi.setSystemTime(new Date("2026-12-23T16:58:30.000Z"));
    const backend = await createFixtureBackend();
    const days: unknown[] = [];
    const stay = { bookingId: "stay_1", name: "Villa Pearl", guestName: "Nicha Sutham", checkIn: "2026-12-23", checkOut: "2026-12-25", nights: 2 };
    backend.override(api.pos.sourceReads.listStayReferences, (args) => {
      days.push(args.seenOn);
      return (args.seenOn === "2026-12-24" ? undefined : [stay]) as never;
    });
    await show(backend, createElement(CatalogPane, { catalog: sampleCatalog([bbqAddOn]), lines: [], onAdd: vi.fn() }));
    const button = (text: string, inside = "button") => [...document.querySelectorAll<HTMLButtonElement>(inside)].find((el) => el.textContent?.includes(text))!;
    await act(async () => [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) => el.textContent?.trim() === "Extras")!.click());
    await openStayAddOnTile(button("BBQ set", "#checkout-catalog button"));
    await act(async () => button("Link to a stay").click());
    expect(days.at(-1)).toBe("2026-12-23");
    expect(document.body.textContent).toContain("Nicha Sutham");
    await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
    expect(days.at(-1)).toBe("2026-12-24");
    expect(document.body.textContent).not.toContain("Nicha Sutham");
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
    await openStayAddOnTile(celeTile);

    expect(document.querySelector('[role="alert"]')?.textContent).toContain("maximum of 1");
    const submitBtn = document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submitBtn.disabled).toBe(true);
  });
});

describe("OrderPanel & ReceiptView for stay add-on sales", () => {
  it("renders linked stay card, VAT exempt line, the voucher button that is off, and prints For stay + VAT exempt on the receipt", async () => {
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

    await backend.insertFixtureRows([{ alias: "settings", table: "commerceSettings", fields: {
      key: "default", ...resolveCommerceSettings(null), saleSwitches: { products: "off", vouchers: "everyone", sessionPackages: "off", mixedPackages: "off" },
    } }]);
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
    expect(panelText).toContain("Sat 16 Jan");
    expect(panelText).toContain("Nights still to pay");
    expect(panelText).toContain("VAT 7% included");
    expect(panelText).toContain("VAT exempt");
    // Vouchers are in use here: the button is off, with the reason, and never hidden.
    const useVoucher = [...document.querySelectorAll("button")].find((button) => button.textContent === "Use a voucher")!;
    expect(useVoucher.disabled).toBe(true);
    expect(document.getElementById(useVoucher.getAttribute("aria-describedby")!)?.textContent).toBe("Not for orders with a room stay");

    // Settle and verify ReceiptView prints For stay, safe unit + · VAT exempt (NEVER free-text desk note), and both VAT summary lines.
    await run(
      actions.takePayment({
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
    expect(articleText).toContain("per stay · VAT exempt");
    expect(articleText).not.toContain("Sat 16 Jan");
    expect(articleText).not.toContain("Thu 14 Jan");
    expect(articleText).toContain("VAT 7% included");
    expect(articleText).toContain("฿98.13");
    expect(document.querySelector('[data-testid="receipt-vat-exempt"]')?.textContent).toContain("VAT exempt");
    expect(document.querySelector('[data-testid="receipt-vat-exempt"]')?.textContent).toContain("฿2,500");

    // Shared plain-text receipt matches and also omits free-text desk notes.
    const plain = receiptText(latestView!, "Auralis Cove Retreat");
    expect(plain).toContain("For stay CONF-2026-4KD7QM");
    expect(plain).toContain("  per evening");
    expect(plain).toContain("  per stay · VAT exempt");
    expect(plain).not.toContain("Sat 16 Jan");
    expect(plain).not.toContain("Thu 14 Jan");
    expect(plain).toContain("VAT 7% included  ฿98.13");
    expect(plain).toContain("VAT exempt  ฿2,500");

    // Frozen tripBookingCode keeps "For stay" even when live tripStay is null (deleted booking).
    const plainAfterDelete = receiptText({ ...latestView!, tripStay: null }, "Auralis Cove Retreat");
    expect(plainAfterDelete).toContain("For stay CONF-2026-4KD7QM");

    // Plain-text commerce receipt prints both safe detail and VAT exempt consistently with ReceiptCommerce.
    const commerceCopy = {
      t: (key: string) => key,
      money: (satang: number) => `฿${satang / 100}`,
      date: () => "14 Dec 2026",
    };
    const commercePlain = receiptText(
      {
        ...latestView!,
        lines: latestView!.lines.map((line) => ({
          ...line,
          saleSnapshot: {
            label: line.name,
            settingsRevision: 1,
            terms: {} as never,
            paidShare: line.net,
            vatBase: line.vatProfile === "exempt" ? 0 : line.net,
            chosenVariants: [],
            contents: [],
            tenderCells: [],
            goodwillDiscounts: [],
            returnedUnits: 0,
            returnedAmount: 0,
          },
        })),
      },
      "Auralis Cove Retreat",
      commerceCopy,
    );
    expect(commercePlain).toContain("  per evening");
    expect(commercePlain).toContain("  per stay · VAT exempt");
    expect(commercePlain).not.toContain("Sat 16 Jan");
  });

  it("hides Unlink stay on a guest villa_menu order without stay_addon rows, and shows inline error in StayAddOnSheet when server refuses", async () => {
    const backend = await createFixtureBackend();
    const [property] = await backend.fixtureRows("properties");
    const propertyId = property._id as Id<"properties">;
    const bookingId = "fxbkgVillaMenu1" as Id<"bookings">;
    await backend.insertFixtureRows([
      {
        alias: bookingId,
        table: "bookings",
        fields: {
          propertyId,
          guestName: "Villa Guest",
          guestPhone: "+66822223333",
          guestPhoneDigits: "66822223333",
          checkIn: "2027-01-14",
          checkOut: "2027-01-17",
          guests: 2,
          nights: 3,
          subtotal: 1_800_000,
          discountAmount: 0,
          total: 1_800_000,
          amountPaid: 1_800_000,
          amountRefunded: 0,
          currency: "THB",
          paymentStatus: "paid",
          confirmationCode: "CONF-VILLA-MENU",
          accessToken: "test-villa-menu",
          status: "confirmed",
          createdAt: Date.now(),
        },
      },
    ]);
    const actions = backend.useActions();
    const { orderId } = await run(
      actions.addItem({ item: { kind: "extra", name: "Coconut water", price: 15_000 } }),
    );
    await show(backend, createElement(Probe, { orderId }));
    const villaMenuView: OrderView = {
      ...latestView!,
      order: {
        ...latestView!.order,
        tripBookingId: bookingId,
        guestSource: { kind: "villa_menu", tripBookingId: bookingId },
      },
      tripStay: {
        bookingId,
        propertyId,
        propertyName: "Pool Villa",
        name: "Stay · Pool Villa",
        checkIn: "2027-01-14",
        checkOut: "2027-01-17",
        nights: 3,
        guests: 2,
        confirmationCode: "CONF-VILLA-MENU",
        reference: "CONF-VILLA-MENU",
        guestName: "Villa Guest",
        balanceOwed: 0,
        currency: "THB",
      },
    };
    await show(
      backend,
      createElement(
        CheckoutDraftProvider,
        {} as ComponentProps<typeof CheckoutDraftProvider>,
        createElement(OrderPanel, {
          view: villaMenuView,
          title: villaMenuView.order.title,
          catalog: sampleCatalog(),
          run: async () => true,
          onPaid: () => {},
        }),
      ),
    );
    // Stay card is read-only (no Unlink stay button).
    expect(document.querySelector('[data-testid="linked-trip-stay"]')?.textContent).toContain("CONF-VILLA-MENU");
    expect(document.body.textContent).not.toContain("Unlink stay");

    // StayAddOnSheet keeps open with inline error if onAdd resolves to an error message.
    const refusingAdd = vi.fn().mockResolvedValue("At most 1 of Celebration set can be added for this stay.");
    await act(async () =>
      root.render(
        createElement(CatalogPane, {
          catalog: sampleCatalog([celebrationAddOn]),
          lines: [],
          onAdd: refusingAdd,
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
    await openStayAddOnTile(celeTile);
    const submitBtn = document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await act(async () => submitBtn.click());
    expect(refusingAdd).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("At most 1 of Celebration set");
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
      actions.takePayment({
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
