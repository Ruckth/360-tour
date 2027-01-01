// @vitest-environment happy-dom
import { ReceiptCheckOut } from "@/components/checkout/ReceiptCheckOut";
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName, type FunctionReference, type FunctionReturnType } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { api } from "convex/_generated/api";
import { IntlProvider } from "use-intl";
import messages from "../../messages/en.json";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { BookingQuickActions } from "@/components/admin/BookingQuickActions";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BookingFinancials, RecordPaymentDialog } from "@/components/admin/BookingFinancials";
import { CancelStayDialog, ReopenBookingDialog } from "@/components/admin/BookingCorrectionDialogs";
import { PICK_REFUND_METHOD, THAI_QR_REFUND_NOTE } from "@/components/admin/BookingRefundSource";
import { BookingTermsAccepted, governingPolicy } from "@/components/admin/BookingTermsAccepted";
import { BookingHistory } from "@/components/admin/BookingHistory";
import { BookingSheet, EditBookingDialog } from "@/components/admin/BookingSheet";
import { LeavingEarlyDialog } from "@/components/admin/LeavingEarlyDialog";
import { hasDirtyUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { staffAccessFor } from "./admin-shell-convex";

type BookingDetail = NonNullable<FunctionReturnType<typeof api.bookings.admin.getForAdmin>>;
type Financials = NonNullable<FunctionReturnType<typeof api.bookings.admin.bookingFinancials>>;

const mutations = vi.hoisted(() => ({
  undoStayStatus: vi.fn(), undoAppointmentStep: vi.fn(),
  updateBooking: vi.fn(), resendBookingEmails: vi.fn(), deleteBooking: vi.fn(), updateNotes: vi.fn(),
  linkRecordedStripeRefund: vi.fn(),
  recordPayment: vi.fn(),
  recordRefund: vi.fn(),
  amendPayment: vi.fn(),
  cancelPayment: vi.fn(),
  cancelStay: vi.fn(),
  reopenBooking: vi.fn(),
  editBooking: vi.fn(),
  openStayCheckout: vi.fn(),
  recordStayStatus: vi.fn(), updateAppointmentStatus: vi.fn(), finalizeStayRange: vi.fn(),
  linkGuestCustomer: vi.fn(),
  unlinkGuestCustomer: vi.fn(),
  undoGuestLinkChange: vi.fn(),
  setHeardFrom: vi.fn(),
  addStayFee: vi.fn(),
}));
const queries = vi.hoisted(() => ({ bookingFinancials: vi.fn(), getForAdmin: vi.fn(), quoteBookingEdit: vi.fn(), quoteStayFinal: vi.fn(), datesHeldUntil: vi.fn(),
  stayAppointments: vi.fn(() => ({ appointments: [] as object[], spaDue: 0, complete: true })),
  bookingCustomer: vi.fn(() => ({ customer: null, link: null, state: { customerId: null, source: null, review: false }, candidates: [] })) }));
const pages = vi.hoisted(() => ({ read: vi.fn(), loadMore: vi.fn() }));
// The edit dialog's availability months: loaded, nothing blocked. One stable client, like ConvexProvider's.
const client = vi.hoisted(() => ({ watchQuery: () => ({ localQueryResult: () => [], onUpdate: () => () => undefined }) }));
vi.mock("convex/react", () => ({
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref).split(":").pop() as keyof typeof mutations;
    if (!mutations[name]) throw new Error(`Unexpected mutation ${name}`);
    return mutations[name];
  },
  useQuery: (ref: FunctionReference<"query">) => {
    const name = getFunctionName(ref).split(":").pop() as keyof typeof queries;
    return queries[name]?.();
  },
  useQueries: (requests: Record<string, { query: FunctionReference<"query">; args: unknown }>) =>
    Object.fromEntries(
      Object.entries(requests).map(([key, { query, args }]) => [key, queries[getFunctionName(query).split(":").pop() as keyof typeof queries]?.(args)]),
    ),
  usePaginatedQuery: (_ref: unknown, args: unknown) => pages.read(args),
  useConvex: () => client,
}));
// The browser's own history is in tests/browser/panel-back.spec.ts; here Back is what it tells the open panels.
const panels = vi.hoisted(() => ({ open: [] as { close: () => void }[] }));
vi.mock("@/platform/panel-history", async (original) => ({
  ...(await original<typeof import("@/platform/panel-history")>()),
  openPanel: (panel: { close: () => void }) => { panels.open.push(panel); return () => { panels.open = panels.open.filter((other) => other !== panel); }; },
}));
const navigation = vi.hoisted(() => ({ push: vi.fn(), latestLocation: () => ({ pathname: "/admin/hotel", search: "" }) }));
vi.mock("@/platform/navigation", () => ({ useRouter: () => navigation }));

/** A resort (Bangkok, UTC+7) wall-clock time, whatever zone the test machine runs in. */
const at = (date: string, time: string) => Date.parse(`${date}T${time}:00+07:00`);
const NOW = at("2026-10-28", "10:00");

const money = { total: 1700000, currency: "THB", gross: 2550000, refunded: 0, net: 2550000, owed: 0, credit: 850000, refundable: 850000, refundContext: "credit" as const, legacyRefund: false };
const booking = {
  _id: "b1", propertyId: "p1", guestName: "Mia", guestPhone: "+66 81", guestEmail: "mia@example.com", checkIn: "2026-10-20", checkOut: "2026-10-22",
  guests: 2, nights: 2, total: 1700000, currency: "THB", status: "completed", paymentStatus: "paid", paymentMethod: "admin", amountPaid: 2550000,
  source: "admin", createdAt: 0, revision: 7, propertyName: "Pool Villa", propertyStatus: "active", reopenVillaBlocker: null, canOpenVilla: true, subtotal: 2000000, discountAmount: 300000,
  priceOverride: null, hasStripePayment: false, checkoutLive: false, money, historical: true, guestEmailsOff: false, notifyByDefault: false,
  confirmationEmailed: true, owed: 0, villaDue: 0, spaDue: 0, spaApart: 0, spaBooked: 0, unmarked: [], stillBooked: [], dueComplete: true, spaComplete: true, heldUntil: null, payingUntil: null,
} as unknown as BookingDetail;

const villa: import("@/components/admin/admin-bookings-shared").AdminProperty = { _id: "p1" as import("convex/_generated/dataModel").Id<"properties">, slug: "pool-villa", name: "Pool Villa", maxGuests: 4, status: "active", pricePerNight: 1000000, directDiscountPercent: 1500, currency: "THB" };

const cashPayment = {
  _id: "pay1", origin: "manual", amount: 2550000, currency: "THB", method: "cash", effectiveAt: at("2026-10-20", "15:00"), recordedAt: at("2026-10-21", "09:00"),
  recordedBy: "desk@example.com", refunded: 0, refundable: 2550000, status: "recorded", order: null, amendBlocker: null, cancelBlocker: null,
};
const onlinePayment = {
  ...cashPayment, _id: "pay2", origin: "online", method: "stripe", amount: 100000, refundable: 100000, recordedBy: "system:stripe",
  amendBlocker: "Online payments are the provider’s record and can’t be changed here.", cancelBlocker: "Online payments are the provider’s record.",
};
const financials = {
  revision: 7, money, payments: [cashPayment, onlinePayment], refunds: [], legacyOrders: [], unitemised: 0,
  legacyManual: { cancellable: false, reason: "x" }, hasStripePayment: false, complete: true,
} as unknown as Financials;

