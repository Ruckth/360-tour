// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "convex/_generated/dataModel";
import { stillToCollect } from "convex/shared/orderMath";

const state = vi.hoisted(() => ({
  pages: new Map<string | null, unknown>(),
  cursors: [] as (string | null)[],
  balances: undefined as unknown,
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: { cursor?: string | null }) => {
    const name = getFunctionName(ref);
    if (name === "pos/customerHistory:customerTimeline") {
      state.cursors.push(args.cursor ?? null);
      return state.pages.get(args.cursor ?? null);
    }
    if (name === "pos/customerHistory:customerBalances") return state.balances;
    return undefined;
  },
}));

import { CustomerLedger } from "@/components/admin/customers/CustomerLedger";
import { CustomerTimeline } from "@/components/admin/customers/CustomerTimeline";
import { eventText, ledgerText, type LedgerItem, type TimelineEvent } from "@/components/admin/customers/customer-history";
import { stillToCharge } from "@/components/checkout/pay-desk-rules";
import { headerDue } from "@/components/checkout/order-due";
import type { PaymentAttemptView } from "@/components/checkout/backend";

const customerId = "cust_1" as Id<"customers">;
const at = (day: number, hour = 12) => Date.UTC(2026, 10, day, hour - 7);
const receipt = (key: string, day: number, extra: Partial<Extract<TimelineEvent, { kind: "receipt" }>> = {}): TimelineEvent => ({
  kind: "receipt", key, at: at(day), from: null, orderId: key as Id<"orders">, title: `Receipt R-0000${key}`, total: 120000, currency: "THB", refunded: 0, voided: false, noMoneyReceived: false, ...extra,
});
const stay: TimelineEvent = { kind: "stay", key: "b1", at: at(3, 0), from: null, bookingId: "b1" as Id<"bookings">, property: "Pool Villa", checkIn: "2026-11-03", checkOut: "2026-11-05", nights: 2, status: "confirmed", stayStatus: "checked_out" };
const visit: TimelineEvent = { kind: "visit", key: "v1", at: at(20), from: "Mia old", service: "Thai massage", staff: "Nok", status: "completed" };
const session: TimelineEvent = { kind: "package", key: "u1", at: at(19), from: null, change: "use", label: "Spa 5", before: 4, after: 3 };
const spend: TimelineEvent = { kind: "voucher", key: "e1", at: at(2, 9), from: null, change: "spend", label: "Birthday gift", before: 300000, after: 120000 };
const merged: TimelineEvent = { kind: "profile", key: "r1", at: at(1, 8), from: null, change: "merged", other: { id: "cust_0", name: "Mia old", into: false }, movedOrders: 3, movedStays: 1 };
const ledgerItem = (extra: Partial<LedgerItem>) => ({
  kind: "package", id: "g1", label: "Spa 5", branch: "Main", balance: 3, total: 5, state: "active", expiresAt: at(10), validThrough: at(10) - 1, expiringSoon: false, lastUsedAt: at(2), from: null, ...extra,
}) as LedgerItem;

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(state, { pages: new Map(), cursors: [], balances: undefined });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === label);

