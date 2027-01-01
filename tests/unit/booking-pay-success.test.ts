// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { IntlProvider } from "use-intl";
import { PayClient } from "@/components/booking/PayClient";
import { BookingSuccessClient, SUCCESS_POLL_ATTEMPTS, SUCCESS_POLL_INTERVAL_MS } from "@/components/booking/BookingSuccessClient";
import { hostedPayProblem } from "@/components/pay/HostedPayChoice";
import { StayPayMethods } from "@/components/pay/StayPayMethods";
import { getSharedGuestMessages } from "@/lib/i18n/messages-loader";
import en from "../../messages/en.json";
import th from "../../messages/th.json";

const client = vi.hoisted(() => ({ query: vi.fn(), mutation: vi.fn(), action: vi.fn(), prewarmQuery: vi.fn() }));
// The W1a pay methods read their options live, and the success page watches a stay Stripe is still
// confirming; their actions go through the same client mock. `subscribed` lists every live query.
const live = vi.hoisted(() => ({ payOptions: undefined as unknown, stay: undefined as unknown, subscribed: [] as string[] }));
vi.mock("convex/react", async (importOriginal) => ({
  ...await importOriginal<typeof import("convex/react")>(),
  useConvex: () => client,
  useQuery: (ref: Parameters<typeof getFunctionName>[0]) => {
    const name = getFunctionName(ref);
    live.subscribed.push(name);
    if (live.payOptions instanceof Error && name === "bookings/transferChecks:stayPayOptions") throw live.payOptions;
    return name === "bookings/bookings:getById" ? live.stay : live.payOptions;
  },
  useMutation: (ref: unknown) => (args: unknown) => client.mutation(ref, args),
  useAction: (ref: unknown) => (args: unknown) => client.action(ref, args),
}));
vi.mock("@/platform/navigation", () => ({ useRouter: () => ({ prefetch: () => {}, push: () => {} }) }));

const booking = {
  _id: "b1", checkIn: "2030-01-10", checkOut: "2030-01-12", guests: 3, nights: 2, subtotal: 2000000, discountAmount: 0,
  customPrice: false, total: 2000000, currency: "THB", paymentStatus: "pending", status: "pending", propertyName: "Pool Villa",
  payState: "payable", amountDue: 2000000, terms: { saved: false },
};
const never = () => new Promise<never>(() => {});
// Every switch off (the production default): card is the only way to pay.
const cardOnly = {
  transfer: { offered: false, blocker: "off", check: null },
  hosted: { card: true, promptpay: { offered: false, blocker: "off" }, processing: false },
  guestLocale: null,
};
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  client.query.mockReset();
  client.mutation.mockReset();
  client.action.mockReset();
  live.payOptions = cardOnly;
  live.stay = undefined;
  live.subscribed = [];
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
  expect(missing.splice(0), "messages missing from the route's payload").toEqual([]);
});
// Each page gets only the messages its route ships, as in production, and a missing message fails the
// test: a namespace the route does not load would show raw keys to guests.
const missing: string[] = [];
// One function for every render: a new one would remake the translators and rerun the pages' effects.
const onError = (error: Error) => void missing.push(error.message);
const show = (node: ReactElement, locale: "en" | "th" = "en") => {
  const messages = getSharedGuestMessages(locale, node.type === BookingSuccessClient ? "success" : "pay");
  // eslint-disable-next-line react/no-children-prop -- use-intl requires children in createElement props.
  return act(async () => root.render(createElement(IntlProvider, { locale, messages, onError, timeZone: "Asia/Bangkok", children: node })));
};
const text = (id: string) => document.querySelector(`[data-testid="${id}"]`)?.textContent;

describe("G30 pay screen stay summary", () => {
  it("shows villa, localized dates and guest count above Pay for a verified link", async () => {
    client.query.mockResolvedValue(booking);
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }), "th");
    expect(text("pay-stay-villa")).toBe("Pool Villa");
    expect(text("pay-stay-dates")).toContain(new Intl.DateTimeFormat("th", { day: "numeric" }).format(new Date(2030, 0, 10)));
    expect(text("pay-stay-guests")).toBe(th.Villa.guests.replace("{count}", "3"));
    const summary = document.querySelector('[data-testid="pay-stay-summary"]')!;
    const pay = [...document.querySelectorAll("button")].find((button) => button.textContent === th.Booking.pay)!;
    expect(summary.compareDocumentPosition(pay) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows no stay details when the token is refused or missing", async () => {
    client.query.mockRejectedValue(new Error("Booking access denied"));
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "wrong" }));
    expect(document.querySelector('[data-testid="pay-stay-summary"]')).toBeNull();
    await show(createElement(PayClient, { bookingId: "b2", accessToken: "" }));
    expect(document.querySelector('[data-testid="pay-stay-summary"]')).toBeNull();
    expect(document.body.textContent).toContain(en.Booking.missingToken);
  });
});

