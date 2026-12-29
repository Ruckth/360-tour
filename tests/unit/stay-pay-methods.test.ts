// @vitest-environment happy-dom
import type { Id } from "convex/_generated/dataModel";
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GuestTransferCheck } from "@/components/pay/TransferInstructions";
import { staticImports } from "../support/static-imports";

const state = vi.hoisted(() => ({
  locale: "en",
  options: undefined as undefined | {
    transfer: { offered: boolean; blocker: string | null; check: unknown };
    hosted: { card: boolean; promptpay: { offered: boolean; blocker: string | null }; processing: boolean };
    guestLocale: string | null;
  },
  startTransfer: vi.fn(),
  markSent: vi.fn(),
  createCheckout: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">) => (getFunctionName(ref) === "bookings/transferChecks:stayPayOptions" ? state.options : undefined),
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    if (name === "bookings/transferChecks:startTransfer") return state.startTransfer;
    if (name === "bookings/transferChecks:markTransferSent") return state.markSent;
    throw new Error(`Unexpected mutation ${name}`);
  },
  useAction: (ref: FunctionReference<"action">) => {
    const name = getFunctionName(ref);
    if (name === "bookings/payments/stripe:createCheckout") return state.createCheckout;
    throw new Error(`Unexpected action ${name}`);
  },
}));
// The screens are checked by their message keys; booking-pay-success.test.ts renders the real Pay strings.
vi.mock("use-intl", () => ({
  useLocale: () => state.locale,
  useTranslations: () => (key: string, values?: Record<string, unknown>) => (values ? `${key}:${JSON.stringify(values)}` : key),
}));

import { StayPayMethods, payRailOrder } from "@/components/pay/StayPayMethods";
import { releasedTransfer } from "@/components/pay/ReleasedTransfer";

const bookingId = "booking1" as Id<"bookings">;
const accessToken = "guest-link-token";
const check = (patch: Partial<GuestTransferCheck> = {}): GuestTransferCheck => ({
  checkId: "check1" as Id<"guestTransferChecks">, state: "reserved", amountMinor: 2_167_500, currency: "THB", reference: "MIA-2611",
  account: { bankName: "Kasikornbank", accountName: "Resort Co., Ltd.", accountNumber: "123-4-56789-0", promptPayId: "0105555123450" },
  holdUntil: Date.parse("2026-11-14T05:00:00Z"), submittedAt: null, closeReason: null, receiptNumber: null, receivedMinor: null, leftMinor: 2_167_500, ...patch,
});
// Thai QR on Stripe's page (W1a-2) stays off here unless enabled by the test.
const offer = (current: GuestTransferCheck | null, offered = true, processing = false, promptpayOffered = false) => {
  state.options = {
    transfer: { offered, blocker: offered ? null : "off", check: current },
    hosted: { card: true, promptpay: { offered: promptpayOffered, blocker: promptpayOffered ? null : "off" }, processing },
    guestLocale: null,
  };
};

