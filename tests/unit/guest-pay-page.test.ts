// @vitest-environment happy-dom
import { getFunctionName, type FunctionReference } from "convex/server";
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ConvexError } from "convex/values";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import type { GuestPayOkView, GuestPayServerView } from "@/components/pay/GuestPayPage";

const state = vi.hoisted(() => ({
  locale: "en" as "en" | "th",
  view: undefined as GuestPayServerView | undefined,
  startGateway: vi.fn(),
  startTransfer: vi.fn(),
  markTransferSent: vi.fn(),
  cancelOpenAttempt: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">) => (getFunctionName(ref) === "pos/guestPay:view" ? state.view : undefined),
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    if (name === "pos/guestPay:startTransfer") return state.startTransfer;
    if (name === "pos/guestPay:markTransferSent") return state.markTransferSent;
    throw new Error(`Unexpected mutation ${name}`);
  },
  useAction: (ref: FunctionReference<"action">) => {
    const name = getFunctionName(ref);
    if (name === "pos/guestPay:startGateway") return state.startGateway;
    if (name === "pos/guestPay:cancelOpenAttempt") return state.cancelOpenAttempt;
    throw new Error(`Unexpected action ${name}`);
  },
}));

vi.mock("use-intl", async (importOriginal) => {
  const intl = await importOriginal<typeof import("use-intl")>();
  return {
    ...intl,
    useLocale: () => state.locale,
  };
});

import { GuestPayPage } from "@/components/pay/GuestPayPage";
import { formatCountdown, QrWaiting } from "@/components/pay/QrWaiting";
import { orderPayChoices } from "@/components/pay/PaySheet";
import { formatMoney } from "@/shared/format";
import { usesFloatingChatOnMobile } from "@/lib/chat/navigation";

const QR_DATA = "00020101021229370016A0000006770101110213010555512345053037645406600.005802TH6304ABCD";

function okView(patch: Partial<GuestPayOkView> = {}): GuestPayOkView {
  return {
    state: "ok",
    scope: "bill_pay",
    revision: 3,
    orderNumber: 10042,
    currency: "THB",
    dueMinor: 60000,
    subtotalMinor: 60000,
    discountMinor: 0,
    vatMinor: 3925,
    locale: "en",
    payerFirstName: "Maya",
    lines: [{ key: "line-0", kind: "service", label: "Thai Massage 90m", qty: 1, amountMinor: 60000 }],
    choices: [
      { method: "card", providerId: "stripe", mode: "hosted" },
      { method: "promptpay", providerId: "stripe", mode: "embedded" },
      { method: "transfer", providerId: null, mode: "embedded" },
    ],
    phase: "ready",
    closedReason: null,
    deskCollecting: false,
    activeAttempt: null,
    transferCheck: null,
    paid: null,
    refund: null,
    ...patch,
  };
}

let root: Root;
let host: HTMLDivElement;
const writeText = vi.fn();