describe("W11 the cancellation terms saved with the stay", () => {
  const terms = () => document.querySelector('[data-testid="pay-cancellation-terms"]')?.textContent ?? "";
  it.each([
    [{ saved: true, cancellationText: "Full refund up to 7 days before arrival.", checkInLocal: "14:00", checkOutLocal: "11:00" }, "Full refund up to 7 days before arrival."],
    [{ saved: true, cancellationText: null, checkInLocal: "14:00", checkOutLocal: "11:00" }, en.GuestPolicy.pay.none],
    [{ saved: false }, en.GuestPolicy.pay.unavailable],
  ])("shows them by Pay: %o", async (saved, shown) => {
    client.query.mockResolvedValue({ ...booking, terms: saved });
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    expect(terms()).toBe(`${en.GuestPolicy.pay.title}${shown}`);
    const pay = [...document.querySelectorAll("button")].find((button) => button.textContent === en.Booking.pay)!;
    expect(document.querySelector('[data-testid="pay-cancellation-terms"]')!.compareDocumentPosition(pay) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("T13: an agreement due on a stay saved with a blank policy says none was set, instead of an empty policy", async () => {
    client.query.mockResolvedValue({ ...booking, pendingTerms: { cancellationPolicy: "", version: "v1" } });
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    const agreement = document.querySelector('[data-testid="booking-terms"]')?.textContent ?? "";
    expect(agreement).toContain(`${en.Booking.cancellationPolicy}${en.GuestPolicy.pay.noPolicySet}`);
    client.query.mockResolvedValue({ ...booking, pendingTerms: { cancellationPolicy: "Full refund up to 7 days before arrival.", version: "v2" } });
    await show(createElement(PayClient, { bookingId: "b2", accessToken: "secret" }));
    expect(document.querySelector('[data-testid="booking-terms"]')?.textContent).not.toContain(en.GuestPolicy.pay.noPolicySet);
  });
});

describe("G30 pay screen follows the link and the backend payment rules", () => {
  const payButton = () => [...document.querySelectorAll("button")].find((button) => button.textContent === en.Booking.pay);
  const summary = () => document.querySelector('[data-testid="pay-stay-summary"]');

  it("requires the displayed terms on a legacy booking and reloads stale terms before retrying", async () => {
    const first = { cancellationPolicy: "Original policy", version: "v1" };
    const updated = { cancellationPolicy: "New policy", version: "v2" };
    client.query.mockResolvedValueOnce({ ...booking, pendingTerms: first })
      .mockResolvedValue({ ...booking, pendingTerms: updated });
    client.action.mockRejectedValueOnce(new ConvexError({ code: "terms_changed" }))
      .mockResolvedValue({ url: "https://checkout.stripe.com/test" });
    vi.spyOn(window.location, "assign").mockImplementation(() => {});
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    const agree = () => act(async () => document.querySelector<HTMLInputElement>("#payment-terms-agree")!.click());
    expect(payButton()?.disabled).toBe(true);
    await agree();
    await act(async () => payButton()!.click());
    expect(payButton()?.disabled).toBe(true);
    expect(document.body.textContent).toContain(updated.cancellationPolicy);
    await agree();
    await act(async () => payButton()!.click());
    expect(client.action.mock.calls[1][1]).toEqual({ bookingId: "b1", accessToken: "secret", method: "card", locale: "en", acceptedTerms: { version: "v2", locale: "en" } });
  });

  it("never keeps the previous stay on screen after a link change or a refusal", async () => {
    client.query.mockResolvedValue(booking);
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    expect(summary()).not.toBeNull();
    client.query.mockImplementation(never);
    await show(createElement(PayClient, { bookingId: "b2", accessToken: "other" }));
    expect(summary()).toBeNull();
    expect(document.body.textContent).not.toContain("Pool Villa");
    client.query.mockResolvedValue(booking);
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    expect(summary()).not.toBeNull();
    client.query.mockRejectedValue(new ConvexError("Booking access denied"));
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "wrong" }));
    expect(summary()).toBeNull();
    expect(document.body.textContent).toContain(en.Booking.unableToVerify);
    expect(payButton()?.disabled).toBe(true);
  });

  it.each([
    ["settled", en.Booking.paySettled],
    ["expired", en.Booking.payHoldExpired],
    ["closed", en.Booking.payClosed],
  ])("a %s stay explains itself and never starts checkout", async (payState, notice) => {
    client.query.mockResolvedValue({ ...booking, payState, amountDue: 0, paymentStatus: payState === "settled" ? "paid" : "pending" });
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    expect(document.querySelector('[data-testid="pay-state"]')?.textContent).toBe(notice);
    expect(payButton()).toBeUndefined();
    for (const button of document.querySelectorAll("button")) await act(async () => button.click());
    expect(client.action).not.toHaveBeenCalled();
    const confirmation = [...document.querySelectorAll("a")].find((a) => a.textContent === en.Booking.viewConfirmation);
    expect(Boolean(confirmation)).toBe(payState === "settled");
  });

  it("keeps a positive balance on a paid stay payable and shows what is due now", async () => {
    vi.spyOn(window.location, "assign").mockImplementation(() => {});
    client.query.mockResolvedValue({ ...booking, status: "confirmed", paymentStatus: "paid", amountDue: 500000 });
    client.action.mockResolvedValue({ url: "https://checkout.stripe.com/test" });
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    expect(document.querySelector('[data-testid="pay-amount-due"]')?.textContent).toBe(en.Booking.amountDueNow.replace("{amount}", "฿5,000"));
    await act(async () => payButton()!.click());
    expect(client.action.mock.calls[0][1]).toEqual({ bookingId: "b1", accessToken: "secret", method: "card", locale: "en" });
  });

  it("retries a temporary verification failure without starting payment", async () => {
    client.query.mockRejectedValueOnce(new Error("Offline")).mockResolvedValue(booking);
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    const check = [...document.querySelectorAll("button")].find((button) => button.textContent === en.Booking.checkAgain);
    await act(async () => check!.click());
    expect(payButton()?.disabled).toBe(false);
    expect(client.action).not.toHaveBeenCalled();
  });

  it("asks for the stay and the ways to pay together, not one after the other", async () => {
    client.query.mockImplementation(never);
    client.prewarmQuery.mockClear();
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    // The stay has not answered yet; the ways to pay are already on their way.
    expect(client.query).toHaveBeenCalledTimes(1);
    expect(client.prewarmQuery.mock.calls.map(([{ query, args }]) => [getFunctionName(query), args])).toEqual([["bookings/transferChecks:stayPayOptions", { bookingId: "b1", accessToken: "secret" }]]);
  });

  it("shows the nightly deposit calculation and the amount due for a ranged stay", async () => {
    client.query.mockResolvedValue({
      ...booking,
      amountDue: 100000,
      rangeOffer: {
        currency: "THB", minimumTotal: 600000, maximumTotal: 900000, nights: 2, deposit: 50000, dueNow: 100000,
        conditions: "Rate depends on the meal plan", cancellationPolicy: "Full deposit refund on cancellation",
      },
    });
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    expect(document.body.textContent).toContain("Deposit: ฿500 × 2 = ฿1,000");
    expect(document.body.textContent).toContain("Rate depends on the meal plan");
    expect(text("pay-amount-due")).toContain("฿1,000");
    // Transfer and Thai QR refuse ranged stays: card is their one way to pay, when the server offers it (355).
    expect([...new Set(live.subscribed)]).toEqual(["bookings/transferChecks:stayPayOptions"]);
  });

  it("does not label the full settled stay payment as a deposit credit", async () => {
    client.query.mockResolvedValue({
      ...booking, payState: "settled", amountDue: 0, netPaid: 800000, status: "confirmed",
      rangeOffer: {}, rangeFinal: { rate: 400000, condition: "Breakfast included" },
      subtotal: 800000, total: 800000,
    });
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    expect(text("booked-price")).toContain("฿8,000");
    expect(document.body.textContent).toContain("Breakfast included");
    expect(document.body.textContent).not.toContain("Deposit credit");
  });

  it("requires a read-only status check after a checkout response is lost", async () => {
    client.query.mockResolvedValueOnce(booking)
      .mockResolvedValue({ ...booking, payState: "settled", status: "confirmed", paymentStatus: "paid", amountDue: 0 });
    client.action.mockRejectedValue(new Error("Provider response unavailable"));
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    await act(async () => payButton()!.click());
    expect(payButton()).toBeUndefined();
    expect(document.body.textContent).toContain(en.Booking.paymentCouldNotConfirm);
    expect(document.body.textContent).not.toContain("Provider response unavailable");
    const check = [...document.querySelectorAll("button")].find((button) => button.textContent === en.Booking.checkAgain);
    await act(async () => check!.click());
    expect(client.query).toHaveBeenCalledTimes(2);
    expect(client.action).toHaveBeenCalledTimes(1);
    expect(payButton()).toBeUndefined();
    expect(document.body.textContent).toContain(en.Booking.viewConfirmation);
  });
});