let root: Root;
let host: HTMLDivElement;
const writeText = vi.fn();
const onPayByCard = vi.fn();
// The pay page's own Pay button: alone while card is the only way to pay.
const payButton = (waiting: boolean) => createElement("button", { type: "button", disabled: waiting, onClick: onPayByCard }, waiting ? "verifying" : "pay");
// The transfer screen is lazy: let its chunk load and React show it.
const render = async (props: Partial<Parameters<typeof StayPayMethods>[0]> = {}) => {
  await act(async () => root.render(createElement(StayPayMethods, { bookingId, accessToken, locale: state.locale, amountDue: 2_167_500, onPayByCard, payButton, ...props })));
  await act(async () => { await vi.dynamicImportSettled(); });
};
const buttons = () => [...host.querySelectorAll("button")];
const button = (text: string) => buttons().find(item => item.textContent?.startsWith(text));
const click = (element: Element | undefined) => act(async () => { (element as HTMLElement).click(); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  writeText.mockReset().mockResolvedValue(undefined);
  onPayByCard.mockReset();
  state.locale = "en";
  state.startTransfer.mockReset().mockResolvedValue(check());
  state.markSent.mockReset().mockResolvedValue(check({ state: "submitted" }));
  state.createCheckout.mockReset().mockResolvedValue({ url: "https://checkout.stripe.com/qr" });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("ways to pay a stay (W1a)", () => {
  it("puts bank transfer first for Thai guests and card first otherwise", async () => {
    expect(payRailOrder("th")).toEqual(["promptpay", "transfer", "card"]);
    expect(payRailOrder("en")).toEqual(["card", "promptpay", "transfer"]);
    offer(null);
    state.locale = "th";
    await render();
    expect(buttons().map(item => item.textContent)).toEqual(["transfertransferHint", "cardcardHint"]);
    state.locale = "en";
    await render();
    expect(buttons().map(item => item.textContent)).toEqual(["cardcardHint", "transfertransferHint"]);
  });

  it("shows only the page's own Pay button and a card trust row while transfer is off", async () => {
    offer(null, false);
    await render();
    expect(buttons().map(item => item.textContent)).toEqual(["pay"]);
    expect(host.querySelector("h2")).toBeNull();
    expect([...host.querySelectorAll('[data-testid="pay-trust-row"] li')].map(item => item.textContent)).toEqual(["card"]);
    await click(button("pay"));
    expect(onPayByCard).toHaveBeenCalledTimes(1);
  });

  it("355: offers no card while the server does not: the other ways alone, or whom to ask", async () => {
    offer(null);
    state.options!.hosted.card = false;
    await render();
    expect(buttons().map(item => item.textContent)).toEqual(["transfertransferHint"]);
    expect(host.querySelector('[data-testid="pay-trust-row"]')?.textContent).not.toContain("card");
    offer(check(), true);
    state.options!.hosted.card = false;
    await render();
    await click(button("transfer"));
    await render();
    expect(button("payByCard")).toBeUndefined();
    offer(null, false);
    state.options!.hosted.card = false;
    await render();
    expect(buttons()).toEqual([]);
    expect(host.querySelector('[data-testid="no-online-pay"]')?.textContent).toBe("noOnlinePay");
  });

  it("keeps Pay waiting while the ways to pay load, so nothing starts before a sent transfer is known", async () => {
    state.options = undefined;
    await render();
    expect(buttons().map(item => [item.textContent, item.disabled])).toEqual([["verifying", true]]);
    expect(state.startTransfer).not.toHaveBeenCalled();
  });

  it("names every offered way to pay in the trust row", async () => {
    offer(null);
    await render();
    expect([...host.querySelectorAll('[data-testid="pay-trust-row"] li')].map(item => item.textContent)).toEqual(["transfer", "card"]);
  });

  it("keeps the transfer screen and its QR libraries out of everything the pay page loads up front", () => {
    const upFront = staticImports("src/start-app/routes/{-$locale}.booking.pay.tsx");
    expect(upFront.files).toContain("src/components/pay/StayPayMethods.tsx");
    expect(upFront.files.filter(file => /\/(TransferInstructions\.tsx|thai-qr\.ts)$/.test(file))).toEqual([]);
    expect(upFront.packages).not.toContain("qrcode-generator");
    // The walk does find them behind the lazy import, so a static import anywhere above would fail this.
    const lazy = staticImports("src/components/pay/TransferInstructions.tsx");
    expect(lazy.files).toContain("src/lib/booking/thai-qr.ts");
    expect(lazy.packages).toContain("qrcode-generator");
  });

  it("starts nothing new while Stripe is still confirming a payment", async () => {
    offer(null, true, true);
    await render();
    expect(host.querySelector('[role="status"]')?.textContent).toBe("processing");
    expect(buttons()).toHaveLength(0);
  });

  it("copies the exact amount and account digits, shows the QR and marks the transfer sent", async () => {
    offer(check());
    await render();
    await click(button("transfer"));
    await act(async () => { await vi.dynamicImportSettled(); });
    await click(host.querySelector('[aria-label="copy amount"]')!);
    expect(writeText).toHaveBeenLastCalledWith("21675.00");
    await click(host.querySelector('[aria-label="copy accountNumber"]')!);
    expect(writeText).toHaveBeenLastCalledWith("1234567890");
    await click(host.querySelector('[aria-label="copy reference"]')!);
    expect(writeText).toHaveBeenLastCalledWith("MIA-2611");
    expect(host.querySelector('svg[role="img"] path')?.getAttribute("d")).toMatch(/^M\d/);
    expect(host.textContent).toContain(`sendBy:`);
    await click(button("sent"));
    expect(state.markSent).toHaveBeenCalledWith({ bookingId, accessToken, checkId: "check1" });
    // Card stays open until the guest sends.
    expect(button("payByCard")).toBeDefined();
  });

  it("never steers a guest to card when recording a sent transfer fails", async () => {
    offer(check());
    state.markSent.mockRejectedValue(new Error("offline"));
    await render();
    await click(button("transfer"));
    await act(async () => { await vi.dynamicImportSettled(); });
    await click(button("sent"));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("sentError");
  });

  it("shows no QR without a PromptPay ID", async () => {
    offer(check({ account: { ...check().account, promptPayId: null } }));
    await render();
    await click(button("transfer"));
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(host.querySelector("svg[role=img]")).toBeNull();
    expect(host.textContent).toContain("accountNumber");
  });

  it("hides the card once the transfer is sent, and shows the till receipt once staff confirm it", async () => {
    offer(check({ state: "submitted", submittedAt: Date.parse("2026-11-14T04:00:00Z") }));
    await render();
    // Their dates wait for a person, so no time is promised.
    expect(host.textContent).toContain("checkingStay");
    expect(host.textContent).not.toContain("checking:");
    // No second way to pay by card while staff check the transfer (the page's own Pay button included).
    expect(button("card")).toBeUndefined();
    expect(button("pay")).toBeUndefined();
    expect(button("sent")).toBeUndefined();
    offer(check({ state: "confirmed", receiptNumber: "R-000042", receivedMinor: 2_167_500, leftMinor: 0 }));
    await render();
    expect(host.textContent).toBe('confirmed:{"receipt":"R-000042"}');
  });

  it("says what a short transfer paid and what is left, with the ways to pay the rest", async () => {
    offer(check({ state: "confirmed", receivedMinor: 2_000_000, leftMinor: 167_500 }));
    await render({ amountDue: 167_500 });
    expect(host.querySelector('[role="status"]')?.textContent).toBe('partPaid:{"received":"฿20,000","left":"฿1,675"}');
    await click(button("transfer"));
    expect(state.startTransfer).toHaveBeenCalledWith({ bookingId, accessToken });
    expect(button("card")).toBeDefined();
    // Card alone: the page's own Pay button, with the same words.
    offer(check({ state: "confirmed", receivedMinor: 2_000_000, leftMinor: 167_500 }), false);
    await render({ amountDue: 167_500 });
    expect(host.textContent).toContain("partPaid:");
    expect(button("pay")).toBeDefined();
  });

  it("offers the ways to pay without naming money when the payment was cancelled since", async () => {
    offer(check({ state: "confirmed", receivedMinor: 0, leftMinor: 2_167_500 }));
    await render();
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(button("transfer")).toBeDefined();
  });

  it("tells a guest with another transfer waiting to wait for our answer or contact us", async () => {
    const refused = new ConvexError({ code: "another_waiting", message: "Server words" });
    state.startTransfer.mockRejectedValue(refused);
    offer(null);
    await render();
    await click(button("transfer"));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("anotherWaiting");
    // The details were already open when the other one was sent.
    state.markSent.mockRejectedValue(refused);
    offer(check());
    await render();
    await click(button("transfer"));
    await act(async () => { await vi.dynamicImportSettled(); });
    await click(button("sent"));
    expect([...host.querySelectorAll('[role="alert"]')].map(item => item.textContent)).toContain("anotherWaiting");
  });

  it("explains a closed transfer up front unless the guest chose card, while it still concerns what the stay owes", () => {
    const due = 2_167_500;
    const sent = { submittedAt: Date.parse("2026-11-14T04:00:00Z") };
    const shown = (patch: Partial<GuestTransferCheck>, amountDue = due) => releasedTransfer(check(patch), amountDue) !== null;
    expect(shown({ state: "closed", closeReason: "not_found", ...sent })).toBe(true);
    expect(shown({ state: "closed", closeReason: "deadline", ...sent })).toBe(true);
    // Paid another way since, then owing again: an old matter.
    expect(shown({ state: "closed", closeReason: "not_found", ...sent }, 300_000)).toBe(false);
    // Closed at "I've sent it" itself, before `submittedAt` is written, because the amount changed.
    expect(shown({ state: "closed", closeReason: "stay_changed" }, 1_800_000)).toBe(true);
    // The clock closed bank details the guest never marked sent: they may have paid in their banking app.
    expect(shown({ state: "closed", closeReason: "not_sent" })).toBe(true);
    expect(shown({ state: "closed", closeReason: "not_sent" }, 300_000)).toBe(false);
    // They chose card on purpose.
    expect(shown({ state: "closed", closeReason: "card_chosen" })).toBe(false);
    expect(shown({ state: "submitted", ...sent })).toBe(false);
    expect(releasedTransfer(null, due)).toBeNull();
  });

  it("on Bank transfer, explains details closed for card and lets the guest try again or pay by card", async () => {
    offer(check({ state: "closed", closeReason: "card_chosen" }));
    await render();
    await click(button("transfer"));
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(state.startTransfer).not.toHaveBeenCalled();
    expect(host.textContent).toContain("closed.card_chosen");
    await click(button("tryAgain"));
    expect(state.startTransfer).toHaveBeenCalledTimes(1);
  });

  it.each(["terms_changed", "stay_range_changed"] as const)(
    "invokes onTermsChanged instead of a generic error when transfer or Thai QR refuses with %s",
    async (code) => {
      const onTermsChanged = vi.fn();
      offer(null, true, false, true);
      state.startTransfer.mockRejectedValueOnce(new ConvexError({ code }));
      state.createCheckout.mockRejectedValueOnce(new ConvexError({ code }));
      await render({ onTermsChanged });

      await click(button("transfer"));
      expect(onTermsChanged).toHaveBeenCalledTimes(1);
      expect(host.querySelector('[role="alert"]')).toBeNull();

      await click(button("promptpay"));
      expect(onTermsChanged).toHaveBeenCalledTimes(2);
      expect(host.querySelector('[role="alert"]')).toBeNull();
    },
  );
});
