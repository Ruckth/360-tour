// @vitest-environment happy-dom
import { act, createElement, type ComponentProps, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IntlProvider } from "use-intl";
import { ServiceCardBooking } from "@/components/services/ServiceCardBooking";
import { ServicePayClient } from "@/components/services/ServicePayClient";
import { DEFAULT_RANGE_CANCELLATION } from "convex/shared/rangedPrice";
import th from "../../messages/th.json";

const convex = vi.hoisted(() => ({ query: vi.fn(), action: vi.fn() }));
vi.mock("convex/react", () => ({ useConvex: () => convex }));
vi.mock("@/platform/link", () => ({ default: "a" }));

const conditions = "ราคาขึ้นอยู่กับน้ำมันที่เลือก";
const offer = { version: "offer-v1", minimum: 90000, maximum: 120000, deposit: 30000, currency: "THB", conditions };
const appointment = {
  _id: "a1", payState: "deposit_payable", serviceName: "นวดอโรมา", durationMin: 60,
  start: Date.UTC(2026, 11, 14, 8), holdExpiresAt: Date.UTC(2026, 11, 14, 7),
  confirmationCode: "SVC-1", currency: "THB", revision: 3, offerChanged: true,
  offer: { ...offer, dueNow: offer.deposit, cancellationPolicy: DEFAULT_RANGE_CANCELLATION },
  payments: [], refunds: [], money: { net: 0, owed: 0, surplus: 0 },
};
const intl = { locale: "th", messages: th, children: null } satisfies ComponentProps<typeof IntlProvider>;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  convex.query.mockReset();
  convex.action.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const show = (node: ReactElement) => act(async () => root.render(createElement(IntlProvider, intl, node)));
const button = (name: string) => Array.from(host.querySelectorAll("button")).find(item => item.textContent === name);

it("shows the Thai card deposit and explains how the final amount and cancellation are determined", async () => {
  await show(createElement(ServiceCardBooking, {
    locale: "th", t: th.ServiceCatalog,
    service: { name: "นวดอโรมา", slug: "aroma", durationMin: 60, price: offer.minimum, currency: "THB", rangedPrice: offer },
  }));
  expect(host.textContent).toContain("มัดจำ ฿300 เพื่อจอง · ฿900–฿1,200");
  expect(host.textContent).toContain(conditions);
  expect(host.textContent).toContain(th.ServicePayment.defaultCancellation);
  expect(host.textContent).not.toContain(DEFAULT_RANGE_CANCELLATION);
});

it("shows Thai service payment terms and warns about a revised offer before enabling the deposit", async () => {
  convex.query.mockResolvedValue(appointment);
  await show(createElement(ServicePayClient, { appointmentId: "a1", accessToken: "secret" }));
  const pay = th.Booking.stayPayDeposit.replace("{amount}", "฿300");
  expect(host.querySelector("h1")?.textContent).toBe(th.ServicePayment.payDepositTitle);
  expect(host.querySelector('[data-testid="service-range-disclosure"]')?.textContent).toContain(conditions);
  expect(host.textContent).toContain(th.ServicePayment.defaultCancellation);
  expect(host.textContent).toContain(th.ServicePayment.changed);
  expect(button(pay)?.disabled).toBe(true);
  await act(async () => host.querySelector<HTMLInputElement>("#service-range-agree")!.click());
  expect(button(pay)?.disabled).toBe(false);
  expect(convex.action).not.toHaveBeenCalled();
});

