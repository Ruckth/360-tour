// @vitest-environment happy-dom
import type { FunctionReturnType } from "convex/server";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { api } from "convex/_generated/api";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSharedGuestMessages } from "@/lib/i18n/messages-loader";
import { loadShellData, shellRequestForPath } from "@/start-app/guest/shell-data";
import en from "../../messages/en.json";
import th from "../../messages/th.json";

type View = FunctionReturnType<typeof api.pos.receiptLinks.byToken>;

const state = vi.hoisted(() => ({ view: undefined as unknown, markOpened: vi.fn() }));
vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">) => (getFunctionName(ref) === "pos/receiptLinks:byToken" ? state.view : undefined),
  useMutation: (ref: FunctionReference<"mutation">) => {
    if (getFunctionName(ref) === "pos/receiptLinks:markOpened") return state.markOpened;
    throw new Error(`Unexpected mutation ${getFunctionName(ref)}`);
  },
}));

import { GuestReceipt } from "@/components/receipt/GuestReceipt";

const TOKEN = "Zx9-secret_token-0123456789abcdefghijklmnopq";
const receipt = (patch: Partial<Extract<View, { state: "receipt" }>> = {}): View => ({
  state: "receipt", status: "paid", businessName: "Auralis Cove Retreat", receiptNumber: 418, paidAt: Date.parse("2026-12-14T08:42:00Z"), currency: "THB",
  lines: [
    { name: "Thai massage 90", detail: null, qty: 1, unitPrice: 180000, price: 180000, discount: 0, couponDiscount: 0, total: 180000, deposit: 0 },
    { name: "Sun cream SPF50", detail: null, qty: 2, unitPrice: 39000, price: 39000, discount: 5000, couponDiscount: 0, total: 73000, deposit: 0 },
  ],
  coupon: null, total: 253000, vat: 16551, amountPaid: 253000, refunded: 0, replacementVoucher: false, ...patch,
});

let root: Root;
let missing: string[];
const page = () => document.querySelector<HTMLElement>("[data-testid=guest-receipt]")!;
const status = () => document.querySelector("[data-testid=guest-receipt-status]")?.textContent ?? "";
/** The note line under each row, by row name. */
const notes = () => Object.fromEntries([...document.querySelectorAll(".guest-receipt ul > li")].map((row) => [row.querySelector("p")?.textContent, row.querySelectorAll("p")[1]?.textContent ?? null]));
const button = (label: string) => [...document.querySelectorAll("button")].find((element) => element.textContent === label);

/** The page with exactly the messages its route's document ships (the root shell for `/<locale>/receipt/<secret>`). */
async function show(view: View | undefined, locale: "en" | "th" = "en") {
  state.view = view;
  const { messages } = loadShellData(shellRequestForPath(`${locale === "en" ? "" : `/${locale}`}/receipt/${TOKEN}`), {
    getCookie: () => undefined, getSharedGuestMessages, getResortName: () => "Auralis Cove Retreat", siteUrl: () => "https://resort.example",
  });
  // eslint-disable-next-line react/no-children-prop -- use-intl requires children in createElement props.
  await act(async () => root.render(createElement(IntlProvider, { locale, messages, timeZone: "Asia/Bangkok", onError: (error: Error) => void missing.push(error.message), children: createElement(GuestReceipt, { token: TOKEN }) })));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.markOpened = vi.fn().mockResolvedValue(null);
  missing = [];
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById("root")!);
});

