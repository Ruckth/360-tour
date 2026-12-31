// @vitest-environment happy-dom
import { IntlProvider } from "use-intl";
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import messages from "../../messages/display/en.json";
import { CustomerDisplay } from "@/components/display/CustomerDisplay";

const ACCOUNT = { promptPayId: "0105555123450", accountName: "Cove Company Limited" };
let amount = 40001;
const order = () => ({
  state: "order", businessName: "Cove", customerFirstName: null, orderNumber: 7, currency: "THB", promptPay: { ...ACCOUNT, amount },
  lines: [{ name: "Tea", detail: null, qty: 1, unitPrice: 60050, price: 60050, discount: 0, couponDiscount: 0, total: 60050, deposit: 0 }],
  subtotal: 60050, discount: 0, coupon: null, deposit: 0, total: 60050, vat: 3928, due: 60050, activeAt: Date.now(),
});
vi.mock("convex/react", async (importOriginal) => ({
  ...await importOriginal<typeof import("convex/react")>(),
  useMutation: () => async () => null,
  useQuery: (_ref: unknown, args: "skip" | object) => args === "skip" ? undefined : order(),
  useConvex: () => ({ connectionState: () => ({ hasEverConnected: true, isWebSocketConnected: true }), subscribeToConnectionState: () => () => undefined }),
}));
let root: Root;
const draw = () => act(async () => root.render(createElement(IntlProvider, { locale: "en", messages } as unknown as ComponentProps<typeof IntlProvider>, createElement(CustomerDisplay))));
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  window.localStorage.setItem("display-token", "device-token");
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; amount = 40001; vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("offline: the till may have cancelled or changed the part, so its QR goes at once", async () => {
  await draw();
  expect(document.querySelector('[data-testid="display-promptpay"] svg')).not.toBeNull();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await act(async () => window.dispatchEvent(new Event("offline")));
  expect(document.querySelector('[data-testid="display-promptpay"]')).toBeNull();
  // The bill itself stays, and the QR is back with the connection.
  expect(document.body.textContent).toContain("Tea");
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  await act(async () => window.dispatchEvent(new Event("online")));
  expect(document.querySelector('[data-testid="display-promptpay"] svg')).not.toBeNull();
});

it("a part of ฿1,000,000 leaves the display standing", async () => {
  amount = 100_000_000;
  await draw();
  expect(document.body.textContent).toContain("Tea");
  expect(document.querySelector('[data-testid="display-promptpay"]')).toBeNull();
});
