// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IntlProvider } from "@/platform/intl";
import { PayClient } from "@/components/booking/PayClient";
import en from "../../messages/en.json";

// The transfer screen's code can't load: a deploy replaced its chunk, or the connection dropped.
vi.mock("@/components/pay/TransferInstructions", () => {
  throw new Error("Failed to fetch dynamically imported module");
});

const client = vi.hoisted(() => ({ query: vi.fn(), mutation: vi.fn(), action: vi.fn() }));
const live = vi.hoisted(() => ({ payOptions: undefined as unknown }));
vi.mock("convex/react", async (importOriginal) => ({
  ...await importOriginal<typeof import("convex/react")>(),
  useConvex: () => client,
  useQuery: () => live.payOptions,
  useMutation: (ref: unknown) => (args: unknown) => client.mutation(ref, args),
  useAction: (ref: unknown) => (args: unknown) => client.action(ref, args),
}));

const booking = {
  _id: "b1", checkIn: "2030-01-10", checkOut: "2030-01-12", guests: 3, nights: 2, subtotal: 2000000, discountAmount: 0,
  customPrice: false, total: 2000000, currency: "THB", paymentStatus: "pending", status: "pending", propertyName: "Pool Villa",
  payState: "payable", amountDue: 2000000, terms: { saved: false },
};
const holdUntil = Date.parse("2030-01-01T05:00:00Z");
const options = (state: "reserved" | "submitted" | "confirmed") => ({
  transfer: {
    offered: true, blocker: null,
    check: {
      checkId: "c1", state, amountMinor: 2000000, currency: "THB", reference: "MIA-2611",
      account: { bankName: "Kasikornbank", accountName: "Resort Co., Ltd.", accountNumber: "123-4-56789-0", promptPayId: null },
      holdUntil, submittedAt: state === "reserved" ? null : holdUntil - 3_600_000, closeReason: null,
      receiptNumber: state === "confirmed" ? "R-000042" : null,
    },
  },
  hosted: { card: true, promptpay: { offered: false, blocker: "off" }, processing: false },
  guestLocale: null,
});

let root: Root;
const reload = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("location", { ...window.location, reload });
  vi.spyOn(console, "error").mockImplementation(() => {});
  client.query.mockReset().mockResolvedValue(booking);
  client.action.mockReset();
  reload.mockReset();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const show = async (node: ReactElement) => {
  // eslint-disable-next-line react/no-children-prop -- use-intl requires children in createElement props.
  await act(async () => root.render(createElement(IntlProvider, { locale: "en", messages: en, timeZone: "Asia/Bangkok", children: node })));
  await act(async () => { await vi.dynamicImportSettled(); });
};
const buttons = () => [...document.querySelectorAll("button")].map((button) => button.textContent);
const time = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(holdUntil);

it("still says a sent transfer is being checked, with a reload and no way to pay by card", async () => {
  live.payOptions = options("submitted");
  await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(en.Pay.checking.replace("{time}", time));
  expect(buttons()).toEqual([en.Pay.reload]);
  await act(async () => (document.querySelector("button") as HTMLButtonElement).click());
  expect(reload).toHaveBeenCalledTimes(1);
  expect(client.action).not.toHaveBeenCalled();
});

it("still shows the receipt for a confirmed transfer, with no button at all", async () => {
  live.payOptions = options("confirmed");
  await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(en.Pay.confirmed.replace("{receipt}", "R-000042"));
  expect(buttons()).toEqual([]);
});

it("asks for a reload when unsent transfer details can't load; card stays, since nothing was sent", async () => {
  live.payOptions = options("reserved");
  await show(createElement(PayClient, { bookingId: "b1", accessToken: "secret" }));
  const transfer = [...document.querySelectorAll("button")].find((button) => button.textContent?.startsWith(en.Pay.transfer))!;
  await act(async () => transfer.click());
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(en.Pay.loadError);
  expect(buttons()).toContain(en.Pay.reload);
  expect(client.mutation).not.toHaveBeenCalled();
});