afterEach(() => {
  act(() => root.unmount());
  expect(missing, "messages missing from the receipt route's payload").toEqual([]);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("guest receipt page", () => {
  it("shows a paid receipt with its rows and totals, and tells the display it was opened, once per link", async () => {
    await show(receipt());
    expect(page().dataset.state).toBe("paid");
    expect(document.querySelector("h1")?.textContent).toBe("Auralis Cove Retreat");
    expect(page().textContent).toContain("Receipt R-000418 · ");
    expect(status()).toBe("Paid ฿2,530");
    expect(page().textContent).toContain("Sun cream SPF50");
    expect(page().textContent).toContain("2 × ฿390 · ฿50 off");
    expect(page().textContent).toContain(`${en.GuestReceipt.total}฿2,530`);
    expect(page().textContent).toContain(`${en.GuestReceipt.vatIncluded}฿165.51`);
    expect(state.markOpened).toHaveBeenCalledTimes(1);
    expect(state.markOpened).toHaveBeenCalledWith({ token: TOKEN });
    await show(receipt({ refunded: 0 }));
    expect(state.markOpened).toHaveBeenCalledTimes(1);
  });

  it("says when part of it came back, and shows a full refund as refunded", async () => {
    await show(receipt({ refunded: 73000 }));
    expect(page().dataset.state).toBe("paid");
    expect(status()).toBe("Paid ฿2,530Partly refunded: ฿730");
    expect(page().textContent).toContain(`${en.GuestReceipt.refundedRow}−฿730`);

    await show(receipt({ status: "refunded", refunded: 253000 }));
    expect(page().dataset.state).toBe("refunded");
    expect(status()).toBe(`Refunded ฿2,530${en.GuestReceipt.refundedCopy}`);
  });

  it("says when a return came back as a replacement gift voucher, as the staff receipt lists it", async () => {
    await show(receipt({ status: "refunded", refunded: 253000, replacementVoucher: true }));
    expect(status()).toContain("Given back on a replacement gift voucher");
    await show(receipt({ refunded: 73000, replacementVoucher: true }));
    expect(status()).toContain("Given back on a replacement gift voucher");
  });

  it("takes a coupon off once: its share is a note on the row, apart from the staff discount, as on the display", async () => {
    await show(receipt({
      lines: [
        { name: "Thai massage 90", detail: null, qty: 1, unitPrice: 180000, price: 180000, discount: 18000, couponDiscount: 18000, total: 162000, deposit: 0 },
        { name: "Sun cream SPF50", detail: null, qty: 2, unitPrice: 39000, price: 39000, discount: 12800, couponDiscount: 7800, total: 65200, deposit: 0 },
      ],
      coupon: { code: "SPA10", saving: 25800 }, total: 227200, amountPaid: 227200,
    }));
    expect(notes()).toEqual({
      "Thai massage 90": "฿180 off with SPA10",
      "Sun cream SPF50": "2 × ฿390 · ฿50 off · ฿78 off with SPA10",
    });
    expect(page().textContent).toContain("Coupon SPA10−฿258");
  });

  it("shows a deposit, a price change and an advance applied the way the display does", async () => {
    await show(receipt({
      lines: [
        { name: "Villa night", detail: null, qty: 1, unitPrice: 500000, price: 450000, discount: 0, couponDiscount: 0, total: 450000, deposit: 100000 },
        { name: "Kayak", detail: "Half day", qty: 1, unitPrice: 80000, price: 80000, discount: 0, couponDiscount: 0, total: 80000, deposit: 30000, depositSurplus: 5000 },
      ],
      total: 530000, amountPaid: 400000,
    }));
    expect(notes()).toEqual({
      "Villa night": "Was ฿5,000 · ฿1,000 paid in advance",
      "Kayak": "Half day · ฿300 applied from advance payment · ฿50 surplus on the original deposit receipt",
    });
    expect(page().textContent).toContain("Advance payment applied−฿1,300");
    await show(receipt({ lines: [{ name: "Villa night", detail: null, qty: 1, unitPrice: 450000, price: 450000, discount: 0, couponDiscount: 0, total: 450000, deposit: 100000 }], total: 450000, amountPaid: 350000 }));
    expect(page().textContent).toContain(`${en.GuestReceipt.paidInAdvance}−฿1,000`);
  });

  it("shows a void receipt as void, its total struck through", async () => {
    await show(receipt({ status: "void" }));
    expect(page().dataset.state).toBe("void");
    expect(status()).toBe(`${en.GuestReceipt.void}${en.GuestReceipt.voidCopy}`);
    expect(page().textContent).not.toContain("Paid ฿");
    expect([...document.querySelectorAll("dd.line-through")].map((cell) => cell.textContent)).toEqual(["฿2,530"]);
  });

  it("speaks the guest's language with the route's own messages", async () => {
    await show(receipt({ status: "refunded", refunded: 253000 }), "th");
    expect(document.documentElement.textContent).toContain(th.GuestReceipt.eyebrow);
    expect(status()).toContain(th.GuestReceipt.refundedCopy);
    await show(receipt({ status: "void" }), "th");
    expect(status()).toContain(th.GuestReceipt.void);
    await show({ state: "unavailable" }, "th");
    expect(document.querySelector("h1")?.textContent).toBe(th.GuestReceipt.unavailableTitle);
  });

  it("gives a link that does not work one answer and tells nobody", async () => {
    await show({ state: "unavailable" });
    expect(page().dataset.state).toBe("unavailable");
    expect(document.querySelector("h1")?.textContent).toBe(en.GuestReceipt.unavailableTitle);
    expect(page().textContent).toContain(en.GuestReceipt.unavailableCopy);
    // "Ask the front desk" comes with ways to do it, as on a dead pay link.
    const help = [...document.querySelectorAll<HTMLAnchorElement>('[data-testid="receipt-help-links"] a')].map((link) => link.getAttribute("href"));
    expect(help).toEqual([
      "/chat", expect.stringMatching(/^https:\/\/wa\.me\/\d+$/), expect.stringMatching(/^https:\/\/line\.me\//),
      expect.stringMatching(/^mailto:/), expect.stringMatching(/^tel:\+\d+$/),
    ]);
    expect(page().textContent).not.toContain(TOKEN);
    expect(state.markOpened).not.toHaveBeenCalled();
  });

  it("waits for the receipt before telling the display anything", async () => {
    await show(undefined);
    expect(page().dataset.state).toBe("loading");
    expect(document.querySelector("[role=status]")?.textContent).toBe(en.GuestReceipt.loading);
    expect(state.markOpened).not.toHaveBeenCalled();
  });

  it("saves a PDF by printing just the receipt, and shares its text without the link where the phone can share", async () => {
    const print = vi.fn();
    vi.stubGlobal("print", print);
    await show(receipt());
    expect(button(en.GuestReceipt.share)).toBeUndefined();
    await act(async () => button(en.GuestReceipt.savePdf)!.click());
    expect(print).toHaveBeenCalledTimes(1);
    // Print CSS keeps only the receipt, black on white even in dark mode, and drops the buttons.
    const css = document.querySelector("style")?.textContent ?? "";
    expect(css).toMatch(/@media print[\s\S]*\.guest-receipt \[data-screen-only\] \{ display: none/);
    expect(css).toMatch(/\.guest-receipt \{[^}]*background: #fff !important; color: #000 !important;/);
    expect(css).toContain(".guest-receipt * { color: #000 !important; }");
    // With background graphics on, the status boxes' dark-mode fills go too.
    expect(css).toContain(".guest-receipt * { background: transparent !important; }");
    expect(document.querySelector(".guest-receipt [data-screen-only] button")).not.toBeNull();

    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "share", { configurable: true, value: share });
    act(() => root.unmount());
    root = createRoot(document.getElementById("root")!);
    await show(receipt({ refunded: 73000 }));
    await act(async () => button(en.GuestReceipt.share)!.click());
    expect(share).toHaveBeenCalledTimes(1);
    const shared = share.mock.calls[0][0] as ShareData;
    expect(shared.title).toBe("Receipt R-000418");
    expect(shared.url).toBeUndefined();
    expect(shared.text).toContain("Auralis Cove Retreat\nReceipt R-000418 · ");
    expect(shared.text).toContain("2 × Sun cream SPF50  ฿730");
    expect(shared.text).toContain("Total  ฿2,530");
    expect(shared.text).toContain("Refunded  −฿730");
    expect(shared.text).not.toContain(TOKEN);
    expect(shared.text).not.toContain("/receipt/");
    // Closing the share sheet changes nothing.
    share.mockRejectedValueOnce(Object.assign(new Error("closed"), { name: "AbortError" }));
    await act(async () => button(en.GuestReceipt.share)!.click());
    Reflect.deleteProperty(navigator, "share");
  });

  it("fits a 380 px phone: one column, wrapping long names instead of widening the page", async () => {
    await show(receipt({ lines: [{ name: "A very long spa package name that keeps going well past the width of a small phone screen", detail: null, qty: 1, unitPrice: 100, price: 100, discount: 0, couponDiscount: 0, total: 100, deposit: 0 }] }));
    expect(page().className).toContain("max-w-md");
    const name = [...document.querySelectorAll("li p")].find((element) => element.textContent?.startsWith("A very long"))!;
    expect(name.className).toContain("[overflow-wrap:anywhere]");
    expect(name.parentElement?.className).toContain("min-w-0");
  });
});