describe("WIRE-1 ways to pay on the pay page", () => {
  const submittedCheck = {
    checkId: "c1", state: "submitted", amountMinor: 2000000, currency: "THB", reference: "MIA-2611",
    account: { bankName: "Kasikornbank", accountName: "Resort Co., Ltd.", accountNumber: "123-4-56789-0", promptPayId: null },
    holdUntil: Date.parse("2030-01-01T05:00:00Z"), submittedAt: Date.parse("2030-01-01T04:00:00Z"), closeReason: null, receiptNumber: null,
  };
  const buttons = () => [...document.querySelectorAll("button")];
  const trustRow = () => [...document.querySelectorAll('[data-testid="pay-trust-row"] li')].map((item) => item.textContent);
  const settle = () => act(async () => { await vi.dynamicImportSettled(); });

  it("with every switch off, looks and acts as before: one Pay button, card only, no new calls", async () => {
    client.query.mockResolvedValue(booking);
    client.action.mockResolvedValue({ url: "https://checkout.stripe.com/test" });
    vi.spyOn(window.location, "assign").mockImplementation(() => {});
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    expect(buttons().map((button) => [button.textContent, button.disabled])).toEqual([[en.Booking.pay, false]]);
    expect(document.body.textContent).not.toContain(en.Pay.methodsTitle);
    expect(trustRow()).toEqual([en.PayTrust.card]);
    // The only additions: the stayPayOptions subscription and the trust row.
    expect([...new Set(live.subscribed)]).toEqual(["bookings/transferChecks:stayPayOptions"]);
    expect(client.query.mock.calls.map(([ref]) => getFunctionName(ref))).toEqual(["bookings/bookings:getById"]);
    expect(client.mutation).not.toHaveBeenCalled();
    await act(async () => buttons()[0]!.click());
    expect(getFunctionName(client.action.mock.calls[0][0])).toBe("bookings/payments/stripe:createCheckout");
    expect(client.action.mock.calls[0][1]).toEqual({ bookingId: "b1", accessToken: "secret", method: "card", locale: "en" });
  });

  it("keeps Pay waiting until the ways to pay load", async () => {
    live.payOptions = undefined;
    client.query.mockResolvedValue(booking);
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    expect(buttons().map((button) => [button.textContent, button.disabled])).toEqual([[en.Booking.verifying, true]]);
  });

  it("falls back to the single Pay button if the ways to pay cannot load", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    live.payOptions = new Error("stayPayOptions unavailable");
    client.query.mockResolvedValue(booking);
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    expect(buttons().map((button) => [button.textContent, button.disabled])).toEqual([[en.Booking.pay, false]]);
  });

  it("offers bank transfer next to card when the server does, and names both in the trust row", async () => {
    live.payOptions = { ...cardOnly, transfer: { offered: true, blocker: null, check: null } };
    client.query.mockResolvedValue(booking);
    client.action.mockResolvedValue({ url: "https://checkout.stripe.com/test" });
    vi.spyOn(window.location, "assign").mockImplementation(() => {});
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    expect([...document.querySelectorAll("h2")].map((heading) => heading.textContent)).toContain(en.Pay.methodsTitle);
    expect(buttons().map((button) => button.querySelector("span > span")?.textContent)).toEqual([en.Pay.card, en.Pay.transfer]);
    expect(trustRow()).toEqual([en.PayTrust.transfer, en.PayTrust.card]);
    expect(buttons().some((button) => button.textContent === en.Booking.pay)).toBe(false);
    await act(async () => buttons()[0]!.click());
    expect(client.action.mock.calls[0][1]).toEqual({ bookingId: "b1", accessToken: "secret", method: "card", locale: "en" });
  });

  it("keeps Bank transfer and Thai QR shut until the terms are ticked, then sends the accepted terms", async () => {
    client.mutation.mockResolvedValue(undefined);
    live.payOptions = {
      ...cardOnly,
      transfer: { offered: true, blocker: null, check: null },
      hosted: { card: true, promptpay: { offered: true, blocker: null }, processing: false },
    };
    client.query.mockResolvedValue({ ...booking, pendingTerms: { cancellationPolicy: "Full refund up to 7 days before arrival.", version: "v1" } });
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    const rail = (label: string) => buttons().find((button) => button.querySelector("span > span")?.textContent === label)!;
    const labels = [en.Pay.card, en.HostedPay.promptpay, en.Pay.transfer];
    expect(labels.map((label) => rail(label).disabled)).toEqual([true, true, true]);
    expect(client.mutation).not.toHaveBeenCalled();
    expect(client.action).not.toHaveBeenCalled();
    await act(async () => document.querySelector<HTMLInputElement>("#payment-terms-agree")!.click());
    expect(labels.map((label) => rail(label).disabled)).toEqual([false, false, false]);
    await act(async () => rail(en.Pay.transfer).click());
    expect(getFunctionName(client.mutation.mock.calls[0][0])).toBe("bookings/transferChecks:startTransfer");
    expect(client.mutation.mock.calls[0][1]).toEqual({ bookingId: "b1", accessToken: "secret", acceptedTerms: { version: "v1", locale: "en" } });
    // Thai QR carries the same accepted terms to Stripe's page.
    vi.spyOn(window.location, "assign").mockImplementation(() => {});
    client.action.mockResolvedValue({ url: "https://checkout.stripe.com/qr" });
    await act(async () => rail(en.HostedPay.promptpay).click());
    expect(getFunctionName(client.action.mock.calls[0][0])).toBe("bookings/payments/stripe:createCheckout");
    expect(client.action.mock.calls[0][1]).toEqual({ bookingId: "b1", accessToken: "secret", method: "promptpay", locale: "en", acceptedTerms: { version: "v1", locale: "en" } });
  });

  it.each([
    ["transfer", en.Pay.transfer, "terms_changed"],
    ["transfer", en.Pay.transfer, "stay_range_changed"],
    ["promptpay", en.HostedPay.promptpay, "terms_changed"],
    ["promptpay", en.HostedPay.promptpay, "stay_range_changed"],
  ] as const)("clears the terms tick, shows termsChanged and re-reads the stay when %s refuses with %s", async (railKind, railLabel, code) => {
    const first = { cancellationPolicy: "Original policy", version: "v1" };
    const updated = { cancellationPolicy: "Updated policy", version: "v2" };
    live.payOptions = {
      ...cardOnly,
      transfer: { offered: true, blocker: null, check: null },
      hosted: { card: true, promptpay: { offered: true, blocker: null }, processing: false },
    };
    client.query.mockResolvedValueOnce({ ...booking, pendingTerms: first })
      .mockResolvedValue({ ...booking, pendingTerms: updated });
    if (railKind === "transfer") {
      client.mutation.mockRejectedValueOnce(new ConvexError({ code }));
    } else {
      client.action.mockRejectedValueOnce(new ConvexError({ code }));
    }
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    const checkbox = () => document.querySelector<HTMLInputElement>("#payment-terms-agree")!;
    const rail = () => buttons().find((button) => button.querySelector("span > span")?.textContent === railLabel)!;
    await act(async () => checkbox().click());
    expect(checkbox().checked).toBe(true);
    await act(async () => rail().click());
    expect(client.query).toHaveBeenCalledTimes(2);
    expect(checkbox().checked).toBe(false);
    expect(rail().disabled).toBe(true);
    expect(document.body.textContent).toContain(en.Booking.termsChanged);
    expect(document.body.textContent).toContain(updated.cancellationPolicy);
    expect(document.body.textContent).not.toContain(en.Pay.error);
    expect(document.body.textContent).not.toContain(en.HostedPay.error);
  });

  it("re-reads the stay when card is refused because a sent transfer is waiting, so Pay does not come back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // The ways to pay failed to load, so the page fell back to the single Pay button.
    live.payOptions = new Error("stayPayOptions unavailable");
    client.query.mockResolvedValue(booking);
    client.action.mockRejectedValue(new ConvexError({ code: "transfer_waiting", message: "We are checking your bank transfer." }));
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    const pay = buttons().find((button) => button.textContent === en.Booking.pay)!;
    live.payOptions = { ...cardOnly, transfer: { offered: false, blocker: "off", check: submittedCheck } };
    await act(async () => pay.click());
    await settle();
    expect(client.query).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).toContain(en.Pay.checkingStay);
    expect(document.body.textContent).not.toContain(en.Booking.paymentCouldNotConfirm);
    expect(buttons().some((button) => [en.Booking.pay, en.Booking.checkAgain, en.Pay.card].includes(button.textContent ?? ""))).toBe(false);
  });

  it("says a transfer is being checked, with no Pay, when card is refused and the ways to pay still can't load", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    live.payOptions = new Error("stayPayOptions unavailable");
    client.query.mockResolvedValue(booking);
    client.action.mockRejectedValue(new ConvexError({ code: "transfer_waiting", message: "We are checking your bank transfer." }));
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    await act(async () => buttons().find((button) => button.textContent === en.Booking.pay)!.click());
    expect(document.querySelector('[role="status"]')?.textContent).toBe(en.HostedPay.processing);
    // Re-reading the stay can't bring the ways to pay back; a reload retries them from scratch.
    expect(buttons().map((button) => button.textContent)).toEqual([en.Pay.reload]);
    await act(async () => buttons()[0]!.click());
    expect(reload).toHaveBeenCalledTimes(1);
  });

  const label = (button: HTMLButtonElement) => button.querySelector("span > span")?.textContent ?? button.textContent;
  it.each([true, false])("says why staff released a sent transfer, above the ways to pay (transfer still offered: %s)", async (offered) => {
    client.mutation.mockResolvedValue(undefined);
    live.payOptions = { ...cardOnly, transfer: { offered, blocker: offered ? null : "off", check: { ...submittedCheck, state: "closed", closeReason: "not_found" } } };
    client.query.mockResolvedValue(booking);
    // As the real page mounts it: no rail chosen yet.
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    const notice = [...document.querySelectorAll('[role="status"]')].find((item) => item.textContent === en.Pay.closed.not_found)!;
    expect(notice).toBeDefined();
    expect(notice.compareDocumentPosition(buttons()[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(buttons().map(label)).toEqual(offered ? [en.Pay.card, en.Pay.transfer] : [en.Booking.pay]);
    if (!offered) return;
    // Bank transfer starts a fresh check; the reason is not repeated.
    await act(async () => buttons().find((button) => label(button) === en.Pay.transfer)!.click());
    await settle();
    expect(getFunctionName(client.mutation.mock.calls[0][0])).toBe("bookings/transferChecks:startTransfer");
    expect(document.body.textContent!.split(en.Pay.closed.not_found)).toHaveLength(2);
  });

  it("leaves the reason behind Bank transfer when the guest chose card instead", async () => {
    live.payOptions = { ...cardOnly, transfer: { offered: true, blocker: null, check: { ...submittedCheck, state: "closed", closeReason: "card_chosen", submittedAt: null } } };
    client.query.mockResolvedValue(booking);
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    expect(document.body.textContent).not.toContain(en.Pay.closed.card_chosen);
  });

  it.each([
    // Closed at "I've sent it" before `submittedAt` is written, for an amount the stay no longer owes.
    ["stay_changed", 1800000],
    // The clock closed details never marked sent; the guest may have paid in their banking app.
    ["not_sent", 2000000],
  ] as const)("on a later visit to a payable stay, says why unmarked bank details closed (%s)", async (closeReason, amountMinor) => {
    live.payOptions = { ...cardOnly, transfer: { offered: true, blocker: null, check: { ...submittedCheck, state: "closed", closeReason, submittedAt: null, amountMinor } } };
    client.query.mockResolvedValue(booking);
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    expect([...document.querySelectorAll('[role="status"]')].map((item) => item.textContent)).toContain(en.Pay.closed[closeReason]);
    expect(buttons().map(label)).toEqual([en.Pay.card, en.Pay.transfer]);
  });

  it("forgets a released transfer once the stay owes a different amount (paid another way since)", async () => {
    live.payOptions = { ...cardOnly, transfer: { offered: true, blocker: null, check: { ...submittedCheck, state: "closed", closeReason: "not_found" } } };
    client.query.mockResolvedValue({ ...booking, status: "confirmed", amountDue: 300000 });
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    expect(document.body.textContent).not.toContain(en.Pay.closed.not_found);
    expect(buttons().map(label)).toEqual([en.Pay.card, en.Pay.transfer]);
  });

  // A sent check is decided after the date hold has run out, so closing it cancels the stay.
  const endedStay = { ...booking, status: "cancelled", payState: "expired" };
  const reasonThenHold = (reason: string | null, hold: string) => {
    const notices = [...document.querySelectorAll('[role="status"], [data-testid="pay-state"]')].map((item) => item.textContent);
    expect(notices).toEqual(reason ? [reason, hold] : [hold]);
    expect(buttons()).toEqual([]);
    expect([...document.querySelectorAll("a")].some((link) => link.textContent === en.Nav.contact)).toBe(true);
  };

  it("says why a sent transfer was released when the release also ended the stay, while the page is open", async () => {
    live.payOptions = { ...cardOnly, transfer: { offered: false, blocker: "off", check: submittedCheck } };
    client.query.mockResolvedValueOnce(booking).mockResolvedValue(endedStay);
    const page = () => createElement(PayClient, { bookingId: "b1", accessToken: "secret" });
    await show(page());
    await settle();
    expect(document.body.textContent).toContain(en.Pay.checkingStay);
    live.payOptions = { ...cardOnly, transfer: { offered: false, blocker: "hold_ended", check: { ...submittedCheck, state: "closed", closeReason: "not_found" } } };
    await show(page());
    await settle();
    expect(client.query).toHaveBeenCalledTimes(2);
    reasonThenHold(en.Pay.closed.not_found, en.Booking.payHoldExpired);
  });

  it("says why open bank details closed when the hold ran out before \"I've sent it\", while the page is open", async () => {
    const reserved = { ...submittedCheck, state: "reserved", submittedAt: null };
    live.payOptions = { ...cardOnly, transfer: { offered: true, blocker: null, check: reserved } };
    client.query.mockResolvedValueOnce(booking).mockResolvedValue(endedStay);
    const page = () => createElement(PayClient, { bookingId: "b1", accessToken: "secret" });
    await show(page());
    await act(async () => buttons().find((button) => label(button) === en.Pay.transfer)!.click());
    await settle();
    expect(buttons().some((button) => button.textContent === en.Pay.sent)).toBe(true);
    // The clock closes the unsent check at the hold's end, which cancels the stay.
    live.payOptions = { ...cardOnly, transfer: { offered: false, blocker: "not_payable", check: { ...reserved, state: "closed", closeReason: "not_sent" } } };
    await show(page());
    await settle();
    expect(client.query).toHaveBeenCalledTimes(2);
    reasonThenHold(en.Pay.closed.not_sent, en.Booking.payHoldExpired);
  });

  it.each([
    ["deadline", "expired", en.Booking.payHoldExpired],
    ["not_found", "closed", en.Booking.payClosed],
    ["stay_changed", "expired", en.Booking.payHoldExpired],
    ["not_sent", "expired", en.Booking.payHoldExpired],
  ] as const)("says why a transfer closed (%s) on a later visit to a %s stay", async (closeReason, payState, hold) => {
    const sent = closeReason === "stay_changed" ? { submittedAt: null, amountMinor: 1800000 } : closeReason === "not_sent" ? { submittedAt: null } : {};
    live.payOptions = { ...cardOnly, transfer: { offered: false, blocker: "not_payable", check: { ...submittedCheck, state: "closed", closeReason, ...sent } } };
    client.query.mockResolvedValue({ ...endedStay, payState });
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    reasonThenHold(en.Pay.closed[closeReason], hold);
  });

  it("adds nothing to an ended stay whose guest chose card over the transfer, or that has none", async () => {
    client.query.mockResolvedValue(endedStay);
    for (const check of [null, { ...submittedCheck, state: "closed", closeReason: "card_chosen", submittedAt: null }]) {
      live.payOptions = { ...cardOnly, transfer: { offered: false, blocker: "not_payable", check } };
      await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
      reasonThenHold(null, en.Booking.payHoldExpired);
    }
  });

  it.each([
    ["confirm", { state: "confirmed", receiptNumber: "R-000042" }, { payState: "settled", status: "confirmed", paymentStatus: "paid", amountDue: 0 }],
    ["release", { state: "closed", closeReason: "not_found" }, {}],
  ])("reads the stay again when staff %s a sent transfer while the page is open", async (_, decided, stay) => {
    live.payOptions = { ...cardOnly, transfer: { offered: false, blocker: "off", check: submittedCheck } };
    client.query.mockResolvedValueOnce(booking).mockResolvedValue({ ...booking, ...stay });
    // A new element each time, so the page renders again and reads the live options (the mock is not reactive).
    const page = () => createElement(PayClient, { bookingId: "b1", accessToken: "secret" });
    await show(page());
    await settle();
    expect(text("pay-amount-due")).toContain("฿20,000");
    live.payOptions = { ...cardOnly, transfer: { offered: false, blocker: "off", check: { ...submittedCheck, ...decided } } };
    await show(page());
    await settle();
    expect(client.query).toHaveBeenCalledTimes(2);
    if (decided.state === "confirmed") {
      expect(text("pay-amount-due")).toBeUndefined();
      expect([...document.querySelectorAll("a")].some((link) => link.textContent === en.Booking.viewConfirmation)).toBe(true);
    } else {
      expect(document.body.textContent).toContain(en.Pay.closed.not_found);
      expect(buttons().map(label)).toEqual([en.Booking.pay]);
    }
  });

  it("reads the stay again once Stripe has confirmed a Thai QR payment, so a paid stay shows no Pay", async () => {
    live.payOptions = { ...cardOnly, hosted: { ...cardOnly.hosted, processing: true } };
    client.query.mockResolvedValueOnce(booking)
      .mockResolvedValue({ ...booking, payState: "settled", status: "confirmed", paymentStatus: "paid", amountDue: 0 });
    // A new element each time, so the page renders again and reads the live options (the mock is not reactive).
    const page = () => createElement(PayClient, { bookingId: "b1", accessToken: "secret" });
    await show(page());
    expect(document.querySelector('[role="status"]')?.textContent).toBe(en.HostedPay.processing);
    expect(buttons()).toEqual([]);
    live.payOptions = cardOnly;
    await show(page());
    expect(client.query).toHaveBeenCalledTimes(2);
    expect(buttons().some((button) => button.textContent === en.Booking.pay)).toBe(false);
    expect([...document.querySelectorAll("a")].some((link) => link.textContent === en.Booking.viewConfirmation)).toBe(true);
  });

  it("shows no card button at all while staff check a sent transfer", async () => {
    live.payOptions = {
      ...cardOnly,
      transfer: { offered: false, blocker: "off", check: submittedCheck },
    };
    client.query.mockResolvedValue(booking);
    await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
    await settle();
    expect(document.body.textContent).toContain(en.Pay.checkingStay);
    expect(buttons().some((button) => [en.Booking.pay, en.Pay.card, en.Pay.payByCard].includes(button.textContent ?? ""))).toBe(false);
    expect(document.querySelector('[data-testid="pay-trust-row"]')).toBeNull();
  });
});

describe("G31 confirmation verification states", () => {
  const phase = () => document.querySelector<HTMLElement>('[data-testid="booking-success"]')?.dataset.phase;
  const checkAgain = () => [...document.querySelectorAll("button")].find((button) => button.textContent === en.Booking.checkAgain);
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  it("shows progress, not a warning, while polling and confirms on a late webhook", async () => {
    vi.useFakeTimers();
    client.query.mockResolvedValueOnce(booking).mockResolvedValueOnce(booking).mockResolvedValue({ ...booking, paymentStatus: "paid", status: "confirmed" });
    await show(createElement(BookingSuccessClient, { bookingId: "b1", accessToken: "secret" }));
    expect(phase()).toBe("verifying");
    expect(document.body.textContent).toContain(en.Booking.verifyingCopy);
    expect(document.body.textContent).not.toContain(en.Booking.notConfirmedCopy);
    expect(checkAgain()).toBeUndefined();
    await advance(SUCCESS_POLL_INTERVAL_MS * 2);
    expect(phase()).toBe("confirmed");
    expect(client.query).toHaveBeenCalledTimes(3);
  });

  it("shows what each deposit paid and preserves the original terms after a stay amendment", async () => {
    const originalOffer = {
      version: "original", checkIn: booking.checkIn, checkOut: booking.checkOut, currency: "THB", minimumTotal: 600000,
      maximumTotal: 900000, dueNow: 150000, conditions: "Original conditions", cancellationPolicy: "Original policy",
    };
    client.query.mockResolvedValue({
      ...booking, status: "confirmed", netPaid: 230000, checkOut: "2030-01-14",
      rangeOffer: { ...originalOffer, version: "amended", dueNow: 300000, conditions: "Terms of the latest offer" },
      rangeDeposits: [
        { id: "original", amount: 150000, currency: "THB", offer: originalOffer },
        { id: "topup", amount: 50000, currency: "THB", offer: { ...originalOffer, version: "topup", dueNow: 200000, conditions: "Top-up conditions" } },
        { id: "legacy", amount: 30000, currency: "THB" },
      ],
    });
    await show(createElement(BookingSuccessClient, { bookingId: "b1", accessToken: "secret" }));

    expect(phase()).toBe("confirmed");
    const paragraphs = Array.from(document.querySelectorAll("p"));
    const receipt = (amount: string) => paragraphs.find(p => p.textContent === en.Booking.stayDepositPaid.replace("{amount}", amount))?.parentElement;
    expect(receipt("฿1,500")?.textContent).toContain("Original conditions");
    expect(receipt("฿1,500")?.textContent).toContain("Original policy");
    expect(receipt("฿500")?.textContent).toContain("Top-up conditions");
    expect(receipt("฿300")?.textContent).toContain(en.Booking.stayDepositTermsUnavailable);
    expect(document.body.textContent).toContain("Terms of the latest offer");
    expect(receipt("฿1,500")?.textContent).not.toContain("Terms of the latest offer");
    expect(document.body.textContent).not.toContain("฿2,000");
  });

  it("offers Check again only after polling runs out, then restarts one read-only run", async () => {
    vi.useFakeTimers();
    client.query.mockResolvedValue(booking);
    await show(createElement(BookingSuccessClient, { bookingId: "b1", accessToken: "secret" }));
    await advance(SUCCESS_POLL_INTERVAL_MS * SUCCESS_POLL_ATTEMPTS);
    expect(phase()).toBe("pending");
    expect(client.query).toHaveBeenCalledTimes(SUCCESS_POLL_ATTEMPTS);
    expect(document.body.textContent).toContain(en.Booking.paymentPendingCopy);
    expect(live.subscribed).toEqual([]);
    client.query.mockClear().mockResolvedValue({ ...booking, paymentStatus: "paid", status: "confirmed" });
    await act(async () => checkAgain()!.click());
    expect(phase()).toBe("confirmed");
    expect(client.query).toHaveBeenCalledTimes(1);
    expect(client.query.mock.calls.every(([ref]) => getFunctionName(ref) === "bookings/bookings:getById")).toBe(true);
    expect(client.mutation).not.toHaveBeenCalled();
    expect(client.action).not.toHaveBeenCalled();
  });

  it("says Stripe is still confirming a Thai QR payment, and verifies again by itself once it has", async () => {
    vi.useFakeTimers();
    const processing = { ...booking, paymentProcessing: true };
    client.query.mockResolvedValue(processing);
    // A new element each time, so the page renders again and reads the live stay (the mock is not reactive).
    const page = () => createElement(BookingSuccessClient, { bookingId: "b1", accessToken: "secret" });
    await show(page());
    expect(phase()).toBe("verifying");
    expect(document.body.textContent).toContain(en.HostedPay.processing);
    expect(live.subscribed).toEqual([]);
    await advance(SUCCESS_POLL_INTERVAL_MS * SUCCESS_POLL_ATTEMPTS);
    expect(phase()).toBe("pending");
    expect(document.body.textContent).toContain(en.HostedPay.processing);
    expect(document.body.textContent).not.toContain(en.Booking.paymentPendingCopy);
    // Polling has stopped; the page now watches the stay live instead.
    live.stay = processing;
    await show(page());
    expect(live.subscribed).toContain("bookings/bookings:getById");
    expect(phase()).toBe("pending");
    const paid = { ...booking, paymentStatus: "paid", status: "confirmed" };
    client.query.mockClear().mockResolvedValue(paid);
    live.stay = paid;
    await show(page());
    expect(phase()).toBe("confirmed");
    expect(client.query).toHaveBeenCalledTimes(1);
    expect(client.action).not.toHaveBeenCalled();
  });

  it("stops polling on unmount, so runs never overlap", async () => {
    vi.useFakeTimers();
    client.query.mockResolvedValue(booking);
    await show(createElement(BookingSuccessClient, { bookingId: "b1", accessToken: "secret" }));
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await advance(SUCCESS_POLL_INTERVAL_MS * SUCCESS_POLL_ATTEMPTS);
    expect(client.query).toHaveBeenCalledTimes(1);
  });

  it("treats a cancelled booking as terminal and an invalid token as unverifiable, without retry", async () => {
    client.query.mockResolvedValue({ ...booking, status: "cancelled" });
    await show(createElement(BookingSuccessClient, { bookingId: "b1", accessToken: "secret" }));
    expect(phase()).toBe("cancelled");
    expect(checkAgain()).toBeUndefined();
    client.query.mockRejectedValue(new Error("Booking access denied"));
    await show(createElement(BookingSuccessClient, { bookingId: "b2", accessToken: "wrong" }));
    expect(phase()).toBe("invalid");
    expect(checkAgain()).toBeUndefined();
    await show(createElement(BookingSuccessClient, { bookingId: "b3", accessToken: "" }));
    expect(phase()).toBe("invalid");
    expect(document.body.textContent).toContain(en.Booking.missingConfirmationToken);
  });

  it("refuses a malformed link and a ConvexError denial terminally", async () => {
    client.query.mockResolvedValue(null);
    await show(createElement(BookingSuccessClient, { bookingId: "not-an-id", accessToken: "secret" }));
    expect(phase()).toBe("invalid");
    expect(checkAgain()).toBeUndefined();
    client.query.mockRejectedValue(new ConvexError("Booking access denied"));
    await show(createElement(BookingSuccessClient, { bookingId: "b2", accessToken: "wrong" }));
    expect(phase()).toBe("invalid");
    expect(checkAgain()).toBeUndefined();
  });

  it("clears a transient failure while verifying again", async () => {
    client.query.mockRejectedValueOnce(new Error("Network down")).mockImplementation(never);
    await show(createElement(BookingSuccessClient, { bookingId: "b1", accessToken: "secret" }));
    expect(document.body.textContent).toContain(en.Booking.unableToVerify);
    await act(async () => checkAgain()!.click());
    expect(phase()).toBe("verifying");
    expect(document.body.textContent).not.toContain(en.Booking.unableToVerify);
  });

  it("lets a network failure be retried", async () => {
    client.query.mockRejectedValueOnce(new Error("Network down")).mockResolvedValue({ ...booking, paymentStatus: "paid", status: "confirmed" });
    await show(createElement(BookingSuccessClient, { bookingId: "b1", accessToken: "secret" }));
    expect(phase()).toBe("pending");
    await act(async () => checkAgain()!.click());
    expect(phase()).toBe("confirmed");
  });
});

describe("W1a-2 Thai QR on Stripe's page", () => {
  const payOptions = (promptpay: boolean, processing = false) => ({
    transfer: { offered: true, check: null },
    hosted: { card: true, promptpay: { offered: promptpay, blocker: promptpay ? null : "off" }, processing },
  });
  const methods = (locale: "en" | "th") => {
    const node = createElement(StayPayMethods, { bookingId: "b1" as never, accessToken: "secret", locale, amountDue: 2000000, onPayByCard: () => {}, payButton: () => null });
    // eslint-disable-next-line react/no-children-prop -- use-intl requires children in createElement props.
    return act(async () => root.render(createElement(IntlProvider, { locale, messages: locale === "th" ? th : en, timeZone: "Asia/Bangkok", children: node })));
  };
  const labels = () => [...document.querySelectorAll("button")].map((button) => button.querySelector("span > span")?.textContent);
  let assign: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    client.mutation.mockReset();
    assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
  });

  it("puts Thai QR first for Thai guests and opens Stripe's page in their language, once the server offers it", async () => {
    live.payOptions = payOptions(true);
    client.action.mockResolvedValue({ url: "https://checkout.stripe.com/qr" });
    await methods("th");
    expect(labels()).toEqual([th.HostedPay.promptpay, th.Pay.transfer, th.Pay.card]);
    // The refund notice is there before the tap that leaves for Stripe's page.
    expect(document.body.textContent).toContain(th.HostedPay.refundNote);
    await act(async () => { document.querySelector("button")!.click(); });
    const [ref, args] = client.action.mock.calls[0];
    expect(getFunctionName(ref)).toBe("bookings/payments/stripe:createCheckout");
    expect(args).toEqual({ bookingId: "b1", accessToken: "secret", method: "promptpay", locale: "th" });
    expect(assign).toHaveBeenCalledWith("https://checkout.stripe.com/qr");
  });

  it("keeps card first elsewhere and shows no Thai QR the server does not offer", async () => {
    live.payOptions = payOptions(true);
    await methods("en");
    expect(labels()).toEqual([en.Pay.card, en.HostedPay.promptpay, en.Pay.transfer]);
    live.payOptions = payOptions(false);
    await methods("en");
    expect(labels()).toEqual([en.Pay.card, en.Pay.transfer]);
  });

  it("shows only a status while Stripe confirms a payment, and explains a refused start", async () => {
    live.payOptions = payOptions(true, true);
    await methods("en");
    expect(document.querySelector('[role="status"]')?.textContent).toBe(en.HostedPay.processing);
    expect(document.querySelectorAll("button")).toHaveLength(0);

    live.payOptions = payOptions(true);
    client.action.mockRejectedValue(new ConvexError({ code: "promptpay_unavailable", blocker: "hold_short", message: "server text" }));
    await methods("en");
    await act(async () => { [...document.querySelectorAll("button")][1].click(); });
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(en.HostedPay.unavailable);
    expect(assign).not.toHaveBeenCalled();
    expect(hostedPayProblem(new ConvexError({ code: "checkout_processing" }))).toBe("processing");
    expect(hostedPayProblem(new ConvexError({ code: "transfer_waiting" }))).toBe("processing");
    expect(hostedPayProblem(new Error("network"))).toBe("error");
  });
});