/** The booking date picker reads its labels from the intl provider. */
const intl = { locale: "en", messages, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>;

let root: Root;
const render = (node: ReactNode) => act(async () => root.render(
  createElement(IntlProvider, intl, createElement(TooltipProvider, null, createElement(ConfirmProvider, null, node))),
));
const click = async (el: Element | null | undefined) => {
  const disclosure = el?.closest("details");
  if (disclosure && !disclosure.open && el?.tagName !== "SUMMARY") {
    await act(async () => disclosure.querySelector("summary")?.click());
  }
  await act(async () => (el as HTMLElement).click());
};
const button = (text: string) => [...document.querySelectorAll("button")].find((el) => el.getAttribute("aria-label") === text || el.textContent?.trim() === text);
const type = (id: string, value: string) => act(async () => {
  const el = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
/** Opens the stay sheet's ⋯ menu and returns its item with this label. */
const menuItem = async (label: string) => {
  const trigger = document.querySelector('[aria-label="More booking actions"]') as HTMLElement | null;
  if (trigger && trigger.getAttribute("aria-expanded") !== "true") await act(async () => trigger.click());
  return [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent?.trim() === label) as HTMLElement | undefined;
};
/** Opens the stay popover's ⋯ menu and returns its item with this label. */
const stayItem = async (label: string) => {
  const trigger = document.querySelector('[aria-label="More stay actions"]') as HTMLElement | null;
  if (trigger && trigger.getAttribute("aria-expanded") !== "true") await act(async () => trigger.click());
  return [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent?.trim() === label) as HTMLElement | undefined;
};
/** The money block at the top of the stay sheet: its label and amount. */
const moneyBlock = () => {
  const heading = document.getElementById("booking-payments")!;
  return { label: heading.textContent, amount: heading.nextElementSibling?.textContent };
};
const alertText = () => [...document.querySelectorAll('[role="alert"]')].map((el) => el.textContent).join(" ");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  for (const mutation of Object.values(mutations)) mutation.mockReset().mockResolvedValue(null);
  queries.bookingFinancials.mockReset().mockReturnValue(financials);
  queries.getForAdmin.mockReset().mockReturnValue(booking);
  queries.quoteStayFinal.mockReset();
  queries.datesHeldUntil.mockReset().mockReturnValue(null);
  navigation.push.mockReset();
  queries.quoteBookingEdit.mockReset().mockReturnValue({ subtotal: 2000000, discountAmount: 300000, total: 1700000, currency: "THB", promotion: null, couponRemoved: false, repriced: false });
  pages.read.mockReset().mockReturnValue({ results: [], status: "Exhausted", loadMore: pages.loadMore });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
it("links exact Stripe evidence with the reviewed revision and retains the identical attempt after a lost response", async () => {
  queries.bookingFinancials.mockReturnValue({ ...financials, refunds: [{ _id: "refund1", amount: 50000, currency: "THB", method: "stripe", reason: "Returned online", effectiveAt: NOW, recordedBy: "desk@example.com", order: null }] });
  mutations.linkRecordedStripeRefund.mockRejectedValueOnce(new Error("Response lost")).mockResolvedValue(null);
  await render(createElement(BookingFinancials, { booking }));
  await click(button("Link Stripe refund evidence"));
  await type("stripe-charge-id", "ch_test123");
  await type("stripe-refund-id", "re_test123");
  await click(button("Link refund"));
  expect(alertText()).toContain("Response lost");
  expect((document.getElementById("stripe-charge-id") as HTMLInputElement).value).toBe("ch_test123");
  expect((document.getElementById("stripe-charge-id") as HTMLInputElement).disabled).toBe(true);
  await click(button("Retry linking"));
  expect(mutations.linkRecordedStripeRefund.mock.calls).toEqual([
    [{ bookingId: booking._id, refundId: "refund1", expectedRevision: 7, chargeId: "ch_test123", providerRefundId: "re_test123" }],
    [{ bookingId: booking._id, refundId: "refund1", expectedRevision: 7, chargeId: "ch_test123", providerRefundId: "re_test123" }],
  ]);
  expect(document.body.textContent).toContain("Stripe refund evidence linked");
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("booking customer card", () => {
  it("shows the staying guest's customer only to company-wide staff", async () => {
    queries.getForAdmin.mockReturnValue(booking);
    const heading = () => [...document.querySelectorAll("h3")].find((h) => h.textContent === "Customer (staying guest)");
    await render(createElement(StaffAccessProvider, { access: staffAccessFor("owner") }, createElement(BookingSheet, { bookingId: booking._id, properties: [], onClose: vi.fn() })));
    expect(heading()).toBeDefined();
    expect(document.body.textContent).toContain("Not linked to a customer.");
    await render(createElement(StaffAccessProvider, { access: staffAccessFor("manager") }, createElement(BookingSheet, { bookingId: booking._id, properties: [], onClose: vi.fn() })));
    expect(heading()).toBeUndefined();
    expect(document.body.textContent).not.toContain("Not linked to a customer.");
  });
});

describe("booking payments and refunds", () => {
  it("states the past-stay confirmation email outcome before the direct action without changing its payload", async () => {
    const pending = { ...booking, status: "pending", paymentStatus: "pending", amountPaid: 0,
      villaDue: 17000, money: { ...money, gross: 0, net: 0, owed: 17000, credit: 0, refundable: 0 } } as BookingDetail;
    queries.getForAdmin.mockReturnValue(pending);
    await render(createElement(BookingSheet, { bookingId: pending._id, properties: [], onClose: vi.fn() }));
    expect(document.body.textContent).toContain("Confirming this past stay won’t email the guest.");
    expect(document.querySelector('input[type="checkbox"]')).toBeNull();
    await click(button("Confirm"));
    expect(mutations.updateBooking).toHaveBeenCalledExactlyOnceWith({ bookingId: pending._id, action: "confirm", expectedRevision: pending.revision });
    expect(document.querySelector('[role="status"]')?.textContent).toBe("Confirmed.");
  });

  it("keeps Edit and Cancel reachable for a live fully refunded stay", async () => {
    queries.getForAdmin.mockReturnValue({ ...booking, status: "confirmed", paymentStatus: "refunded", money: { ...money, gross: 1700000, refunded: 1700000, net: 0, owed: 0, credit: 0, refundable: 0 } });
    await render(createElement(BookingSheet, { bookingId: booking._id, properties: [], onClose: vi.fn() }));
    expect(button("Edit stay")).toBeDefined();
    expect(await menuItem("Cancel stay")).toBeDefined();
    expect(button("Reopen")).toBeUndefined();
  });
  it("shows each payment with its corrections, and no corrections for online money", async () => {
    await render(createElement(BookingFinancials, { booking }));
    const text = document.body.textContent ?? "";
    expect(moneyBlock()).toEqual({ label: "Credit", amount: "฿8,500" });
    expect(text).toContain("Recorded on the booking · Cash");
    expect(text).toContain("Paid online · Stripe");
    expect(text).toContain("Online payments are the provider’s record and can’t be changed here.");
    // Correct… and Entered by mistake… for the desk payment only, inside the one History section.
    expect([...document.querySelectorAll("button")].filter((b) => b.textContent === "Correct…")).toHaveLength(1);
    expect([...document.querySelectorAll("button")].filter((b) => b.textContent === "Entered by mistake…")).toHaveLength(1);
    expect(button("Correct…")?.closest("details")?.querySelector("summary")?.textContent).toBe("History");
    expect([...document.querySelectorAll("summary")].map((s) => s.textContent)).toEqual(["History"]);
    expect(button("Record external payment…")).toBeUndefined();
  });

  it("records a refund with a reason, keeps the input and attempt after a failure, and retries once", async () => {
    mutations.recordRefund.mockRejectedValueOnce(new Error("[CONVEX M(adminBookings:recordRefund)] Uncaught Error: This booking changed since you opened it. Review the latest details and try again.\n at x"));
    await render(createElement(BookingFinancials, { booking }));
    await click(button("Record refund"));
    expect(document.body.textContent).toContain("Recording does not return money");
    expect((document.getElementById("refund-amount") as HTMLInputElement).value).toBe("8500");
    const confirm = () => [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.trim().startsWith("Record refund")) as HTMLButtonElement;
    expect(confirm().disabled).toBe(true);
    await type("refund-amount", "9000");
    expect(document.body.textContent).toContain("At most ฿8,500.");
    await type("refund-amount", "8500");
    await type("refund-reason", "Left a night early");
    await click(button("Card"));
    expect(confirm().disabled).toBe(false);
    expect(confirm().textContent).toBe("Record refund ฿8,500");
    await click(confirm());
    expect(alertText()).toContain("This booking changed since you opened it");
    expect((document.getElementById("refund-reason") as HTMLTextAreaElement).value).toBe("Left a night early");
    expect(document.getElementById("refund-reason")?.closest("fieldset")?.disabled).toBe(true);
    await type("refund-reason", "Changed after response loss");
    await click(confirm());
    expect(mutations.recordRefund).toHaveBeenCalledTimes(2);
    const [first, retry] = mutations.recordRefund.mock.calls.map(([args]) => args);
    expect(retry).toEqual(first);
    expect(retry).toMatchObject({
      bookingId: "b1", expectedRevision: 7, amount: 850000, currency: "THB", method: "card", reason: "Left a night early",
      paymentId: "pay1", effectiveAt: NOW,
    });
    expect(retry.idempotencyKey).toMatch(/^refund-/);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.body.textContent).toContain("Refund recorded");
  });

  it("starts on the chosen payment's own amount and method, also after switching (196)", async () => {
    queries.bookingFinancials.mockReturnValue({ ...financials, payments: [{ ...cashPayment, method: "transfer", refundable: 300000 }, onlinePayment] });
    await render(createElement(BookingFinancials, { booking }));
    await click(button("Record refund"));
    const now = () => [(document.getElementById("refund-amount") as HTMLInputElement).value, document.querySelector('[role="dialog"] button[data-state="on"]')?.textContent];
    expect(now()).toEqual(["3000", "Transfer"]);
    await act(async () => { document.getElementById("refund-from")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    await act(async () => { [...document.querySelectorAll('[role="option"]')].find((el) => el.textContent?.includes("Paid online"))!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(now()).toEqual(["1000", "Stripe"]);
    expect(document.querySelector('[role="dialog"] .text-destructive')).toBeNull();
    expect(document.querySelector('[data-testid="paid-bar"]')?.textContent).toContain("Goes back ฿1,000 · Stripe ฿1,000Kept ฿3,000");
  });

  it("never offers or preselects a method on a Thai QR stay, whose refunds Stripe records (W1a-2 r5 NIT 1)", async () => {
    const pressed = (label: string) => button(label)?.getAttribute("data-state");
    const confirm = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent?.trim().startsWith("Record refund"));
    queries.bookingFinancials.mockReturnValue({ ...financials, payments: [{ ...onlinePayment, tender: "card" }] });
    await render(createElement(BookingFinancials, { booking }));
    await click(button("Record refund"));
    expect(pressed("Stripe")).toBe("on");
    expect(document.body.textContent).toContain("for Stripe payments, refund in the Stripe dashboard");
    expect(document.body.textContent).not.toContain(THAI_QR_REFUND_NOTE);
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));

    queries.bookingFinancials.mockReturnValue({ ...financials, payments: [{ ...onlinePayment, tender: "promptpay" }] });
    await render(createElement(BookingFinancials, { booking }));
    await click(button("Record refund"));
    expect(button("Stripe")).toBeUndefined();
    expect(["Cash", "PromptPay", "Card", "Transfer", "Other"].map(pressed)).toEqual(["off", "off", "off", "off", "off"]);
    expect(document.body.textContent).toContain(THAI_QR_REFUND_NOTE);
    expect(document.body.textContent).not.toContain("Stripe dashboard");
    expect(document.body.textContent).toContain(PICK_REFUND_METHOD);
    await type("refund-reason", "Returned by bank transfer");
    expect(confirm()?.disabled).toBe(true);
    await click(button("Transfer"));
    expect(document.body.textContent).not.toContain(PICK_REFUND_METHOD);
    await click(confirm());
    expect(mutations.recordRefund).toHaveBeenCalledWith(expect.objectContaining({ method: "transfer", paymentId: onlinePayment._id }));
  });

  it("records a desk payment with its method and the date it was received, without emailing for a past stay", async () => {
    const owing = { ...booking, villaDue: 400000, money: { ...money, credit: 0, refundable: 0, owed: 400000, net: 1300000 }, confirmationEmailed: false } as BookingDetail;
    queries.bookingFinancials.mockReturnValue({ ...financials, money: owing.money, payments: [] });
    let finish!: () => void;
    mutations.recordPayment.mockImplementation(() => new Promise((resolve) => { finish = () => resolve({ paymentId: "p", replayed: false }); }));
    await render(createElement(BookingFinancials, { booking: owing }));
    expect(moneyBlock()).toEqual({ label: "Balance due", amount: "฿4,000" });
    await click(button("Record external payment…"));
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector("h2")?.textContent).toBe("Record a payment taken elsewhere");
    expect(dialog.textContent).toContain("Record ฿4,000 the guest already paid.");
    expect(dialog.textContent).not.toContain("This does not charge the guest.");
    // The date waits behind "Received now · Change", as at the till; ✕ is the only way out.
    expect(dialog.textContent).toContain("Received now");
    expect(document.getElementById("pay-when-time")).toBeNull();
    expect([...dialog.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Close")).toHaveLength(1);
    expect((document.getElementById("pay-notify") as HTMLInputElement).checked).toBe(false);
    await click(button("Transfer"));
    await click(button("Change"));
    await type("pay-when-time", "08:30");
    expect(dialog.textContent).toContain("Received 2026-10-28 · 08:30 Bangkok");
    await click(button("Record ฿4,000"));
    expect(button("Record ฿4,000")?.disabled).toBe(true);
    await act(async () => (dialog.querySelector('[data-slot="dialog-close"], button.absolute') as HTMLElement | null)?.click());
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => finish());
    expect(mutations.recordPayment).toHaveBeenCalledWith(expect.objectContaining({
      bookingId: "b1", expectedRevision: 7, expectedAmount: 400000, method: "transfer", effectiveAt: at("2026-10-28", "08:30"), notifyGuest: false,
    }));
  });

  it("cancels a mistaken desk entry only with a reason", async () => {
    await render(createElement(BookingFinancials, { booking }));
    await click(button("Entered by mistake…"));
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("Entered by mistake");
    expect(button("Keep payment")).toBeDefined();
    expect(button("Void ฿25,500")?.disabled).toBe(true);
    await type("cancel-entry-reason", "Entered on the wrong booking");
    await click(button("Void ฿25,500"));
    expect(mutations.cancelPayment).toHaveBeenCalledWith({ bookingId: "b1", expectedRevision: 7, reason: "Entered on the wrong booking", paymentId: "pay1" });
  });
});

describe("cancel and reopen", () => {
  const paidFuture = { ...booking, status: "confirmed", checkIn: "2026-11-20", historical: false, notifyByDefault: true, money: { ...money, total: 2550000, credit: 0, refundable: 2550000, refundContext: "cancellation" } } as BookingDetail;

  it("shows staff the cancellation policy saved when the stay was booked, not today's (W11)", async () => {
    const saved = { ...paidFuture, source: "line", termsAcceptance: null, savedCancellationPolicy: "Full refund up to 7 days before arrival.", currentCancellationPolicy: "No refunds." } as BookingDetail;
    await render(createElement(CancelStayDialog, { booking: saved, onClose: vi.fn() }));
    expect(document.body.textContent).toContain("Cancellation policy saved when booked (the guest's agreement isn't recorded)");
    expect(document.body.textContent).toContain("Full refund up to 7 days before arrival.");
    expect(document.body.textContent).not.toContain("No refunds.");
    await render(createElement(BookingTermsAccepted, { booking: saved }));
    expect(document.querySelector('[data-testid="booking-terms-saved"]')?.textContent).toBe("Full refund up to 7 days before arrival.");
    // The order guests see too: saved offer, then agreement, then saved policy; today's only for stays from before saved policies.
    const agreed = { cancellationPolicy: "Agreed text." } as NonNullable<BookingDetail["termsAcceptance"]>;
    const offer = { cancellationPolicy: "Offer text." } as NonNullable<BookingDetail["rangeOffer"]>;
    expect(governingPolicy({ ...saved, rangeOffer: offer, termsAcceptance: agreed }).text).toBe("Offer text.");
    expect(governingPolicy({ ...saved, termsAcceptance: agreed }).text).toBe("Agreed text.");
    expect(governingPolicy({ ...saved, savedCancellationPolicy: "" })).toEqual({ label: "Cancellation policy saved when booked (the guest's agreement isn't recorded)", text: "" });
    expect(governingPolicy({ ...saved, savedCancellationPolicy: null })).toEqual({ label: "Current cancellation policy (booked before policies were saved; the guest's agreement isn't recorded)", text: "No refunds." });
  });

  /** Fills a refund row; `way` picks how it goes back from the row's list. */
  const giveBack = async (row: number, amount?: string, way?: string) => {
    if (amount !== undefined) await type(`cancel-refund-amount-${row}`, amount);
    if (way) await pick(`cancel-refund-method-${row}`, way);
  };
  const pick = async (id: string, label: string) => {
    await act(async () => { document.getElementById(id)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    const option = [...document.querySelectorAll('[role="option"]')].find((el) => el.textContent === label)!;
    await act(async () => { option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  };
  const way = (row: number) => document.getElementById(`cancel-refund-method-${row}`)?.textContent;
  const confirm = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((el) => el.textContent?.startsWith("Cancel & record refund"));
  const cashOnly = (more: object = {}) => ({ ...financials, payments: [{ ...cashPayment, ...more }] });

  it("cancels keeping the payment by default, with the guest email choice explicit", async () => {
    const onClose = vi.fn();
    queries.bookingFinancials.mockReturnValue(cashOnly());
    await render(createElement(CancelStayDialog, { booking: paidFuture, onClose }));
    expect(document.querySelector('[data-testid="paid-bar"]')?.textContent).toContain("Goes back ฿0Kept ฿25,500");
    expect(button("Keep stay")).toBeDefined();
    expect((document.getElementById("cancel-notify") as HTMLInputElement).checked).toBe(true);
    await click(document.getElementById("cancel-notify"));
    expect((document.getElementById("cancel-notify") as HTMLInputElement).checked).toBe(false);
    await click(button("Cancel stay"));
    expect(mutations.cancelStay).toHaveBeenCalledWith({ bookingId: "b1", expectedRevision: 7, reason: undefined, effectiveAt: NOW, notifyGuest: false });
    expect(onClose).toHaveBeenCalled();
  });

  it("starts on what was paid, the way it was paid, with nothing marked wrong (196, 201)", async () => {
    queries.bookingFinancials.mockReturnValue(cashOnly({ method: "card" }));
    await render(createElement(CancelStayDialog, { booking: paidFuture, onClose: vi.fn() }));
    await click(button("Record a refund"));
    expect((document.getElementById("cancel-refund-amount-0") as HTMLInputElement).value).toBe("25500");
    expect(way(0)).toBe("Card");
    expect(document.querySelector('[role="dialog"] .text-destructive')).toBeNull();
    expect(document.querySelector('[role="dialog"] [aria-invalid="true"]')).toBeNull();
  });

  it("gives back a bill paid two ways in two rows, and draws what goes back and what is kept (191, 199)", async () => {
    queries.bookingFinancials.mockReturnValue(cashOnly({ origin: "pos", method: "order", ways: [{ method: "cash", amount: 1500000 }, { method: "card", amount: 1050000 }] }));
    await render(createElement(CancelStayDialog, { booking: paidFuture, onClose: vi.fn() }));
    const bar = () => document.querySelector('[data-testid="paid-bar"]')?.textContent;
    expect(bar()).toBe("Paid ฿25,500Cash ฿15,000 · Card ฿10,500Goes back ฿0Kept ฿25,500");
    await click(button("Record a refund"));
    expect([way(0), way(1)]).toEqual(["Cash", "Card"]);
    await giveBack(1, "4000");
    expect(bar()).toBe("Paid ฿25,500Cash ฿15,000 · Card ฿10,500Goes back ฿19,000 · Cash ฿15,000 · Card ฿4,000Kept ฿6,500");
    expect(confirm()?.disabled).toBe(true);
    await type("cancel-reason", "Cancellation fee kept");
    expect(confirm()?.textContent).toBe("Cancel & record refund ฿19,000");
    await click(confirm());
    expect(mutations.cancelStay).toHaveBeenCalledWith(expect.objectContaining({
      expectedRevision: 7, notifyGuest: true, reason: "Cancellation fee kept",
      refunds: [
        expect.objectContaining({ amount: 1500000, currency: "THB", method: "cash", reason: "Cancellation fee kept", effectiveAt: NOW, paymentId: cashPayment._id }),
        expect.objectContaining({ amount: 400000, method: "card", paymentId: cashPayment._id }),
      ],
    }));
    const [first, second] = mutations.cancelStay.mock.calls[0][0].refunds;
    expect(first.idempotencyKey).not.toBe(second.idempotencyKey);
  });

  it("refuses more than was paid with one payment, and more than the stay holds", async () => {
    await render(createElement(CancelStayDialog, { booking: paidFuture, onClose: vi.fn() }));
    await click(button("Record a refund"));
    await type("cancel-reason", "Full refund");
    expect(confirm()?.disabled).toBe(false);
    await giveBack(0, "25501");
    expect(document.body.textContent).toContain("At most ฿25,500 is left of this payment.");
    expect(confirm()?.disabled).toBe(true);
    await giveBack(0, "25500");
    await giveBack(1, "1000");
    expect(document.body.textContent).toContain("At most ฿25,500 together.");
    expect(confirm()?.disabled).toBe(true);
  });

  it("freezes the refund after a lost response", async () => {
    mutations.cancelStay.mockRejectedValueOnce(new Error("Response lost")).mockResolvedValue(null);
    await render(createElement(CancelStayDialog, { booking: paidFuture, onClose: vi.fn() }));
    await click(button("Record a refund"));
    await giveBack(0, "0");
    await giveBack(1, "500");
    await type("cancel-reason", "Returned online");
    await click(confirm());
    expect(alertText()).toContain("Response lost");
    expect(document.getElementById("cancel-reason")?.closest("fieldset")?.disabled).toBe(true);
    await type("cancel-reason", "Changed after response loss");
    await click(confirm());
    const [first, retry] = mutations.cancelStay.mock.calls.map(([args]) => args);
    expect(retry).toEqual(first);
    expect(first.refunds).toEqual([expect.objectContaining({ paymentId: onlinePayment._id, method: "stripe", amount: 50000, reason: "Returned online" })]);
  });

  it("cancels a Thai QR stay only with a refund method staff chose, never Stripe; a card stay keeps Stripe (W1a-2 r5 NIT 1)", async () => {
    const online = { ...paidFuture, hasStripePayment: true } as BookingDetail;
    queries.bookingFinancials.mockReturnValue({ ...financials, payments: [{ ...onlinePayment, tender: "card", refundable: 2550000, amount: 2550000 }] });
    await render(createElement(CancelStayDialog, { booking: online, onClose: vi.fn() }));
    await click(button("Record a refund"));
    expect(way(0)).toBe("Stripe");
    expect(document.body.textContent).toContain("Refund online payments in Stripe first.");
    expect(document.body.textContent).not.toContain(THAI_QR_REFUND_NOTE);
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));

    queries.bookingFinancials.mockReturnValue({ ...financials, payments: [{ ...onlinePayment, tender: "promptpay", refundable: 2550000, amount: 2550000 }] });
    await render(createElement(CancelStayDialog, { booking: online, onClose: vi.fn() }));
    await click(button("Record a refund"));
    expect(way(0)).toBe("Given back by");
    expect(document.body.textContent).toContain(THAI_QR_REFUND_NOTE);
    expect(document.body.textContent).not.toContain("in Stripe first");
    expect(document.body.textContent).toContain(PICK_REFUND_METHOD);
    await type("cancel-reason", "Cash back at the desk");
    expect(confirm()?.disabled).toBe(true);
    await act(async () => { document.getElementById("cancel-refund-method-0")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect([...document.querySelectorAll('[role="option"]')].map((el) => el.textContent)).toEqual(["Cash", "PromptPay", "Card", "Transfer", "Other"]);
    await act(async () => { document.querySelector('[role="option"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    await click(confirm());
    expect(mutations.cancelStay).toHaveBeenCalledWith(expect.objectContaining({ refunds: [expect.objectContaining({ method: "cash", paymentId: onlinePayment._id })] }));
  });

  it("cancels the stay's booked massages too, and leaves the ones staff untick and those done or paid (192)", async () => {
    const visit = (id: string, more: object) => ({ _id: id, serviceName: `Massage ${id}`, therapist: "Mali", start: at("2026-11-21", "16:00"), status: "booked", paymentStatus: "unpaid", revision: 2, stays: null, price: 100000, currency: "THB", due: 0, onOrder: null, ...more });
    queries.stayAppointments.mockReturnValue({ appointments: [visit("a1", {}), visit("a2", {}), visit("a3", { status: "arrived" }), visit("a4", { status: "completed", stays: "done" }), visit("a5", { paymentStatus: "paid", stays: "paid" }), visit("a6", { status: "cancelled", stays: "over" })], spaDue: 0, complete: true });
    await render(createElement(CancelStayDialog, { booking: paidFuture, onClose: vi.fn() }));
    const boxes = () => [...document.querySelectorAll<HTMLInputElement>('fieldset ul input[type="checkbox"]')];
    expect(boxes().map(({ checked, disabled }) => [checked, disabled])).toEqual([[true, false], [true, false], [false, false], [false, true], [false, true]]);
    expect(document.body.textContent).toContain("Massage a1Sat 21 Nov, 16:00 · Mali");
    expect(document.body.textContent).toContain("Already paid");
    await click(boxes()[1]);
    await click(button("Cancel stay"));
    expect(mutations.cancelStay).toHaveBeenCalledWith(expect.objectContaining({ visits: [{ appointmentId: "a1", expectedRevision: 2 }] }));
    queries.stayAppointments.mockReturnValue({ appointments: [], spaDue: 0, complete: true });
  });

  it("marks a guest who never came as a no-show, and charges only a fee staff ask for (197)", async () => {
    const missed = { ...booking, status: "confirmed", checkIn: "2026-10-27", checkOut: "2026-10-30", money: { ...money, gross: 0, net: 0, credit: 0, refundable: 0, owed: 1700000 } } as BookingDetail;
    const manager = (node: ReactNode) => createElement(StaffAccessProvider, { access: staffAccessFor("manager") }, node);
    await render(manager(createElement(CancelStayDialog, { booking: missed, noShow: true, onClose: vi.fn() })));
    expect(button("Still coming")).toBeDefined();
    expect(button("Charge nothing")?.getAttribute("data-state")).toBe("on");
    await click(button("Mark as no-show"));
    expect(mutations.cancelStay).toHaveBeenCalledWith(expect.objectContaining({ noShow: true }));
    expect(mutations.addStayFee).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));

    mutations.cancelStay.mockClear();
    mutations.addStayFee.mockRejectedValueOnce(new Error("Response lost")).mockResolvedValue({ orderId: "order123" });
    await render(manager(createElement(CancelStayDialog, { booking: missed, noShow: true, onClose: vi.fn() })));
    await click(button("Charge a fee"));
    expect(document.querySelector('[role="dialog"] .text-destructive')).toBeNull();
    await type("no-show-fee", "17001");
    expect(button("Mark no-show & open the fee")?.disabled).toBe(true);
    await type("no-show-fee", "5000");
    await click(button("Mark no-show & open the fee"));
    // The stay is a no-show already: only the fee is tried again.
    await click(button("Add the fee again"));
    expect(mutations.cancelStay).toHaveBeenCalledTimes(1);
    // The same attempt both times, so a fee whose answer was lost is found again, not charged twice.
    const [first, again] = mutations.addStayFee.mock.calls;
    expect(again).toEqual(first);
    expect(first).toEqual([{ bookingId: "b1", amount: 500000, idempotencyKey: expect.any(String) }]);
    expect(navigation.push).toHaveBeenCalledWith("/admin/checkout?order=order123");
  });

  it("keeps the window open on Escape and on Back while a cancel or a refund saves, and closes on both after that", async () => {
    const onClose = vi.fn();
    const escape = () => act(async () => { document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    const back = () => act(async () => { panels.open.at(-1)!.close(); });
    let fail: (error: Error) => void = () => undefined;
    mutations.cancelStay.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    await render(createElement(CancelStayDialog, { booking: { ...paidFuture, money: { ...money, gross: 0, net: 0, refundable: 0 } } as BookingDetail, onClose }));
    await click(button("Cancel stay"));
    await escape();
    await back();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => fail(new Error("Response lost")));
    await escape();
    await back();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("offers a checked-in stay Leaving early instead of a cancel (198)", async () => {
    const items = async (more: object) => {
      queries.getForAdmin.mockReturnValue({ ...paidFuture, checkIn: "2026-10-26", checkOut: "2026-10-30", nights: 4, ...more });
      await render(createElement(StaffAccessProvider, { access: staffAccessFor("manager") }, createElement(BookingSheet, { bookingId: booking._id, properties: [villa], onClose: vi.fn() })));
      const found = [Boolean(await menuItem("Leaving early")), Boolean(await menuItem("Cancel stay"))];
      await act(async () => root.unmount());
      root = createRoot(document.body.appendChild(document.createElement("div")));
      return found;
    };
    expect(await items({})).toEqual([false, true]);
    expect(await items({ stayStatus: "checked_in" })).toEqual([true, false]);
    // On the last day there is nothing to give up: the guest just checks out.
    expect(await items({ stayStatus: "checked_in", checkOut: "2026-10-28" })).toEqual([false, false]);
  });

  describe("leaving early", () => {
    const inHouse = { ...booking, status: "confirmed", stayStatus: "checked_in", checkIn: "2026-10-26", checkOut: "2026-10-30", nights: 4, total: 2000000, money: { ...money, total: 2000000, gross: 2000000, net: 2000000, credit: 0, refundable: 0 } } as unknown as BookingDetail;
    const paid = () => queries.bookingFinancials.mockReturnValue({ ...cashOnly({ amount: 2000000, refundable: 2000000, method: "card" }) });
    const slept = () => queries.quoteBookingEdit.mockReturnValue({ subtotal: 1000000, discountAmount: 0, total: 1000000, currency: "THB", promotion: null, couponRemoved: false, repriced: true });
    const save = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((el) => el.textContent?.startsWith("Save"))!;

    it("ends the stay today and gives back the nights not slept the way they were paid", async () => {
      paid(); slept();
      await render(createElement(LeavingEarlyDialog, { booking: inHouse, properties: [villa], onClose: vi.fn() }));
      expect(document.body.textContent).toContain("2 nights cost ฿10,000 instead of ฿20,000.");
      expect(document.querySelector('[data-testid="paid-bar"]')?.textContent).toBe("Paid ฿20,000Card ฿20,000Goes back ฿10,000 · Card ฿10,000Kept ฿10,000");
      expect(save().disabled).toBe(true);
      await click(button("Unwell"));
      expect(save().textContent).toBe("Save & record refund ฿10,000");
      await click(save());
      expect(mutations.editBooking).toHaveBeenCalledWith(expect.objectContaining({
        checkIn: "2026-10-26", checkOut: "2026-10-28", expectedRevision: 7, expectedPrice: { total: 1000000, currency: "THB" },
        refunds: [expect.objectContaining({ amount: 1000000, method: "card", paymentId: "pay1", reason: "Left early: Unwell" })],
      }));
      expect(mutations.editBooking.mock.calls[0][0]).not.toHaveProperty("priceOverride");
    });

    it("cancels the massages after the new check-out with it, the ones of that day only when ticked", async () => {
      paid(); slept();
      const visit = (id: string, date: string, more: object = {}) => ({ _id: id, serviceName: `Massage ${id}`, therapist: null, start: at(date, "20:00"), status: "booked", paymentStatus: "unpaid", revision: 2, stays: null, price: 100000, currency: "THB", due: 0, onOrder: null, ...more });
      queries.stayAppointments.mockReturnValue({ appointments: [visit("a0", "2026-10-27"), visit("a1", "2026-10-28"), visit("a2", "2026-10-29"), visit("a3", "2026-10-29", { paymentStatus: "paid", stays: "paid" })], spaDue: 0, complete: true });
      await render(createElement(LeavingEarlyDialog, { booking: inHouse, properties: [villa], onClose: vi.fn() }));
      const boxes = [...document.querySelectorAll<HTMLInputElement>('fieldset ul input[type="checkbox"]')];
      expect(boxes.map(({ checked, disabled }) => [checked, disabled])).toEqual([[false, false], [true, false], [false, true]]);
      await click(button("Unwell"));
      await click(save());
      expect(mutations.editBooking.mock.calls[0][0].leavingEarly).toEqual({ reason: "Unwell", visits: [{ appointmentId: "a2", expectedRevision: 2 }] });
      queries.stayAppointments.mockReturnValue({ appointments: [], spaDue: 0, complete: true });
    });

    it("ends a price-range stay at what is kept, without a new yes from the guest", async () => {
      const rangeOffer = { version: "v1", minimum: 500000, maximum: 900000, currency: "THB" };
      const open = async (more: object, leaving: { slept: number | null }) => {
        queries.quoteBookingEdit.mockReturnValue({ subtotal: 0, discountAmount: 0, total: 0, currency: "THB", promotion: null, couponRemoved: false, repriced: false, leaving });
        await render(createElement(LeavingEarlyDialog, { booking: { ...inHouse, rangeOffer, propertyStatus: "archived", ...more } as unknown as BookingDetail, properties: [villa], onClose: vi.fn() }));
      };
      paid();
      await open({ total: 0 }, { slept: null });
      expect(queries.quoteBookingEdit).toHaveBeenLastCalledWith(expect.objectContaining({ leavingEarly: true }));
      expect(document.body.textContent).toContain("Booked at ฿5,000 to ฿9,000 a night, with no final rate yet.");
      expect(document.body.textContent).toContain("This villa is archived. The reason is kept for that too.");
      await click(button("Unwell"));
      await click(button("Give back"));
      expect(save().disabled).toBe(true);
      await type("leaving-refund-amount-0", "8000");
      await click(save());
      expect(mutations.editBooking.mock.calls[0][0]).toMatchObject({ expectedPrice: { total: 1200000 }, leavingEarly: { reason: "Unwell", total: 1200000 }, refunds: [{ amount: 800000, method: "card" }] });
      expect(mutations.editBooking.mock.calls[0][0]).not.toHaveProperty("priceOverride");
      mutations.editBooking.mockClear();
      await act(async () => root.unmount());
      root = createRoot(document.body.appendChild(document.createElement("div")));
      // With a final rate the nights slept have a price, and online money is asked back from Stripe.
      queries.bookingFinancials.mockReturnValue({ ...financials, payments: [{ ...onlinePayment, tender: "card", refundable: 2000000, amount: 2000000 }] });
      await open({ rangeFinal: { rate: 500000, condition: "Pool" } }, { slept: 1000000 });
      expect(document.body.textContent).toContain("2 nights cost ฿10,000 instead of ฿20,000.");
      await click(button("Unwell"));
      expect(save().textContent).toBe("Save & request Stripe refund");
      await click(save());
      expect(mutations.editBooking.mock.calls[0][0]).toMatchObject({ leavingEarly: { total: 1000000 }, refunds: [{ amount: 1000000, method: "stripe" }] });
    });

    it("makes what is kept the price of the stay, so no debt or credit is left behind", async () => {
      paid(); slept();
      await render(createElement(LeavingEarlyDialog, { booking: inHouse, properties: [villa], onClose: vi.fn() }));
      await click(button("Unwell"));
      await type("leaving-refund-amount-0", "4000");
      await click(save());
      expect(mutations.editBooking.mock.calls[0][0]).toMatchObject({ expectedPrice: { total: 1600000 }, priceOverride: { total: 1600000, reason: "Left early: Unwell" }, refunds: [{ amount: 400000 }] });
      mutations.editBooking.mockClear();
      await act(async () => root.unmount());
      root = createRoot(document.body.appendChild(document.createElement("div")));
      await render(createElement(LeavingEarlyDialog, { booking: inHouse, properties: [villa], onClose: vi.fn() }));
      await click(button("Keep the payment"));
      await click(button("Unwell"));
      await click(save());
      expect(mutations.editBooking.mock.calls[0][0]).toMatchObject({ checkOut: "2026-10-28", priceOverride: { total: 2000000 } });
      expect(mutations.editBooking.mock.calls[0][0]).not.toHaveProperty("refunds");
    });
  });

  it("waits for recorded payment history before allowing a cancellation refund", async () => {
    queries.bookingFinancials.mockReturnValue(undefined);
    await render(createElement(CancelStayDialog, { booking: paidFuture, onClose: vi.fn() }));
    await click(button("Record a refund"));
    expect(document.body.textContent).toContain("Loading refundable payments");
    expect(confirm()?.disabled).toBe(true);
  });

  it("F05: the cancellation confirmation names the villa, stay range and nights released", async () => {
    await render(createElement(CancelStayDialog, { booking, onClose: vi.fn() }));
    const summary = document.querySelector('[role="dialog"] p')!.textContent!;
    expect(summary).toContain("Pool Villa");
    expect(summary).toMatch(/20.*→.*22/);
    expect(summary).toContain("Its 2 nights are free to sell again");
  });

  it("F06: a future stay on an archived villa shows the blocker and a villa link instead of reason fields", async () => {
    const cancelled = { ...booking, status: "cancelled", propertyStatus: "archived", reopenVillaBlocker: "archived", checkIn: "2099-01-10", checkOut: "2099-01-12", money: { ...money, net: 0, gross: 0, credit: 0, refundable: 0 } } as BookingDetail;
    await render(createElement(ReopenBookingDialog, { booking: cancelled, onClose: vi.fn() }));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Archived villas can only record stays that started in the past");
    expect(document.querySelector<HTMLAnchorElement>('a[href="/admin/properties/p1"]')?.textContent).toBe("Open Pool Villa");
    expect(document.getElementById("reopen-reason")).toBeNull();
    expect(document.getElementById("reopen-villa")).toBeNull();
    expect(button("Reopen booking")?.disabled).toBe(true);
    expect(mutations.reopenBooking).not.toHaveBeenCalled();
  });

  it("says that a no-show fee stays on its own bill, and nothing of it for another cancelled stay", async () => {
    const cancelled = { ...booking, status: "cancelled", money: { ...money, net: 0, gross: 0, credit: 0, refundable: 0 } } as BookingDetail;
    await render(createElement(ReopenBookingDialog, { booking: cancelled, onClose: vi.fn() }));
    expect(document.body.textContent).not.toContain("no-show fee");
    await render(createElement(ReopenBookingDialog, { booking: { ...cancelled, noShow: true } as BookingDetail, onClose: vi.fn() }));
    expect(document.body.textContent).toContain("A no-show fee stays on its own bill. Discard or refund it in Checkout.");
  });

  it("reopens with a required reason and an archived-villa reason", async () => {
    const cancelled = { ...booking, status: "cancelled", propertyStatus: "archived", money: { ...money, net: 0, gross: 0, credit: 0, refundable: 0 } } as BookingDetail;
    await render(createElement(ReopenBookingDialog, { booking: cancelled, onClose: vi.fn() }));
    expect(button("Reopen booking")?.disabled).toBe(true);
    await type("reopen-reason", "Cancelled by mistake");
    expect(button("Reopen booking")?.disabled).toBe(true);
    await type("reopen-villa", "Recording the real stay");
    await click(button("Pending"));
    await click(button("Reopen booking"));
    expect(mutations.reopenBooking).toHaveBeenCalledWith({
      bookingId: "b1", expectedRevision: 7, confirmed: false, reason: "Cancelled by mistake", notifyGuest: false, archivedVillaReason: "Recording the real stay",
    });
  });
});

describe("booking history", () => {
  it("reads history page by page with labels, amounts and reasons", async () => {
    pages.read.mockReturnValue({
      status: "CanLoadMore", loadMore: pages.loadMore,
      results: [
        { _id: "h2", kind: "refund_recorded", actor: "desk@example.com", recordedAt: NOW, effectiveAt: NOW - 86_400_000, reason: "Left early", before: { amountRefunded: null }, after: { amountRefunded: 850000, amount: 850000, method: "card" } },
        { _id: "h1", kind: "payment_amended", actor: "desk@example.com", recordedAt: NOW, effectiveAt: NOW, reason: "Was a transfer", before: {}, after: { before: { method: "cash" }, after: { method: "transfer" } } },
      ],
    });
    await render(createElement(BookingHistory, { bookingId: "b1" as import("convex/_generated/dataModel").Id<"bookings">, currency: "THB", villaName: () => "Pool Villa" }));
    const text = document.body.textContent ?? "";
    expect(text).toContain("Refund recorded");
    expect(text).toContain("Refunded: — → ฿8,500");
    expect(text).toContain("Method: Card");
    expect(text).toContain("Reason: Left early");
    expect(text).toContain("Effective");
    expect(text).toContain("Method: Cash → Transfer");
    // Records keep the sign-in email; History shows the part before the @.
    expect(text).toContain("· desk");
    expect(text).not.toContain("desk@example.com");
    await click(button("Load earlier history"));
    expect(pages.loadMore).toHaveBeenCalledWith(10);
    expect(pages.read).toHaveBeenCalledWith({ bookingId: "b1" });
  });

  it("shows the Heard from answer picked in New booking and each later change", async () => {
    pages.read.mockReturnValue({
      status: "Exhausted", loadMore: pages.loadMore,
      results: [
        { _id: "h2", kind: "heard_from", actor: "desk@example.com", recordedAt: NOW, effectiveAt: NOW, before: { heardFrom: "phone" }, after: { heardFrom: "walk_in" } },
        { _id: "h1", kind: "created", actor: "desk@example.com", recordedAt: NOW - 60_000, effectiveAt: NOW - 60_000, before: null, after: { checkIn: "2027-01-10", checkOut: "2027-01-12", guests: 2, guestName: "Somchai Prasert", total: 900000, status: "confirmed", paymentStatus: "unpaid", source: "admin", heardFrom: "phone" } },
      ],
    });
    await render(createElement(BookingHistory, { bookingId: "b1" as import("convex/_generated/dataModel").Id<"bookings">, currency: "THB", villaName: () => "Pool Villa" }));
    const entry = (label: string) => [...document.querySelectorAll("ol > li")].find((li) => li.querySelector("p")?.textContent?.startsWith(label));
    const details = (label: string) => [...(entry(label)?.querySelectorAll("ul > li") ?? [])].map((li) => li.textContent);
    expect(details("Heard from changed")).toEqual(["Heard from: Phone → Walk-in"]);
    expect(details("Booking created")).toContain("Heard from: Phone");
  });
});

describe("editing the stay price", () => {

  it("sets a custom price with a reason against the reviewed revision, silent for a past stay unless chosen", async () => {
    mutations.editBooking.mockRejectedValueOnce(new Error("Uncaught Error: These dates are no longer available.\n"));
    const onClose = vi.fn();
    await render(createElement(EditBookingDialog, { booking, properties: [villa], onClose }));
    await click(document.getElementById("eb-custom"));
    await type("eb-custom-total", "15000");
    expect(button("Save changes")?.disabled).toBe(true);
    expect(document.body.textContent).toContain("Add the reason for the custom price.");
    await type("eb-custom-reason", "Negotiated with the owner");
    expect(document.body.textContent).toContain("New total ฿15,000");
    expect((document.getElementById("eb-notify") as HTMLInputElement).checked).toBe(false);
    await click(button("Save changes"));
    expect(alertText()).toContain("These dates are no longer available.");
    expect(onClose).not.toHaveBeenCalled();
    await click(document.getElementById("eb-notify"));
    await click(button("Save changes"));
    expect(mutations.editBooking).toHaveBeenLastCalledWith(expect.objectContaining({
      bookingId: "b1", expectedRevision: 7, checkIn: "2026-10-20", checkOut: "2026-10-22",
      priceOverride: { total: 1500000, reason: "Negotiated with the owner" }, notifyGuest: true,
      expectedPrice: { total: 1500000, currency: "THB" },
    }));
    expect(onClose).toHaveBeenCalled();
  });

  it("shows no call link for a guest without a phone, and saves the stay when the phone is left empty", async () => {
    const none = { ...booking, guestPhone: "" } as BookingDetail;
    queries.getForAdmin.mockReturnValue(none);
    await render(createElement(BookingSheet, { bookingId: none._id, properties: [], onClose: vi.fn() }));
    expect(document.querySelector('a[href^="tel:"]')).toBeNull();
    expect(document.querySelector('a[href^="mailto:"]')).not.toBeNull();
    await render(createElement(EditBookingDialog, { booking, properties: [villa], onClose: vi.fn() }));
    expect(document.querySelector('label[for="eb-phone"]')?.textContent).toBe("Phone (optional)");
    await type("eb-phone", "");
    await click(button("Save changes"));
    expect(mutations.editBooking).toHaveBeenLastCalledWith(expect.objectContaining({ guestPhone: "" }));
  });

  it("says when the guest's contact isn't shown, and saves the stay without sending an empty one as a change", async () => {
    const hidden = { ...booking, guestPhone: "", guestEmail: undefined, contactHidden: true, notifyByDefault: true } as BookingDetail;
    queries.getForAdmin.mockReturnValue(hidden);
    await render(createElement(BookingSheet, { bookingId: hidden._id, properties: [], onClose: vi.fn() }));
    expect(document.body.textContent).toContain("You can’t see this guest’s phone, email or notes.");
    expect(document.querySelector('a[href^="tel:"], a[href^="mailto:"], textarea')).toBeNull();
    await render(createElement(EditBookingDialog, { booking: hidden, properties: [villa], onClose: vi.fn() }));
    expect(document.body.textContent).toContain("You can’t see this guest’s phone, email or notes. Saving keeps them.");
    expect([...document.querySelectorAll('input[type="tel"], input[type="email"]')]).toEqual([]);
    await click(document.getElementById("eb-custom"));
    await type("eb-custom-total", "15000");
    await type("eb-custom-reason", "Agreed at the desk");
    expect(document.body.textContent).toContain("Sent only if an email is on file. You can’t see it.");
    await click(button("Save changes"));
    const saved = mutations.editBooking.mock.lastCall![0];
    expect(saved).toMatchObject({ bookingId: "b1", guestName: "Mia", guestPhone: "" });
    expect(saved.guestEmail || undefined).toBeUndefined();
  });

  it("keeps a waived provider refund fully paid while displaying the net money held", async () => {
    const refunded = { ...booking, total: 1700000, amountPaid: 1700000, amountRefunded: 500000, providerRefundWaived: 500000 };
    queries.quoteBookingEdit.mockReturnValue({ subtotal: 2000000, discountAmount: 300000, total: 1700000, currency: "THB", promotion: null, couponRemoved: false, repriced: false });
    await render(createElement(EditBookingDialog, { booking: refunded, properties: [villa], onClose: vi.fn() }));
    expect(document.body.textContent).toContain("Guest paid ฿12,000. Fully paid.");
    expect(document.body.textContent).not.toContain("Balance due");
  });

  it("previews the credit for a deposit-only stay when the price drops below it", async () => {
    const deposit = { ...booking, total: 1700000, paymentStatus: "pending", amountPaid: 400000, amountRefunded: 0 } as BookingDetail;
    queries.quoteBookingEdit.mockReturnValue({ subtotal: 300000, discountAmount: 0, total: 300000, currency: "THB", promotion: null, couponRemoved: false, repriced: true });
    await render(createElement(EditBookingDialog, { booking: deposit, properties: [villa], onClose: vi.fn() }));
    expect(document.body.textContent).toContain("Guest paid ฿4,000.");
    expect(document.body.textContent).toContain("Credit ฿1,000");
  });

  it("returns a custom price to the villa rate explicitly", async () => {
    queries.quoteBookingEdit.mockReturnValue({ subtotal: 2000000, discountAmount: 300000, total: 1700000, currency: "THB", promotion: null, couponRemoved: false, repriced: true });
    const custom = { ...booking, priceOverride: { total: 1500000, quotedTotal: 1700000, reason: "Deal", by: "a", at: 0 }, total: 1500000 } as BookingDetail;
    await render(createElement(EditBookingDialog, { booking: custom, properties: [villa], onClose: vi.fn() }));
    await click(document.getElementById("eb-custom"));
    expect(document.body.textContent).toContain("Saving returns this stay to the villa rate.");
    expect(document.body.textContent).toContain("New total ฿17,000");
    await click(button("Save changes"));
    expect(mutations.editBooking).toHaveBeenCalledWith(expect.objectContaining({ priceOverride: null, expectedRevision: 7, expectedPrice: { total: 1700000, currency: "THB" } }));
    expect(queries.quoteBookingEdit).toHaveBeenLastCalledWith(expect.objectContaining({ bookingId: "b1", propertySlug: "pool-villa", clearPriceOverride: true }));
  });

  it("shows the server's quote for a coupon stay and waits for it before saving", async () => {
    const promoted = { ...booking, total: 720000, amountPaid: 720000, promotion: { code: "DCNT-F1-20", couponVersion: 1, discount: 180000 } } as unknown as BookingDetail;
    queries.quoteBookingEdit.mockReturnValue(undefined);
    await render(createElement(EditBookingDialog, { booking: promoted, properties: [villa], onClose: vi.fn() }));
    expect(document.body.textContent).toContain("Checking the price…");
    expect(button("Save changes")?.disabled).toBe(true);

    queries.quoteBookingEdit.mockReturnValue({
      subtotal: 1350000, discountAmount: 270000, total: 1080000, currency: "THB",
      promotion: { code: "DCNT-F1-20", couponVersion: 1, discount: 270000 }, couponRemoved: false, repriced: true,
    });
    await type("eb-guests", "3");
    const text = document.body.textContent ?? "";
    expect(text).toContain("New total ฿10,800");
    expect(text).toContain("Repriced with DCNT-F1-20 (v1)");
    expect(text).toContain("Balance due ฿3,600");
    expect(queries.quoteBookingEdit).toHaveBeenLastCalledWith({ bookingId: "b1", propertySlug: "pool-villa", checkIn: "2026-10-20", checkOut: "2026-10-22", guests: 3 });

    queries.quoteBookingEdit.mockReturnValue({ subtotal: 1350000, discountAmount: 202500, total: 1147500, currency: "THB", promotion: null, couponRemoved: true, repriced: true });
    await type("eb-guests", "2");
    expect(document.body.textContent).toContain("Coupon DCNT-F1-20 no longer applies — direct rate");

    queries.quoteBookingEdit.mockReturnValue({ subtotal: 900000, discountAmount: 180000, total: 720000, currency: "THB", promotion: null, couponRemoved: false, repriced: false });
    await type("eb-guests", "1");
    expect(document.body.textContent).toContain("Price unchanged: ฿7,200");
    expect(button("Save changes")?.disabled).toBe(false);
    // A guest-only change confirms the stored total it showed.
    await click(button("Save changes"));
    expect(mutations.editBooking).toHaveBeenLastCalledWith(expect.objectContaining({ guests: 1, expectedPrice: { total: 720000, currency: "THB" } }));
  });

  it("saves the quoted total it showed and keeps the form open with the server's retry message when the price moved", async () => {
    const onClose = vi.fn();
    queries.quoteBookingEdit.mockReturnValue({ subtotal: 3000000, discountAmount: 450000, total: 2550000, currency: "THB", promotion: null, couponRemoved: false, repriced: true });
    mutations.editBooking.mockRejectedValueOnce(new Error("The price changed to THB 26,000 since you reviewed THB 25,500. Check the new price and save again."));
    await render(createElement(EditBookingDialog, { booking, properties: [villa], onClose }));
    await type("eb-guests", "3");
    expect(document.body.textContent).toContain("New total ฿25,500");
    await click(button("Save changes"));
    expect(mutations.editBooking).toHaveBeenLastCalledWith(expect.objectContaining({ guests: 3, expectedPrice: { total: 2550000, currency: "THB" } }));
    expect(alertText()).toContain("Check the new price and save again.");
    expect(onClose).not.toHaveBeenCalled();
    queries.quoteBookingEdit.mockReturnValue({ subtotal: 3000000, discountAmount: 400000, total: 2600000, currency: "THB", promotion: null, couponRemoved: false, repriced: true });
    await render(createElement(EditBookingDialog, { booking, properties: [villa], onClose }));
    expect(document.body.textContent).toContain("New total ฿26,000");
    await click(button("Save changes"));
    expect(mutations.editBooking).toHaveBeenLastCalledWith(expect.objectContaining({ expectedPrice: { total: 2600000, currency: "THB" } }));
    expect(onClose).toHaveBeenCalled();
  });
});


describe("calendar booking action intent", () => {
  const owing: BookingDetail = { ...booking, status: "confirmed", paymentStatus: "pending", amountPaid: 0,
    villaDue: 1700000, money: { ...money, gross: 0, net: 0, credit: 0, refundable: 0, owed: 1700000 } };

  it("Take payment puts a discarded note back first, so checkout asks about a note typed while it opens", async () => {
    queries.getForAdmin.mockReturnValue(owing);
    queries.bookingFinancials.mockReturnValue({ ...financials, money: owing.money, payments: [] });
    let opened!: (value: unknown) => void;
    mutations.openStayCheckout.mockImplementation(() => new Promise((resolve) => { opened = resolve; }));
    await render(createElement(BookingSheet, { bookingId: owing._id, properties: [], onClose: vi.fn() }));
    const notes = () => document.getElementById("booking-notes") as HTMLTextAreaElement;
    await type("booking-notes", "Late checkout");
    await click(button("Take payment"));
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("Discard unsaved changes?");
    expect(mutations.openStayCheckout).not.toHaveBeenCalled();
    await click(button("Discard"));
    expect(notes().value).toBe("");
    expect(mutations.openStayCheckout).toHaveBeenCalledOnce();
    await type("booking-notes", "Towels at 3");
    await act(async () => opened({ orderId: "order1", skipped: [] }));
    // No bypass: the leave guard asks about the new note before checkout replaces the page.
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/admin/checkout?order=order1", { onlyWhileOn: "/admin/hotel" });
    expect(notes().value).toBe("Towels at 3");
  });

  it("Take payment's Discard puts back the note as saved when staff answer, so checkout doesn't ask again", async () => {
    queries.getForAdmin.mockReturnValue(owing);
    queries.bookingFinancials.mockReturnValue({ ...financials, money: owing.money, payments: [] });
    mutations.openStayCheckout.mockResolvedValue({ orderId: "order1", skipped: [] });
    const props = { bookingId: owing._id, properties: [], onClose: vi.fn() };
    await render(createElement(BookingSheet, props));
    await type("booking-notes", "Late checkout");
    await click(button("Take payment"));
    // A colleague saves a note while the question is open.
    queries.getForAdmin.mockReturnValue({ ...owing, adminNotes: "Gate code 4411", revision: 8 });
    await render(createElement(BookingSheet, props));
    await click(button("Discard"));
    expect((document.getElementById("booking-notes") as HTMLTextAreaElement).value).toBe("Gate code 4411");
    // Nothing typed is left, so checkout opens without a second question.
    expect(hasDirtyUnsavedGuard()).toBe(false);
    expect(navigation.push).toHaveBeenCalledExactlyOnceWith("/admin/checkout?order=order1", { onlyWhileOn: "/admin/hotel" });
  });

  it("waits for loaded money, opens the existing fixed-amount payment review once, and returns to details", async () => {
    queries.getForAdmin.mockReturnValue(owing);
    queries.bookingFinancials.mockReturnValue(undefined);
    const props = { bookingId: owing._id, properties: [], initialAction: "pay" as const, onClose: vi.fn() };
    await render(createElement(BookingSheet, props));
    expect(button("Record ฿17,000")).toBeUndefined();
    queries.bookingFinancials.mockReturnValue({ ...financials, money: owing.money, payments: [] });
    await render(createElement(BookingSheet, props));
    expect(button("Record ฿17,000")).toBeDefined();
    expect(document.body.textContent).toContain("Record ฿17,000 the guest already paid.");
    const paymentDialog = button("Record ฿17,000")!.closest('[role="dialog"]')!;
    await click([...paymentDialog.querySelectorAll("button")].find(b => b.textContent?.trim() === "Close"));
    expect(button("Record ฿17,000")).toBeUndefined();
    await render(createElement(BookingSheet, props));
    expect(button("Record ฿17,000")).toBeUndefined();
    await click(button("Record external payment…"));
    await click(button("Record ฿17,000"));
    expect(mutations.recordPayment).toHaveBeenCalledWith(expect.objectContaining({ expectedAmount: 1700000, expectedRevision: 7 }));
  });

  it.each(["pay", "cancel"] as const)("consumes a blocked %s shortcut without opening later when Stripe finishes", async (initialAction) => {
    queries.getForAdmin.mockReturnValue({ ...owing, checkoutLive: true });
    queries.bookingFinancials.mockReturnValue({ ...financials, money: owing.money, payments: [] });
    const props = { bookingId: owing._id, properties: [], initialAction, onClose: vi.fn() };
    await render(createElement(BookingSheet, props));
    expect(button("Record ฿17,000")).toBeUndefined();
    expect(document.getElementById("cancel-reason")).toBeNull();
    expect((await menuItem("Cancel stay"))?.hasAttribute("data-disabled")).toBe(true);
    queries.getForAdmin.mockReturnValue(owing);
    await render(createElement(BookingSheet, props));
    expect(button("Record ฿17,000")).toBeUndefined();
    expect(document.getElementById("cancel-reason")).toBeNull();
  });

  it("does not revive a Stripe-blocked payment intent while its money query is loading", async () => {
    queries.getForAdmin.mockReturnValue({ ...owing, checkoutLive: true });
    queries.bookingFinancials.mockReturnValue(undefined);
    const props = { bookingId: owing._id, properties: [], initialAction: "pay" as const, onClose: vi.fn() };
    await render(createElement(BookingSheet, props));
    queries.getForAdmin.mockReturnValue(owing);
    queries.bookingFinancials.mockReturnValue({ ...financials, money: owing.money, payments: [] });
    await render(createElement(BookingSheet, props));
    expect(button("Record ฿17,000")).toBeUndefined();
    expect(button("Record external payment…")).toBeDefined();
  });

  it("opens paid cancellation directly and keeps the booking sheet after backing out", async () => {
    const paid = { ...booking, status: "confirmed" } as BookingDetail;
    queries.getForAdmin.mockReturnValue(paid);
    const props = { bookingId: paid._id, properties: [], initialAction: "cancel" as const, onClose: vi.fn() };
    await render(createElement(BookingSheet, props));
    expect(document.getElementById("cancel-reason")).not.toBeNull();
    await click(button("Keep stay"));
    expect(document.getElementById("cancel-reason")).toBeNull();
    expect(document.body.textContent).toContain("Mia");
    await render(createElement(BookingSheet, props));
    expect(document.getElementById("cancel-reason")).toBeNull();
    expect(mutations.cancelStay).not.toHaveBeenCalled();
    await click(await menuItem("Cancel stay"));
    expect(document.getElementById("cancel-reason")).not.toBeNull();
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(document.getElementById("cancel-reason")).toBeNull();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("opens Record payment and a paid cancellation in their own dialogs, and disables both during live checkout", async () => {
    const onAction = vi.fn();
    const props = { target: { booking: owing as unknown as ComponentProps<typeof BookingQuickActions>["target"]["booking"], rect: { left: 0, top: 0, width: 10, height: 10 } }, villaName: "Pool Villa", onClose: vi.fn(), onOpenDetails: vi.fn(), onAction, onNotice: vi.fn() };
    queries.getForAdmin.mockReturnValue(owing);
    await render(createElement(BookingQuickActions, props));
    // The popover keeps Take payment · Book spa · Details; the rest sit in ⋯.
    expect(button("Record payment")).toBeUndefined();
    expect(button("Record external payment…")).toBeUndefined();
    expect(button("Cancel stay")).toBeUndefined();
    await click(await stayItem("Record payment…"));
    expect(onAction).toHaveBeenLastCalledWith({ kind: "pay", booking: owing });
    const paid = { ...owing, money: { ...owing.money, net: 100000 } };
    queries.getForAdmin.mockReturnValue(paid);
    await render(createElement(BookingQuickActions, props));
    await click(await stayItem("Cancel stay"));
    expect(onAction).toHaveBeenLastCalledWith({ kind: "cancel", booking: paid });
    expect(props.onOpenDetails).not.toHaveBeenCalled();
    queries.getForAdmin.mockReturnValue({ ...owing, checkoutLive: true });
    await render(createElement(BookingQuickActions, props));
    expect((await stayItem("Record payment…"))?.hasAttribute("data-disabled")).toBe(true);
    expect((await stayItem("Cancel stay"))?.hasAttribute("data-disabled")).toBe(true);
  });
});


describe("one canonical stay-money summary", () => {
  it.each([
    ["confirmed", { net: 1300000, owed: 400000, credit: 0, refunded: 0 }, "Balance due", "฿4,000"],
    ["confirmed", { net: 2550000, owed: 0, credit: 850000, refunded: 0 }, "Credit", "฿8,500"],
    ["cancelled", { net: 300000, owed: 1400000, credit: 0, refunded: 100000 }, "Kept", "฿3,000"],
    ["cancelled", { net: 0, owed: 1700000, credit: 0, refunded: 1700000 }, "Settled", "฿0"],
    ["confirmed", { net: 0, owed: 1700000, credit: 0, refunded: 1700000 }, "Balance due", "฿17,000"],
  ] as const)("keeps the %s outcome visible without opening payment history", async (status, amounts, outcome, value) => {
    const current = { ...booking, status, villaDue: status === "cancelled" ? 0 : amounts.owed, money: { ...money, ...amounts } } as BookingDetail;
    queries.getForAdmin.mockReturnValue(current);
    queries.bookingFinancials.mockReturnValue({ ...financials, money: current.money });
    await render(createElement(BookingSheet, { bookingId: current._id, properties: [], onClose: vi.fn() }));
    expect(document.querySelectorAll("#booking-payments")).toHaveLength(1);
    expect(moneyBlock()).toEqual({ label: outcome, amount: value });
    // One closed History holds payments, price and changes.
    const sections = [...document.querySelectorAll("summary")].map((summary) => summary.textContent);
    expect(sections).toEqual(["History"]);
    const history = document.querySelector("summary")!.closest("details")!;
    expect(history.open).toBe(false);
    if (amounts.refunded) {
      const refundLine = [...document.querySelectorAll("p")].find(p => p.textContent === `Refunded ฿${(amounts.refunded / 100).toLocaleString("en-US")}`)!;
      expect(refundLine).toBeDefined();
      expect(refundLine.closest("details")).toBeNull();
    }
  });

  it("keeps explicit refunded amounts visible beside the summary", async () => {
    const current = { ...booking, money: { ...money, refunded: 100000 } } as BookingDetail;
    queries.bookingFinancials.mockReturnValue({ ...financials, money: current.money });
    await render(createElement(BookingFinancials, { booking: current }));
    const line = [...document.querySelectorAll("p")].find(p => p.textContent === "Refunded ฿1,000");
    expect(line).toBeDefined();
    expect(line!.closest("details")).toBeNull();
    expect(button("Record refund")?.closest("details")).toBeNull();
  });});

for (const kind of ["pay", "refund", "amend", "cancelEntry", "cancelUnrecorded", "linkStripe"] as const) {
  it(`guards the stay ${kind} draft and closes a successful record without prompting`, async () => {
    const owing = { ...booking, villaDue: 400000, money: { ...money, credit: 0, refundable: 0, owed: 400000, net: 1300000 }, confirmationEmailed: false } as BookingDetail;
    if (kind === "pay") queries.bookingFinancials.mockReturnValue({ ...financials, money: owing.money });
    if (kind === "cancelUnrecorded") queries.bookingFinancials.mockReturnValue({ ...financials, payments: [{ ...cashPayment, method: "unrecorded" }] });
    if (kind === "linkStripe") queries.bookingFinancials.mockReturnValue({ ...financials, refunds: [{ _id: "refund1", amount: 50000, currency: "THB", method: "stripe", reason: "Returned online", effectiveAt: NOW, recordedBy: "desk@example.com", order: null }] });
    await render(createElement(BookingFinancials, { booking: kind === "pay" ? owing : booking }));
    const open = kind === "pay" ? "Record external payment…" : kind === "refund" ? "Record refund" : kind === "amend" ? "Correct…" : kind === "linkStripe" ? "Link Stripe refund evidence" : "Entered by mistake…";
    await click(button(open));
    await click(button("Close"));
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await click(button(open));
    if (kind === "pay") await type("pay-note", "Transfer slip");
    else if (kind === "refund") { await type("refund-reason", "Returned to guest"); await type("refund-amount", "250"); }
    else if (kind === "amend") { await type("amend-reason", "Wrong tender"); await click(button("Card")); }
    else if (kind === "linkStripe") { await type("stripe-charge-id", "ch_test123"); await type("stripe-refund-id", "re_test123"); }
    else await type("cancel-entry-reason", "Wrong booking");
    await click(button("Close"));
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("Discard unsaved changes?");
    await click(button("Keep editing"));
    const confirm = kind === "pay" ? "Record ฿4,000" : kind === "refund" ? "Record refund ฿250" : kind === "amend" ? "Save correction" : kind === "linkStripe" ? "Link refund" : "Void ฿25,500";
    await click(button(confirm));
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const mutation = kind === "pay" ? mutations.recordPayment : kind === "refund" ? mutations.recordRefund : kind === "amend" ? mutations.amendPayment : kind === "linkStripe" ? mutations.linkRecordedStripeRefund : mutations.cancelPayment;
    expect(mutation).toHaveBeenCalledOnce();
  });
}

it.each(["method", "time", "note", "notify"] as const)("tracks and clears an external-payment %s edit against its opening value", async field => {
  const onClose = vi.fn();
  await render(createElement(RecordPaymentDialog, { booking: { ...booking, confirmationEmailed: false }, owed: 400000, onClose }));
  if (field === "method") await click(button("Card"));
  if (field === "time") { await click(button("Change")); await type("pay-when-time", "08:30"); }
  if (field === "note") await type("pay-note", " ");
  if (field === "notify") await click(document.getElementById("pay-notify"));
  await click(button("Close"));
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("Discard unsaved changes?");
  await click(button("Keep editing"));
  expect(onClose).not.toHaveBeenCalled();
  if (field === "method") await click(button("Cash"));
  if (field === "time") await type("pay-when-time", "10:00");
  if (field === "note") await type("pay-note", "");
  if (field === "notify") await click(document.getElementById("pay-notify"));
  await click(button("Close"));
  expect(onClose).toHaveBeenCalledOnce();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});

it.each([false, true])("closes an untouched stay price draft without treating satang as edited baht (custom: %s)", async custom => {
  const original = { ...booking, ...(custom ? { priceOverride: { total: 1600000, quotedTotal: 1700000, reason: "Reviewed price", by: "desk@example.com", at: NOW } } : {}) } as BookingDetail;
  const onClose = vi.fn();
  const villa = { _id: booking.propertyId, slug: "pool-villa", name: "Pool Villa", status: "active" as const, maxGuests: 6, pricePerNight: 1000000, currency: "THB", directDiscountPercent: 1500 };
  await render(createElement(EditBookingDialog, { booking: original, properties: [villa], onClose }));
  await click(button("Close"));
  expect(onClose).toHaveBeenCalledOnce();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(mutations.editBooking).not.toHaveBeenCalled();
});

it("renders attendance controls on a confirmed booking", async () => {
  queries.getForAdmin.mockReturnValue({ ...booking, status: "confirmed" });
  await render(createElement(BookingSheet, { bookingId: booking._id, properties: [], onClose: vi.fn() }));
  expect(document.body.textContent).toContain("attendance unrecorded");
  expect(button("Record check-in")).toBeDefined();
  expect(button("Record check-out")).toBeDefined();
});

describe("a stay that changes or leaves", () => {
  const today = "2026-10-28";
  const villa = { _id: "p1" as BookingDetail["propertyId"], slug: "pool-villa", name: "Pool Villa", status: "active" as const, maxGuests: 6, pricePerNight: 1500000, currency: "THB", directDiscountPercent: 0 };
  const paidMoney = { ...money, gross: 1700000, net: 1700000, credit: 0, refundable: 0 };
  const staying = { ...booking, status: "confirmed", stayStatus: "checked_in", checkIn: "2026-10-26", checkOut: today, money: paidMoney } as BookingDetail;
  const open = (stay: BookingDetail) => {
    queries.getForAdmin.mockReturnValue(stay);
    queries.bookingFinancials.mockReturnValue({ ...financials, money: stay.money, payments: [] });
    return render(createElement(BookingSheet, { bookingId: stay._id, properties: [villa], onClose: vi.fn() }));
  };
  const filled = () => [...document.querySelectorAll("button")].filter((one) => one.className.split(" ").includes("bg-primary")).map((one) => one.textContent);

  it("has one filled button: Take payment while money is due, else what the day asks for", async () => {
    const due = { ...staying, villaDue: 50000, spaDue: 0, spaApart: 0, money: { ...paidMoney, owed: 50000 } } as BookingDetail;
    await open(due);
    expect(filled()).toEqual(["Take payment"]);
    await open(staying);
    expect(filled()).toEqual(["Record check-out"]);
    await open({ ...staying, stayStatus: undefined, checkIn: today, checkOut: "2026-10-30" } as BookingDetail);
    expect(filled()).toEqual(["Record check-in"]);
    // In the middle of their nights, or before them, nothing asks.
    await open({ ...staying, checkOut: "2026-10-30" } as BookingDetail);
    expect(filled()).toEqual([]);
    await open({ ...staying, stayStatus: undefined, checkIn: "2026-10-30", checkOut: "2026-11-02" } as BookingDetail);
    expect(filled()).toEqual([]);
  });

  const totalBox = () => document.querySelector('[data-testid="edit-booking-fields"]')?.textContent ?? "";

  it("takes a check-in tapped by mistake back, with a reason", async () => {
    await open(staying);
    await click(button("Not checked in after all"));
    expect(mutations.recordStayStatus).not.toHaveBeenCalled();
    await click(button("Tapped on the wrong stay"));
    await click(button("Take the check-in back"));
    expect(mutations.recordStayStatus).toHaveBeenCalledExactlyOnceWith({ bookingId: "b1", expectedRevision: 7, status: "not_checked_in", reason: "Tapped on the wrong stay" });
    await open({ ...staying, stayStatus: undefined } as BookingDetail);
    expect(document.body.textContent).not.toContain("Not checked in after all");
  });

  it("records an on-time, paid check-out in one press, and asks why only when the server would", async () => {
    await open(staying);
    expect(document.body.textContent).not.toContain("Reason for early");
    await click(button("Record check-out"));
    expect(mutations.recordStayStatus).toHaveBeenCalledExactlyOnceWith({ bookingId: "b1", expectedRevision: 7, status: "checked_out" });

    await open({ ...staying, checkOut: "2026-10-30" } as BookingDetail);
    await click(button("Record check-out"));
    expect(mutations.recordStayStatus).toHaveBeenCalledOnce();
    await click(button("Leaves early"));
    const dialog = document.querySelector('[role="dialog"] form')!;
    await act(async () => (dialog as HTMLFormElement).requestSubmit());
    expect(mutations.recordStayStatus).toHaveBeenLastCalledWith(expect.objectContaining({ status: "checked_out", reason: "Leaves early" }));
  });

  it("says what is still due, spa included, before a check-out; payment first, or out with a reason", async () => {
    mutations.openStayCheckout.mockResolvedValue({ orderId: "order1", skipped: [] });
    await open({ ...staying, villaDue: 2700000, spaDue: 240000, money: { ...paidMoney, net: 0, gross: 0, owed: 2700000 } } as BookingDetail);
    expect(moneyBlock()).toEqual({ label: "Balance due", amount: "฿29,400" });
    await click(button("Record check-out"));
    expect(mutations.recordStayStatus).not.toHaveBeenCalled();
    const dialog = [...document.querySelectorAll('[role="dialog"]')].at(-1)!;
    expect(dialog.querySelector("h2")?.textContent).toBe("฿29,400 still due");
    expect(dialog.textContent).toContain("Stay ฿27,000 · Spa ฿2,400");
    const inDialog = (text: string) => [...dialog.querySelectorAll("button")].find((el) => el.textContent?.trim() === text)!;
    expect(inDialog("Check out anyway").disabled).toBe(true);
    await click(inDialog("Take payment"));
    expect(mutations.openStayCheckout).toHaveBeenCalledExactlyOnceWith({ bookingId: "b1" });
    await click(inDialog("Their company pays"));
    await click(inDialog("Check out anyway"));
    expect(mutations.recordStayStatus).toHaveBeenCalledExactlyOnceWith({ bookingId: "b1", expectedRevision: 7, status: "checked_out", reason: "Their company pays" });
  });

  it("asks whether a visit still booked was done before a check-out, never its price, and nothing about a later one", async () => {
    const visit = { _id: "a1", serviceName: "Thai Massage", start: at("2026-10-27", "15:00"), revision: 3 }, later = { ...visit, _id: "a2", serviceName: "Facial", start: at(today, "16:00") };
    const asked = { ...staying, spaDue: 90000, spaBooked: 90000, unmarked: [visit, later] } as BookingDetail;
    await open(asked);
    await click(button("Record check-out"));
    expect(mutations.recordStayStatus).not.toHaveBeenCalled();
    const dialog = () => [...document.querySelectorAll('[role="dialog"]')].at(-1)!;
    expect(dialog().textContent).toContain("Thai Massage 27 Oct: done or no-show?");
    expect(dialog().textContent).not.toMatch(/Facial|฿/);
    await click(button("No-show"));
    expect(mutations.updateAppointmentStatus).toHaveBeenCalledExactlyOnceWith({ appointmentId: "a1", status: "no_show", expectedRevision: 3 });
    await open({ ...asked, unmarked: [later] } as BookingDetail);
    await click([...dialog().querySelectorAll("button")].find((el) => el.textContent === "Record check-out"));
    expect(mutations.recordStayStatus).toHaveBeenCalledExactlyOnceWith({ bookingId: "b1", expectedRevision: 7, status: "checked_out" });
  });

  it("asks what is due once a visit is marked done, and leaves what is paid on the appointment off Take payment", async () => {
    await open({ ...staying, spaDue: 70000, spaApart: 70000 } as BookingDetail);
    expect(moneyBlock()).toEqual({ label: "Balance due", amount: "฿700" });
    expect(document.body.textContent).toContain("฿700 of it is paid on the appointment");
    expect(button("Take payment")).toBeUndefined();
    await click(button("Record check-out"));
    const dialog = [...document.querySelectorAll('[role="dialog"]')].at(-1)!;
    expect(dialog.querySelector("h2")?.textContent).toBe("฿700 still due");
    expect(dialog.textContent).not.toContain("Take payment");
  });

  it("names on Take payment, on the stay and at check-out, a visit still booked that the bill asks for", async () => {
    const later = { serviceName: "Thai Massage", start: at("2026-10-29", "15:00"), due: 90000, counted: false }, now = { ...later, serviceName: "Facial", start: at(today, "16:00"), due: 70000, counted: true };
    await open({ ...staying, villaDue: 400000, spaDue: 70000, spaBooked: 70000, stillBooked: [now, later], money: { ...paidMoney, owed: 400000 } } as unknown as BookingDetail);
    expect(moneyBlock()).toEqual({ label: "Balance due", amount: "฿4,700" });
    expect(button("Take payment ฿5,600")).toBeDefined();
    expect(document.body.textContent).toContain("฿900 of it: Thai Massage 29 Oct, still booked.");
    await click(button("Record check-out"));
    const dialog = [...document.querySelectorAll('[role="dialog"]')].at(-1)!;
    expect(dialog.querySelector("h2")?.textContent).toBe("฿4,000 still due");
    expect(dialog.textContent).toContain("Take payment ฿5,600");
    expect(dialog.textContent).toContain("฿1,600 of it: Facial 28 Oct, Thai Massage 29 Oct, still booked.");
  });

  it("offers the check-out on the paid receipt of a guest who is leaving, and nothing for one who isn't", async () => {
    queries.getForAdmin.mockReturnValue(staying);
    await render(createElement(ReceiptCheckOut, { bookingId: staying._id }));
    await click(button("Record check-out"));
    expect(mutations.recordStayStatus).toHaveBeenCalledExactlyOnceWith({ bookingId: "b1", expectedRevision: 7, status: "checked_out" });
    expect(document.body.textContent).toContain("Mia: Check-out recorded.");
    await render(null);
    queries.getForAdmin.mockReturnValue({ ...staying, stayStatus: undefined, checkOut: "2026-11-02" });
    await render(createElement(ReceiptCheckOut, { bookingId: staying._id }));
    expect(button("Record check-out")).toBeUndefined();
  });

  it("follows a colleague's note until typing starts, then shows both and never saves over theirs", async () => {
    const notes = () => document.getElementById("booking-notes") as HTMLTextAreaElement;
    await open({ ...staying, adminNotes: "Late arrival" } as BookingDetail);
    await open({ ...staying, adminNotes: "Allergic to nuts", revision: 8 } as BookingDetail);
    expect(notes().value).toBe("Allergic to nuts");
    await type("booking-notes", "Extra towels");
    // Another change that leaves the note alone is no clash.
    await open({ ...staying, adminNotes: "Allergic to nuts", revision: 9 } as BookingDetail);
    expect(document.body.textContent).not.toContain("Note changed just now");
    await open({ ...staying, adminNotes: "Allergic to nuts and eggs", revision: 10 } as BookingDetail);
    expect(alertText()).toContain("Note changed just now");
    expect(alertText()).toContain("Allergic to nuts and eggs");
    expect(notes().value).toBe("Extra towels");
    expect(button("Save notes")).toBeUndefined();
    await click(button("Keep both"));
    expect(notes().value).toBe("Allergic to nuts and eggs\nExtra towels");
    await click(button("Save notes"));
    expect(mutations.updateNotes).toHaveBeenCalledExactlyOnceWith({ bookingId: "b1", notes: "Allergic to nuts and eggs\nExtra towels", expectedRevision: 10 });
  });

  it("asks what one more night costs on a custom price, the agreed nightly price filled in", async () => {
    const agreed = { ...staying, nights: 3, checkIn: "2026-10-25", total: 4200000, priceOverride: { total: 4200000, quotedTotal: 4500000, reason: "Long stay", by: "desk@example.com", at: NOW }, money: { ...paidMoney, total: 4200000 } } as BookingDetail;
    queries.quoteBookingEdit.mockReturnValue({ subtotal: 6000000, discountAmount: 0, total: 6000000, currency: "THB", promotion: null, couponRemoved: false, repriced: true });
    await open(agreed);
    await click(button("+1 night"));
    const amount = () => document.querySelector('input[aria-label="Add 1 night (THB)"]') as HTMLInputElement;
    expect(document.body.textContent).toContain("What does the extra night cost?");
    expect(amount().value).toBe("14000");
    expect(totalBox()).toContain("New total ฿56,000 (was ฿42,000, +฿14,000)");
    const choices = [...document.querySelectorAll('input[name="custom-nights"]')] as HTMLInputElement[];
    expect(choices.map((choice) => choice.checked)).toEqual([true, false]);
    await click(choices[1]);
    expect(totalBox()).toContain("Price unchanged: ฿42,000");
    await click(choices[0]);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(amount(), "10000");
      amount().dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(totalBox()).toContain("New total ฿52,000");
    await click(button("Save changes"));
    expect(mutations.editBooking).toHaveBeenCalledWith(expect.objectContaining({ checkOut: "2026-10-29", priceOverride: { total: 5200000, reason: "Long stay" }, expectedPrice: { total: 5200000, currency: "THB" } }));
  });

  it("starts a custom price at what the new nights cost, never at the old total", async () => {
    queries.quoteBookingEdit.mockReturnValue(undefined);
    await open(staying);
    await click(button("+1 night"));
    await click(document.getElementById("eb-custom"));
    await type("eb-custom-reason", "Long stay");
    expect((button("Save changes") as HTMLButtonElement).disabled).toBe(true);
    queries.quoteBookingEdit.mockReturnValue({ subtotal: 3050000, discountAmount: 0, total: 3050000, currency: "THB", promotion: null, couponRemoved: false, repriced: true });
    await open(staying);
    expect((document.getElementById("eb-custom-total") as HTMLInputElement).value).toBe("30500");
    expect((button("Save changes") as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows which nights keep their price and what the rate is now", async () => {
    queries.quoteBookingEdit.mockReturnValue({ subtotal: 3050000, discountAmount: 0, total: 3050000, currency: "THB", promotion: null, couponRemoved: false, repriced: true,
      nights: { groups: [{ nights: 2, total: 1700000, added: false }, { nights: 1, total: 1350000, added: true }], rateNow: 1350000 } });
    await open(staying);
    await click(button("+1 night"));
    expect(document.body.textContent).not.toContain("What does the extra night cost?");
    const strip = document.querySelector('[data-testid="stay-night-prices"]')!;
    expect(strip.firstElementChild?.childElementCount).toBe(3);
    expect(strip.textContent).toContain("2 booked nights at ฿8,500");
    expect(strip.textContent).toContain("1 new night at ฿13,500");
    expect(strip.textContent).toContain("The rate is now ฿13,500 a night.");
  });

  it("shows the whole sum under the final nightly rate before it is saved", async () => {
    const offer = { dueNow: 600000, minimum: 900000, maximum: 1200000, minimumTotal: 2430000, maximumTotal: 3240000, nights: 3, currency: "THB", version: "v1", directDiscountPercent: 1000 };
    queries.quoteStayFinal.mockImplementation(({ rate }: { rate: number }) => rate === 1000000 ? { nights: 3, subtotal: 3000000, discount: 300000, total: 2700000, currency: "THB", paid: 600000, due: 2100000, credit: 0, coupon: null } : undefined);
    await open({ ...staying, rangeOffer: offer, reviewableRange: offer, rangedReviewComplete: true, paymentStatus: "pending", money: { ...paidMoney, net: 600000 } } as unknown as BookingDetail);
    await type("stay-final-rate", "10000");
    expect(document.getElementById("stay-final-sum")?.textContent).toBe("฿10,000 × 3 − ฿3,000 discount = ฿27,000 · paid ฿6,000 · due ฿21,000");
    await type("stay-final-rate", "13000");
    expect(document.getElementById("stay-final-sum")?.textContent).toBe("Between ฿9,000 and ฿12,000 a night.");
  });

  it("says what the guest's code takes off the final price, or why it takes nothing", async () => {
    const offer = { dueNow: 600000, minimum: 900000, maximum: 1200000, minimumTotal: 2430000, maximumTotal: 3240000, nights: 3, currency: "THB", version: "v1", directDiscountPercent: 1000, couponCode: "STAY20" };
    const sum = { nights: 3, subtotal: 3000000, discount: 600000, total: 2400000, currency: "THB", paid: 600000, due: 1800000, credit: 0, coupon: { code: "STAY20", amount: 600000 } };
    queries.quoteStayFinal.mockImplementation(({ rate }: { rate: number }) => rate === 1000000 ? sum : { ...sum, coupon: { code: "STAY20", amount: 0, notUsed: { code: "sold_out" } } });
    const sheet = { ...staying, rangeOffer: offer, reviewableRange: offer, rangedReviewComplete: true, paymentStatus: "pending", money: { ...paidMoney, net: 600000 } } as unknown as BookingDetail;
    await open(sheet);
    await type("stay-final-rate", "10000");
    expect(document.getElementById("stay-final-sum")?.textContent).toContain("Code STAY20: −฿6,000");
    await type("stay-final-rate", "11000");
    expect(document.getElementById("stay-final-sum")?.textContent).toContain("Code STAY20 not applied: This offer has been fully used");
    // Saved: the reason stays on the sheet.
    await open({ ...sheet, rangeFinal: { rate: 1100000, condition: "Pool", couponNotUsed: { code: "direct_better" } } } as unknown as BookingDetail);
    expect(document.body.textContent).toContain("Code STAY20 not applied: the direct discount is higher");
  });

  it("says until when the nights are held, and that the guest is paying only while a payment they started is open", async () => {
    await open({ ...staying, status: "pending", stayStatus: undefined, heldUntil: at(today, "10:32") } as BookingDetail);
    expect(document.body.textContent).toContain("Held for the guest until 10:32 · 32 min left");
    expect(document.body.textContent).not.toContain("Guest paying");
    await open({ ...staying, status: "pending", stayStatus: undefined, heldUntil: at(today, "10:32"), payingUntil: at(today, "10:32") } as BookingDetail);
    expect(document.body.textContent).toContain("Guest paying on the website · free again 10:32 if unpaid · 32 min left");
    await open({ ...staying, status: "pending", stayStatus: undefined, heldUntil: at(today, "09:59") } as BookingDetail);
    expect(document.body.textContent).not.toMatch(/Guest paying|Held for/);
  });
});

describe("a stay nobody recorded", () => {
  const unrecorded = { ...booking, status: "confirmed", stayStatus: undefined, checkIn: "2026-10-20", checkOut: "2026-10-22", money: { ...money, credit: 0, refundable: 0 } } as BookingDetail;

  it("offers check-out and no-show on the sheet once its arrival day has passed", async () => {
    queries.getForAdmin.mockReturnValue(unrecorded);
    await render(createElement(BookingSheet, { bookingId: unrecorded._id, properties: [], onClose: vi.fn() }));
    expect(button("Record check-out")).toBeDefined();
    await click(button("Cancel as no-show"));
    expect(document.body.textContent).toContain("Mark as a no-show?");
    // It was due to leave days ago: nobody is "still coming".
    expect(button("Still coming")).toBeUndefined();
    expect(button("Keep stay")).toBeDefined();
  });

  it.each([
    ["arrives today", { checkIn: "2026-10-28", checkOut: "2026-10-30" }],
    ["is checked in", { stayStatus: "checked_in" as const }],
    ["is cancelled", { status: "cancelled" as const }],
  ])("offers no no-show for a stay that %s", async (_name, more) => {
    queries.getForAdmin.mockReturnValue({ ...unrecorded, ...more });
    await render(createElement(BookingSheet, { bookingId: unrecorded._id, properties: [], onClose: vi.fn() }));
    expect(button("Cancel as no-show")).toBeUndefined();
  });
});