const renderPage = async (token = "a".repeat(43)) => {
  const messages = state.locale === "th" ? th : en;
  const intlProps = { locale: state.locale, messages, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>;
  await act(async () => {
    root.render(createElement(IntlProvider, intlProps, createElement(GuestPayPage, { token })));
  });
};

const click = (el: Element | null | undefined) =>
  act(async () => {
    (el as HTMLElement).click();
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  writeText.mockReset().mockResolvedValue(undefined);
  state.locale = "en";
  state.view = undefined;
  state.startGateway.mockReset().mockResolvedValue({
    attemptKey: "gp-1", state: "presented", method: "promptpay", mode: "embedded", amountMinor: 60000, currency: "THB", holdUntil: Date.now() + 900_000,
    presentation: { kind: "qr", data: QR_DATA, validUntil: Date.now() + 900_000 },
  });
  state.startTransfer.mockReset().mockResolvedValue({});
  state.markTransferSent.mockReset().mockResolvedValue({});
  state.cancelOpenAttempt.mockReset().mockResolvedValue({ status: "released" });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("GuestPayPage and shared pay components (W1b-3)", () => {
  it("formats integer minor units and countdowns accurately, and hides floating mobile chat on /pay/*", () => {
    expect(formatMoney(60000, "THB", { locale: "en" })).toBe("฿600");
    expect(formatMoney(2167550, "THB", { locale: "en" })).toBe("฿21,675.50");
    expect(formatCountdown(900_000)).toBe("15:00");
    expect(formatCountdown(59_000)).toBe("00:59");
    expect(formatCountdown(3_661_000)).toBe("1:01:01");
    expect(formatCountdown(-5000)).toBe("00:00");
    expect(usesFloatingChatOnMobile("/pay/abc")).toBe(false);
    expect(usesFloatingChatOnMobile("/th/pay/abc")).toBe(false);
    expect(usesFloatingChatOnMobile("/services")).toBe(true);
  });

  it("renders loading, fail-closed unavailable, and low-information pay-only bill view", async () => {
    await renderPage();
    expect(host.querySelector('[data-testid="guest-pay-loading"]')).not.toBeNull();

    state.view = { state: "unavailable" };
    await renderPage();
    expect(host.querySelector('[data-testid="guest-pay-unavailable"]')).not.toBeNull();
    expect(host.textContent).toContain("This payment link no longer works");

    state.view = okView({ discountMinor: 5000, subtotalMinor: 65000, dueMinor: 60000 });
    await renderPage();
    expect(host.querySelector('[data-testid="guest-pay-first-name"]')?.textContent).toBe("For Maya");
    expect(host.textContent).toContain("Bill #10042");
    expect(host.textContent).toContain("Thai Massage 90m");
    expect(host.querySelector('[data-testid="pay-discount-line"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="guest-pay-total"]')?.textContent).toBe("฿600");
    // English puts card first; Thai puts PromptPay first.
    expect(orderPayChoices(okView().choices, "en").map((c) => c.method)).toEqual(["card", "promptpay", "transfer"]);
    expect(orderPayChoices(okView().choices, "th").map((c) => c.method)).toEqual(["promptpay", "transfer", "card"]);
    const radios = [...host.querySelectorAll('[role="radio"]')];
    expect(radios.map((el) => el.getAttribute("data-testid"))).toEqual(["pay-choice-card", "pay-choice-promptpay", "pay-choice-transfer"]);
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
    // TrustRow names the real offered methods only.
    expect([...host.querySelectorAll('[data-testid="pay-trust-row"] li')].map((el) => el.textContent)).toEqual(["Bank transfer", "Thai QR (PromptPay)", "Card"]);
  });

  it("starts embedded PromptPay from PaySheet + StickyPayBar, handles QR countdown expiry, copy, save, and conditional fallback", async () => {
    vi.useFakeTimers();
    const baseNow = Date.parse("2026-12-09T10:00:00Z");
    vi.setSystemTime(baseNow);

    // 1. Choose Thai QR and click Pay on StickyPayBar.
    state.view = okView();
    await renderPage();
    await click(host.querySelector('[data-testid="pay-choice-promptpay"]'));
    expect(host.querySelector('[data-testid="pay-choice-promptpay"]')?.getAttribute("aria-checked")).toBe("true");
    await click(host.querySelector('[data-testid="guest-pay-submit"]'));
    expect(state.startGateway).toHaveBeenCalledWith(expect.objectContaining({ method: "promptpay", mode: "embedded", locale: "en" }));

    // 2. Reload / live view shows active embedded QR with countdown, copy, save, and ONLY server-offered fallbacks.
    const validUntil = baseNow + 90_000;
    state.view = okView({
      phase: "processing",
      presentationUntil: validUntil,
      // Only card is offered as fallback here (transfer omitted -> no transfer fallback button!).
      choices: [
        { method: "promptpay", providerId: "stripe", mode: "embedded" },
        { method: "card", providerId: "stripe", mode: "hosted" },
      ],
      activeAttempt: {
        attemptKey: "gp-qr-1", method: "promptpay", mode: "embedded", state: "presented",
        amountMinor: 60000, currency: "THB", holdUntil: validUntil,
        presentation: { kind: "qr", data: QR_DATA, validUntil }, recoveringPresentation: false,
      },
    });
    await renderPage();
    expect(host.querySelector('[data-testid="qr-waiting"] svg[role="img"] path')?.getAttribute("d")).toMatch(/^M\d/);
    expect(host.querySelector('[data-testid="qr-countdown"]')?.textContent).toContain("01:30");

    // Copy amount copies exact decimal baht amount and updates button + polite live region.
    await click(host.querySelector('[data-testid="qr-copy-amount-button"]'));
    expect(writeText).toHaveBeenCalledWith("600.00");
    expect(host.textContent).toContain("Amount copied to clipboard.");

    // Save QR image works via canvas download (same-device save) and announces saved.
    const originalCreate = document.createElement.bind(document);
    const clickSpy = vi.fn();
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      const el = originalCreate(tag);
      if (tag === "canvas") {
        Object.assign(el, {
          getContext: () => ({ fillStyle: "", fillRect: vi.fn(), setTransform: vi.fn(), fill: vi.fn() }),
          toBlob: (cb: (b: Blob | null) => void) => cb(new Blob(["png"], { type: "image/png" })),
        });
      }
      if (tag === "a") Object.assign(el, { click: clickSpy });
      return el;
    }) as typeof document.createElement);
    vi.stubGlobal("URL", { createObjectURL: () => "blob:qr", revokeObjectURL: vi.fn() });
    await click(host.querySelector('[data-testid="qr-save-button"]'));
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("QR image saved");

    // Conditional fallback: card link shown, transfer link NOT shown.
    const fallbackLinks = host.querySelector('[data-testid="qr-fallback-links"]');
    expect(fallbackLinks?.textContent).toContain("Pay by card instead");
    expect(fallbackLinks?.textContent).not.toContain("Pay by bank transfer");

    // Clicking fallback cancels open attempt first; if server says busy, never starts a second charge.
    state.cancelOpenAttempt.mockResolvedValueOnce({ status: "busy" });
    state.startGateway.mockClear();
    await click(fallbackLinks?.querySelector("button"));
    expect(state.cancelOpenAttempt).toHaveBeenCalledWith({ token: "a".repeat(43), attemptKey: "gp-qr-1" });
    expect(state.startGateway).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("checking the previous payment");

    // Countdown reaches 0 before server closes: QR hides and announces checking ONCE (no duplicate live regions).
    await act(async () => {
      vi.advanceTimersByTime(91_000);
    });
    expect(host.querySelector('[data-testid="qr-waiting"] svg[role="img"]')).toBeNull();
    expect(host.querySelector('[data-testid="qr-expired-checking"]')?.textContent).toContain("checking whether a payment came through");
    expect(host.querySelectorAll('[data-testid="qr-waiting"] [aria-live="polite"]')).toHaveLength(1);
  });

  it("shows calm copy and server-offered fallback links when a hosted checkout is still open, and allows paying after a late-money refund", async () => {
    state.view = okView({
      phase: "processing",
      choices: [
        { method: "card", providerId: "stripe", mode: "hosted" },
        { method: "transfer", providerId: null, mode: "embedded" },
      ],
      activeAttempt: {
        attemptKey: "gp-hosted-1",
        method: "card",
        mode: "hosted",
        state: "presented",
        amountMinor: 60000,
        currency: "THB",
        holdUntil: Date.now() + 3_600_000,
        presentation: { kind: "redirect", href: "https://checkout.stripe.com/c/pay/cs_open" },
        recoveringPresentation: false,
      },
    });
    await renderPage();
    expect(host.textContent).toContain("Your payment page is still open");
    expect(host.textContent).not.toContain("please don't pay again");
    const hostedFallbacks = host.querySelector('[data-testid="hosted-fallback-links"]');
    expect(hostedFallbacks?.textContent).toContain("Pay by bank transfer");
    expect(hostedFallbacks?.textContent).not.toContain("Pay by card instead");
    await click(hostedFallbacks?.querySelector("button"));
    expect(state.cancelOpenAttempt).toHaveBeenCalledWith({ token: "a".repeat(43), attemptKey: "gp-hosted-1" });
    expect(state.startTransfer).toHaveBeenCalledTimes(1);

    // Another transfer of theirs is still with us: said in plain words, not "try again".
    state.startTransfer.mockRejectedValueOnce(new ConvexError({ code: "another_waiting", message: "Server words" }));
    state.view = okView({ choices: [{ method: "transfer", providerId: null, mode: "embedded" }] });
    await renderPage();
    await click(host.querySelector('[data-testid="sticky-pay-bar"] button'));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("still checking another bank transfer from you. Please wait for our answer");

    // Settled late-money refund on a still-draft order shows both the refund banner and fresh payment choices.
    state.view = okView({
      phase: "refunded",
      refund: { amountMinor: 60000, currency: "THB", state: "settled" },
      choices: [{ method: "transfer", providerId: null, mode: "embedded" }],
    });
    await renderPage();
    expect(host.querySelector('[data-testid="pay-result-refunded"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="pay-sheet"]')).not.toBeNull();
    expect(host.querySelector('[aria-live="polite"]')?.textContent).toContain("Payment refunded.");
  });

  it("shows recovering processing state, transitions to Paid with polite announcement, and handles closed payment_failed cleanly", async () => {
    // Webhook arrived before create reply saved -> recoveringPresentation: true.
    state.view = okView({
      phase: "processing",
      activeAttempt: {
        attemptKey: "gp-rec-1", method: "promptpay", mode: "embedded", state: "processing",
        amountMinor: 60000, currency: "THB", holdUntil: Date.now() + 600_000,
        presentation: null, recoveringPresentation: true,
      },
    });
    await renderPage();
    expect(host.querySelector('[data-testid="pay-result-processing"]')?.textContent).toContain("Preparing your payment details");

    // Server updates phase to paid -> renders Paid + receipt and announces politely.
    state.view = okView({
      phase: "paid",
      choices: [],
      paid: { receiptNumber: "R-000042", paidAt: Date.now(), method: "promptpay" },
    });
    await renderPage();
    expect(host.querySelector('[data-testid="pay-result-paid"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="pay-receipt-number"]')?.textContent).toContain("R-000042");
    expect(host.querySelector('[aria-live="polite"]')?.textContent).toContain("Payment received.");

    // Embedded Thai QR closed with payment_failed -> explains cleanly and offers fresh choices.
    state.view = okView({ phase: "closed_unpaid", closedReason: "payment_failed" });
    await renderPage();
    expect(host.querySelector('[data-testid="pay-result-closed"]')?.textContent).toContain("QR payment didn't finish");
    expect(host.querySelector('[data-testid="pay-sheet"]')).not.toBeNull();
  });

  it("reuses TransferInstructions projection on waiting_transfer, hides card switch once submitted, and handles refunds/no-methods/provider_return", async () => {
    const check = {
      state: "reserved" as const,
      amountMinor: 60000,
      currency: "THB",
      reference: "T-7K2Q9M",
      account: { bankName: "Kasikornbank", accountName: "Resort Co., Ltd.", accountNumber: "123-4-56789-0", promptPayId: "0105555123450" },
      holdUntil: Date.parse("2026-12-09T12:00:00Z"),
      submittedAt: null,
      closeReason: null,
      receiptNumber: null,
    };
    state.view = okView({
      phase: "waiting_transfer",
      transferCheck: check,
      activeAttempt: {
        attemptKey: "gp-tr-1", method: "transfer", mode: "embedded", state: "presented",
        amountMinor: 60000, currency: "THB", holdUntil: check.holdUntil, presentation: null, recoveringPresentation: false,
      },
    });
    await renderPage();
    expect(host.querySelector('[data-testid="transfer-instructions"]')).not.toBeNull();
    expect(host.textContent).toContain("T-7K2Q9M");
    // Unsent transfer offers "I've sent it" and conditional "Pay by card instead".
    const buttons = [...host.querySelectorAll("button")];
    const sentButton = buttons.find((b) => b.textContent === "I've sent it");
    expect(buttons.some((b) => b.textContent === "Pay by card instead")).toBe(true);
    await click(sentButton);
    expect(state.markTransferSent).toHaveBeenCalledWith({ token: "a".repeat(43), attemptKey: "gp-tr-1" });

    // Once submitted, card fallback is gone and status says waiting for check.
    state.view = okView({
      phase: "waiting_transfer",
      choices: [],
      transferCheck: { ...check, state: "submitted", submittedAt: Date.now() },
      activeAttempt: {
        attemptKey: "gp-tr-1", method: "transfer", mode: "embedded", state: "presented",
        amountMinor: 60000, currency: "THB", holdUntil: check.holdUntil, presentation: null, recoveringPresentation: false,
      },
    });
    await renderPage();
    expect([...host.querySelectorAll("button")].some((b) => b.textContent === "Pay by card instead")).toBe(false);
    expect(host.textContent).toContain("Waiting for us to check your transfer");

    // Refund pending, refunded, needs_help, no methods (switch off), and read-only provider_return.
    state.view = okView({ phase: "refund_pending", choices: [], refund: { amountMinor: 60000, currency: "THB", state: "pending" } });
    await renderPage();
    expect(host.querySelector('[data-testid="pay-result-refund_pending"]')).not.toBeNull();

    state.view = okView({ phase: "refunded", choices: [], refund: { amountMinor: 60000, currency: "THB", state: "settled" } });
    await renderPage();
    expect(host.querySelector('[data-testid="pay-result-refunded"]')).not.toBeNull();

    state.view = okView({ phase: "needs_help", choices: [], deskCollecting: true });
    await renderPage();
    expect(host.querySelector('[data-testid="pay-result-needs-help"]')?.textContent).toContain("Front desk is handling this bill");

    state.view = okView({ phase: "ready", choices: [] });
    await renderPage();
    expect(host.querySelector('[data-testid="pay-no-methods"]')).not.toBeNull();

    state.view = okView({ scope: "provider_return", phase: "closed_unpaid", closedReason: "provider_closed", choices: [] });
    await renderPage();
    expect(host.querySelector('[data-testid="pay-sheet"]')).toBeNull();
    expect(host.textContent).toContain("reopen the original payment link");
  });

  it("announces screenshot fallback if canvas context is unavailable during Save QR", async () => {
    const messages = en;
    const originalCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      const el = originalCreate(tag);
      if (tag === "canvas") Object.assign(el, { getContext: () => null });
      return el;
    }) as typeof document.createElement);
    const intlProps = { locale: "en", messages, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>;
    await act(async () => {
      root.render(
        createElement(
          IntlProvider,
          intlProps,
          createElement(QrWaiting, {
            amountMinor: 60000,
            currency: "THB",
            qrData: QR_DATA,
            validUntil: Date.now() + 60_000,
            fallbackChoices: [],
          }),
        ),
      );
    });
    await click(host.querySelector('[data-testid="qr-save-button"]'));
    expect(host.textContent).toContain("Take a screenshot of this code");
  });
});