describe("Timeline", () => {
  const render = () => act(async () => root.render(createElement(CustomerTimeline, { customerId })));

  it("groups the server's newest-first events by month, with links to bookings and receipts", async () => {
    state.pages.set(null, { events: [visit, session, receipt("12", 5, { refunded: 30000 }), stay, spend, merged, receipt("13", 1, { voided: true, noMoneyReceived: true })], next: null, partial: false });
    await render();
    expect([...document.querySelectorAll("h4")].map((h) => h.textContent)).toEqual(["November 2026"]);
    const rows = [...document.querySelectorAll("li")].map((li) => li.textContent);
    expect(rows[0]).toContain("Thai massage");
    expect(rows[0]).toContain("With Nok · Completed");
    expect(rows[0]).toContain("From merged profile Mia old");
    expect(rows[1]).toContain("Session used · 4 → 3 sessions left");
    expect(rows[2]).toContain("Paid · ฿300 refunded");
    expect(rows[2]).toContain("฿1,200");
    expect(rows[4]).toContain("Voucher used · ฿3,000 → ฿1,200 left");
    expect(rows[5]).toContain("Mia old merged into this profile");
    expect(rows[5]).toContain("3 orders and 1 stay moved");
    expect(rows[6]).toContain("Voided · no money received");
    expect(eventText(receipt("14", 1, { refunded: null })).detail).toBe("Paid · refunds couldn't be read here");
    const links = [...document.querySelectorAll("a")];
    expect(links.map((a) => [a.getAttribute("aria-label"), a.getAttribute("href")])).toEqual([
      ["Open receipt: Receipt R-000012", "/admin/checkout?order=12"],
      ["Open booking: Stay at Pool Villa", "/admin/hotel?booking=b1"],
      ["Open receipt: Receipt R-000013", "/admin/checkout?order=13"],
    ]);
    // One page only: no paging controls.
    expect(button("Older")).toBeUndefined();
  });

  it("pages with fixed cursors: Older asks for the next page, Newer goes back, and focus moves to the heading", async () => {
    state.pages.set(null, { events: [receipt("1", 20)], next: "123:0", partial: false });
    state.pages.set("123:0", { events: [receipt("2", 10)], next: null, partial: true });
    await render();
    expect(button("Newer")?.disabled).toBe(true);
    await act(async () => button("Older")!.click());
    expect(state.cursors.at(-1)).toBe("123:0");
    expect(document.body.textContent).toContain("Page 2");
    expect(document.body.textContent).toContain("Receipt R-00002");
    expect(document.body.textContent).toContain("some events on this page may be missing");
    expect(document.activeElement?.textContent).toBe("Timeline");
    expect(button("Older")?.disabled).toBe(true);
    await act(async () => button("Newer")!.click());
    expect(state.cursors.at(-1)).toBeNull();
    expect(document.body.textContent).toContain("Receipt R-00001");
  });

  it("says when it is loading and when there is no history yet", async () => {
    await render();
    expect(document.querySelector('[role="status"]')?.textContent).toBe("Loading history");
    state.pages.set(null, { events: [], next: null, partial: false });
    await render();
    expect(document.body.textContent).toContain("No history yet.");
  });

  it("names the profile a merge went into when it was a merged-in one", () => {
    const merge = { kind: "profile" as const, key: "r2", at: at(1), change: "merged", other: { id: "cust_a", name: "Mia A", into: false }, movedOrders: 1, movedStays: 0 };
    expect(eventText({ ...merge, from: "Mia B" }).title).toBe("Mia A merged into Mia B");
    expect(eventText({ ...merge, from: null }).title).toBe("Mia A merged into this profile");
  });

  it("words stay link changes by who made them", () => {
    const link = { kind: "link" as const, key: "c1", at: at(1), from: null, bookingId: "b1" as Id<"bookings">, property: "Pool Villa", checkIn: "2026-11-03", checkOut: "2026-11-05" };
    expect(eventText({ ...link, change: "linked", linkedHere: true, source: "auto" }).title).toBe("Stay linked from matching contact");
    expect(eventText({ ...link, change: "merged", linkedHere: true, source: "staff" }).title).toBe("Stay moved here by a merge");
    expect(eventText({ ...link, change: "unlinked", linkedHere: false, source: "staff" }).title).toBe("Stay unlinked");
  });
});