it("shows the applied condition, remaining balance and refund state in Thai", async () => {
  convex.query.mockResolvedValue({
    ...appointment, payState: "balance_payable", rangeFinal: { price: 110000, condition: "เลือกน้ำมันพรีเมียม" }, finalTotal: 110000,
    payments: [{ kind: "deposit", method: "stripe", amount: 30000, currency: "THB" }],
    refunds: [{ status: "pending", reason: "คืนยอดชำระเกิน", method: "stripe", amount: 5000, currency: "THB" }],
    money: { net: 30000, owed: 80000, surplus: 0 },
  });
  await show(createElement(ServicePayClient, { appointmentId: "a1", accessToken: "secret" }));
  expect(host.textContent).toContain("เงื่อนไขที่ใช้: เลือกน้ำมันพรีเมียม");
  expect(host.textContent).toContain("เงินมัดจำ (Stripe)");
  expect(host.textContent).toContain(th.ServicePayment.pending);
  expect(button(th.Booking.stayPayBalance.replace("{amount}", "฿800"))?.disabled).toBe(false);
});

it("checks a provider return without offering to charge the deposit again", async () => {
  convex.query.mockResolvedValueOnce(appointment).mockResolvedValue({
    ...appointment,
    payState: "awaiting_final_price",
    money: { net: 30000, owed: 0, surplus: 0 },
    payments: [{ kind: "deposit", method: "stripe", amount: 30000, currency: "THB" }],
  });
  await show(createElement(ServicePayClient, { appointmentId: "a1", accessToken: "secret", paymentReturn: "deposit" }));
  expect(host.querySelector("h1")?.textContent).toBe(th.Booking.paymentPendingTitle);
  expect(host.querySelector("#service-range-agree")).toBeNull();
  await act(async () => button(th.Booking.checkAgain)!.click());
  expect(host.querySelector('[data-testid="service-pay-state"]')?.getAttribute("data-state")).toBe("awaiting_final_price");
  expect(button(th.Booking.checkAgain)).toBeUndefined();
  expect(convex.action).not.toHaveBeenCalled();
});

it("blocks a repeat charge on a balance return and shows the settled receipt after checking", async () => {
  const balance = {
    ...appointment,
    payState: "balance_payable",
    rangeFinal: { price: 110000, condition: conditions },
    finalTotal: 110000,
    money: { net: 30000, owed: 80000, surplus: 0 },
  };
  convex.query.mockResolvedValueOnce(balance).mockResolvedValue({
    ...balance, payState: "settled", money: { net: 110000, owed: 0, surplus: 0 },
  });
  await show(createElement(ServicePayClient, { appointmentId: "a1", accessToken: "secret", paymentReturn: "balance" }));
  expect(button(th.Booking.stayPayBalance.replace("{amount}", "฿800"))).toBeUndefined();
  await act(async () => button(th.Booking.checkAgain)!.click());
  expect(host.querySelector("h1")?.textContent).toBe(th.ServicePayment.receipt);
  expect(button(th.Booking.checkAgain)).toBeUndefined();
  expect(convex.action).not.toHaveBeenCalled();
});

it.each(["deposit", "1"] as const)("allows a subsequently issued balance on a deposit return (%s)", async paymentReturn => {
  convex.query.mockResolvedValue({
    ...appointment, payState: "balance_payable", latestCheckoutKind: "deposit", money: { net: 30000, owed: 80000, surplus: 0 },
  });
  await show(createElement(ServicePayClient, { appointmentId: "a1", accessToken: "secret", paymentReturn }));
  expect(button(th.Booking.stayPayBalance.replace("{amount}", "฿800"))?.disabled).toBe(false);
});

it("355: asks the guest to get in touch instead of showing a pay button when card is not offered", async () => {
  convex.query.mockResolvedValue({ ...appointment, cardOffered: false });
  await show(createElement(ServicePayClient, { appointmentId: "a1", accessToken: "secret" }));
  expect(host.querySelector('[data-testid="no-online-pay"]')?.textContent).toBe(th.Booking.noOnlinePay);
  expect(host.querySelectorAll("button")).toHaveLength(0);
  expect(host.querySelector("#service-range-agree")).toBeNull();
  // What it costs and until when it is kept still shows.
  expect(host.querySelector('[data-testid="service-pay-deposit"]')?.textContent).toBe("฿300");
});