describe("P3 stay pass on booking success", () => {
  const pass = () => document.querySelector<HTMLElement>('[data-testid="stay-pass"]');
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const action = (label: string) => [...document.querySelectorAll<HTMLElement>("button, a")].find((el) => el.textContent === label);
  const confirmedStay = {
    ...booking, status: "confirmed", paymentStatus: "paid", confirmationCode: "BK-7Q2M", checkInLocal: "14:00", checkOutLocal: "12:00",
    calendarId: "c".repeat(32), calendarSequence: 2, amountPaid: 2000000,
  };
  const reducedMotion = (matches: boolean) => vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({ matches, media: query } as MediaQueryList));
  let animate: ReturnType<typeof vi.fn>;
  const originalAnimate = HTMLElement.prototype.animate;
  beforeEach(() => {
    animate = vi.fn(() => ({ cancel: () => {}, finished: Promise.resolve() }));
    HTMLElement.prototype.animate = animate as never;
  });
  afterEach(() => {
    HTMLElement.prototype.animate = originalAnimate;
    vi.restoreAllMocks();
  });

  it("is an outline with the existing check count while the payment is checked, and shows no stay details", async () => {
    vi.useFakeTimers();
    client.query.mockResolvedValue(booking);
    await show(createElement(BookingSuccessClient, { bookingId: "b1", accessToken: "secret" }));
    expect(pass()?.dataset.state).toBe("checking");
    expect(text("stay-pass-checks")).toBe(`1 of ${SUCCESS_POLL_ATTEMPTS}`);
    await advance(SUCCESS_POLL_INTERVAL_MS * 2);
    expect(text("stay-pass-checks")).toBe(`3 of ${SUCCESS_POLL_ATTEMPTS}`);
    const progress = pass()?.querySelector('[role="progressbar"]');
    expect(progress?.getAttribute("aria-valuenow")).toBe("3");
    expect(progress?.getAttribute("aria-valuetext")).toBe(`3 of ${SUCCESS_POLL_ATTEMPTS}`);
    expect(pass()?.textContent).not.toContain("Pool Villa");
    expect(document.querySelector('[data-testid="stay-pass-reference"]')).toBeNull();
    expect(action(en.Stay.passShare)).toBeUndefined();
  });

  it("leaves the pending state as it is today, and Check again brings the outline back without sliding in again", async () => {
    vi.useFakeTimers();
    reducedMotion(false);
    client.query.mockResolvedValue({ ...booking, paymentProcessing: true });
    await show(createElement(BookingSuccessClient, { bookingId: "b1", accessToken: "secret" }));
    expect(animate).toHaveBeenCalledTimes(1);
    await advance(SUCCESS_POLL_INTERVAL_MS * SUCCESS_POLL_ATTEMPTS);
    expect(document.querySelector<HTMLElement>('[data-testid="booking-success"]')?.dataset.phase).toBe("pending");
    expect(pass()).toBeNull();
    expect(document.body.textContent).toContain(en.Booking.reference.replace("{reference}", "b1"));
    expect(action(en.Nav.contact)?.getAttribute("href")).toMatch(/^mailto:/);
    await act(async () => action(en.Booking.checkAgain)!.click());
    expect(pass()?.dataset.state).toBe("checking");
    expect(animate).toHaveBeenCalledTimes(1);
  });

  it("fills in once confirmed, with the reference large, the stay's times and the four actions", async () => {
    client.query.mockResolvedValue(confirmedStay);
    await show(createElement(BookingSuccessClient, { bookingId: "b1", accessToken: "secret" }));
    expect(pass()?.dataset.state).toBe("confirmed");
    expect(text("stay-pass-reference")).toBe("BK-7Q2M");
    const card = pass()!.textContent!;
    for (const part of ["Pool Villa", "From 14:00", "By 12:00", "2 nights", "Paid ฿20,000", "Jan 2030"]) expect(card).toContain(part);
    // No Google Maps link is saved: the address is copied, and no map is linked.
    expect(action(en.Stay.directions)).toBeFalsy();
    expect(action(en.Nav.copyAddress)?.tagName).toBe("BUTTON");
    expect(action(en.Nav.contact)?.getAttribute("href")).toMatch(/^mailto:/);
    expect(action(en.Stay.addToCalendar)?.tagName).toBe("BUTTON");
    expect(action(en.Stay.passShare)?.tagName).toBe("BUTTON");
    // The pass's Contact replaces the page's own Contact button.
    expect([...document.querySelectorAll("a")].filter((a) => a.textContent === en.Nav.contact)).toHaveLength(1);
  });

  it("Calendar downloads the stay's .ics file under My trip's calendar id", async () => {
    let file: Blob | undefined;
    // jsdom has no object URLs; spies are restored, unlike properties assigned onto URL.
    URL.createObjectURL ??= () => "";
    URL.revokeObjectURL ??= () => {};
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => { file = blob as Blob; return "blob:stay"; });
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    client.query.mockResolvedValue(confirmedStay);
    await show(createElement(BookingSuccessClient, { bookingId: "b1", accessToken: "secret" }));
    await act(async () => action(en.Stay.addToCalendar)!.click());
    expect(click).toHaveBeenCalledTimes(1);
    expect(file?.type).toBe("text/calendar;charset=utf-8");
    // Long lines are folded (CRLF and a space); unfold before matching.
    const ics = (await file!.text()).replace(/\r\n /g, "");
    expect(ics).toContain(`UID:stay-${"c".repeat(32)}@`);
    expect(ics).toContain("SEQUENCE:2");
    // 14:00 and 12:00 resort time (UTC+7).
    expect(ics).toContain("DTSTART:20300110T070000Z");
    expect(ics).toContain("DTEND:20300112T050000Z");
    expect(ics).toContain("SUMMARY:Stay at Pool Villa");
    expect(ics).toContain("Ref BK-7Q2M");
    expect(ics).not.toContain("secret");
    createObjectURL.mockRestore();
    revoke.mockRestore();
  });

  it("shows the year in the guest's calendar (Buddhist Era in Thai)", async () => {
    client.query.mockResolvedValue(confirmedStay);
    await show(createElement(BookingSuccessClient, { bookingId: "b1", accessToken: "secret" }), "th");
    expect(pass()!.textContent).toContain("2573");
    expect(pass()!.textContent).not.toContain("2030");
  });

  it.each([undefined, ""])("a stay without a confirmation code (%j) shows, shares and files no reference, never the booking id", async (confirmationCode) => {
    client.query.mockResolvedValue({ ...confirmedStay, confirmationCode });
    await show(createElement(BookingSuccessClient, { bookingId: "b1", accessToken: "secret" }));
    expect(document.querySelector('[data-testid="stay-pass-reference"]')).toBeNull();
    expect(document.querySelector('[data-testid="stay-pass"]')!.textContent).not.toContain("b1");
    const share = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, share });
    await act(async () => action(en.Stay.passShare)!.click());
    const shared = (share.mock.calls[0] as unknown as [{ text: string }])[0].text;
    expect(shared).toMatch(/^My stay at Pool Villa: .+\.$/);
    expect(shared).not.toMatch(/reference|b1|none/i);
  });

  it("Share sends the stay as text, never the page link, and copies it where sharing is missing", async () => {
    client.query.mockResolvedValue(confirmedStay);
    await show(createElement(BookingSuccessClient, { bookingId: "b1", accessToken: "secret" }));
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
    vi.stubGlobal("navigator", { ...navigator, share: undefined, clipboard: { writeText } });
    await act(async () => action(en.Stay.passShare)!.click());
    const copied = writeText.mock.calls[0]![0];
    expect(copied).toContain("BK-7Q2M");
    expect(copied).toContain("Pool Villa");
    expect(copied).not.toMatch(/secret|http/);
    expect(text("stay-pass-notice")).toBe(en.Stay.passCopied);

    // A share sheet that fails with a non-error still falls back to copying.
    vi.stubGlobal("navigator", { ...navigator, share: vi.fn(() => Promise.reject(null)), clipboard: { writeText } });
    await act(async () => action(en.Stay.passShare)!.click());
    expect(writeText).toHaveBeenCalledTimes(2);
    writeText.mockClear();

    const share = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, share, clipboard: { writeText } });
    await act(async () => action(en.Stay.passShare)!.click());
    expect(share).toHaveBeenCalledWith({ title: "Stay at Pool Villa", text: copied });
    expect(writeText).not.toHaveBeenCalled();
  });

  it("slides in and shines once, and with reduced motion shows the end state at once", async () => {
    reducedMotion(false);
    client.query.mockResolvedValue(confirmedStay);
    await show(createElement(BookingSuccessClient, { bookingId: "b1", accessToken: "secret" }));
    expect(animate).toHaveBeenCalledTimes(2);
    expect(animate.mock.calls.every(([, options]) => (options as KeyframeAnimationOptions).iterations === undefined)).toBe(true);

    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    animate.mockClear();
    reducedMotion(true);
    await show(createElement(BookingSuccessClient, { bookingId: "b2", accessToken: "secret" }));
    expect(pass()?.dataset.state).toBe("confirmed");
    // Nothing plays: the pass's own styles are the end state.
    expect(animate).not.toHaveBeenCalled();
    expect(pass()?.className).toContain("motion-reduce:transition-none");
  });
});