describe("Packages & vouchers", () => {
  const render = () => act(async () => root.render(createElement(CustomerLedger, { customerId })));

  it("lists what is left, when each ends and was last used, marking those ending within 30 days", async () => {
    state.balances = {
      items: [
        ledgerItem({ expiringSoon: true, from: "Mia old" }),
        ledgerItem({ kind: "voucher", id: "v1", label: "Birthday gift", balance: 120000, total: 300000, validThrough: null, expiresAt: null, lastUsedAt: null }),
        ledgerItem({ id: "g2", balance: 0, state: "used" }),
        ledgerItem({ kind: "voucher", id: "v2", label: "Held gift", balance: 30000, total: 30000, state: "held" }),
      ],
      summary: { voucherBalance: 120000, sessions: 3, instruments: 2, expiringSoon: 1, incomplete: false }, partial: true,
    };
    await render();
    const rows = [...document.querySelectorAll("li")].map((li) => li.textContent);
    expect(rows[0]).toContain("Spa 5");
    expect(rows[0]).toContain("Ends within 30 days");
    expect(rows[0]).toContain("3 of 5 sessions left");
    expect(rows[0]).toContain("Valid through");
    expect(rows[0]).toContain("Last used");
    expect(rows[0]).toContain("From merged profile Mia old");
    expect(rows[1]).toContain("฿1,200 of ฿3,000 left");
    expect(rows[1]).toContain("No end date · Not used yet");
    expect(rows[2]).toContain("Used up");
    expect(rows[2]).not.toContain("Ends within 30 days");
    expect(rows[3]).toContain("Held for a return");
    expect(rows[3]).toContain("฿300 of ฿300 left");
    expect(document.body.textContent).toContain("Not every package or voucher could be read");
  });

  it("says when it is loading and when there is nothing", async () => {
    await render();
    expect(document.querySelector('[role="status"]')?.textContent).toBe("Loading packages and vouchers");
    state.balances = { items: [], summary: { voucherBalance: 0, sessions: 0, instruments: 0, expiringSoon: 0, incomplete: false }, partial: false };
    await render();
    expect(document.body.textContent).toContain("No packages or vouchers on this profile.");
  });

  it("says an ended item ended rather than is valid", () => {
    expect(ledgerText(ledgerItem({ state: "expired" })).ends).toMatch(/^Ended /);
  });
});

describe("Still to charge", () => {
  it("is the shared rule the Customers Unpaid amount uses", () => {
    const attempt = {
      status: "collecting", due: 60000, vouchers: [{ voucherId: "v", maskedCode: "", paid: 5000, goodwill: 1000 }],
      legs: [{ key: "a", direction: "collect", method: "card", amount: 20000, state: "taken" }, { key: "b", direction: "collect", method: "cash", amount: 34000, state: "planned" }],
    } as unknown as PaymentAttemptView;
    expect(stillToCharge(attempt, 60000)).toBe(34000);
    expect(stillToCharge(attempt, 60000)).toBe(stillToCollect(60000, attempt.vouchers, attempt.legs));
    expect(stillToCharge(null, 60000)).toBe(60000);
  });
});

describe("Checkout header while paying", () => {
  const view = (attempt: Record<string, unknown> | null) => ({ totals: { due: 50000 }, paymentAttempt: attempt }) as unknown as Parameters<typeof headerDue>[0];
  it("shows one remainder with Checkout's pay panel and the Customers Unpaid amount: vouchers and taken parts off", () => {
    // ฿500 bill, ฿125.01 from a voucher, ฿100 already taken by card: ฿274.99 left, not ฿400.
    // getOrder sends the vouchers' total only; the pay panel (its owning till) has each voucher.
    const attempt = { status: "collecting", due: 50000, voucherAmount: 12501, legs: [{ key: "a", method: "card", amount: 10000, state: "taken" }, { key: "b", method: "cash", amount: 27499, state: "planned" }] };
    expect(headerDue(view(attempt))).toEqual({ due: 27499, part: true });
    const panel = { ...attempt, vouchers: [{ voucherId: "v", maskedCode: "", paid: 12501, goodwill: 0 }], legs: attempt.legs.map((leg) => ({ ...leg, direction: "collect" })) };
    expect(headerDue(view(attempt)).due).toBe(stillToCharge(panel as unknown as PaymentAttemptView, 50000));
    expect(headerDue(view(null))).toEqual({ due: 50000, part: false });
    expect(headerDue(view({ ...attempt, status: "recovering" }))).toEqual({ due: 50000, part: false });
  });
});
