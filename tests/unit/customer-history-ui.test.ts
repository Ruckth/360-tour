// @vitest-environment happy-dom
import { chooseOption } from "../support/select-field";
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
  options: undefined as unknown,
  adjust: vi.fn<(args: unknown) => Promise<{ balance: number }>>(async () => ({ balance: 120000 })),
  transactions: new Map<string, unknown>(),
  transactionArgs: [] as unknown[],
  timelineArgs: [] as unknown[],
  payments: undefined as unknown,
  paymentArgs: [] as unknown[],
  lens: undefined as unknown,
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: { cursor?: string | null; kind?: string | null }) => {
    const name = getFunctionName(ref);
    if (name === "pos/customerHistory:customerTransactions") {
      state.transactionArgs.push(args);
      return state.transactions.get(`${args.kind ?? "all"}:${args.cursor ?? ""}`);
    }
    if (name === "pos/customerHistory:customerTimeline") {
      state.timelineArgs.push(args);
      state.cursors.push(args.cursor ?? null);
      return state.pages.get(args.cursor ?? null);
    }
    if (name === "pos/customerHistory:customerBalances") return state.balances;
    if (name === "pos/customerCredit:creditOptions") return state.options;
    return undefined;
  },
  useMutation: () => state.adjust,
  // useQueryStatus (the lens) reads through useQueries.
  useQueries: (requests: Record<string, { query: FunctionReference<"query">; args: unknown }>) =>
    Object.fromEntries(Object.entries(requests).map(([key, request]) => {
      const name = getFunctionName(request.query);
      if (name === "pos/customers:customerLens") return [key, state.lens];
      if (name === "pos/customerHistory:customerTransactionPayments") {
        state.paymentArgs.push(request.args);
        return [key, state.payments];
      }
      return [key, undefined];
    })),
}));

import { CustomerLedger } from "@/components/admin/customers/CustomerLedger";
import { CustomerTimeline } from "@/components/admin/customers/CustomerTimeline";
import { CustomerTransactions } from "@/components/admin/customers/CustomerTransactions";
import { CustomerHistoryCard } from "@/components/admin/customers/CustomerHistoryCard";
import type { TransactionRow } from "@/components/admin/customers/customer-transactions";
import { balancesHint, balancesText, eventText, ledgerText, type LedgerItem, type TimelineEvent } from "@/components/admin/customers/customer-history";
import { readCreditDraft } from "@/components/admin/customers/CreditAdjust";
import { stillToCharge } from "@/components/checkout/pay-desk-rules";
import { headerDue } from "@/components/checkout/order-due";
import type { PaymentAttemptView } from "@/components/checkout/types";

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
  Object.assign(state, { pages: new Map(), cursors: [], balances: undefined, transactions: new Map(), transactionArgs: [], timelineArgs: [], payments: undefined, paymentArgs: [], lens: undefined });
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

  it("words tag changes with the tag's name, and names tags a merge couldn't move", () => {
    const row = { kind: "profile" as const, key: "t1", at: at(1), from: null, other: null, movedOrders: null, movedStays: null };
    expect(eventText({ ...row, change: "tag_added", tags: ["Honeymoon"] })).toEqual({ title: "Tag Honeymoon added", detail: "", amount: null });
    expect(eventText({ ...row, change: "tag_removed", tags: ["Honeymoon"] }).title).toBe("Tag Honeymoon removed");
    expect(eventText({ ...row, change: "tags_not_moved", tags: ["Vegan", "Allergy"] })).toEqual({
      title: "2 tags not moved by the merge", detail: "Vegan, Allergy · the kept customer already had 20 tags", amount: null,
    });
  });

  it("words stay link changes by who made them", () => {
    const link = { kind: "link" as const, key: "c1", at: at(1), from: null, bookingId: "b1" as Id<"bookings">, property: "Pool Villa", checkIn: "2026-11-03", checkOut: "2026-11-05" };
    expect(eventText({ ...link, change: "linked", linkedHere: true, source: "auto" }).title).toBe("Stay linked from matching contact");
    expect(eventText({ ...link, change: "merged", linkedHere: true, source: "staff" }).title).toBe("Stay moved here by a merge");
    expect(eventText({ ...link, change: "unlinked", linkedHere: false, source: "staff" }).title).toBe("Stay unlinked");
  });
});

describe("Transactions", () => {
  const head = (key: string, day: number) => ({ key, at: at(day), from: null });
  const money = { currency: "THB", inSpend: true, onBill: null };
  const rows: TransactionRow[] = [
    { kind: "stay", ...head("b9", 25), ...money, amount: 900000, paid: 270000, status: "deposit", bookingId: "b9" as Id<"bookings">, property: "Pool Villa", checkIn: "2026-11-25", checkOut: "2026-11-28", nights: 3, bookingStatus: "confirmed", stayStatus: null },
    { kind: "bill", ...head("o5", 18), ...money, inSpend: false, amount: 850000, paid: 0, status: "unpaid", orderId: "o5" as Id<"orders">, title: "Order #5", due: 850000, billState: "due", inUnpaid: true },
    { kind: "stay", ...head("b2", 10), ...money, amount: null, paid: null, status: "onBill", onBill: { orderId: "o3" as Id<"orders">, title: "Receipt R-000003" }, bookingId: "b2" as Id<"bookings">, property: "Ocean Suite", checkIn: "2026-11-10", checkOut: "2026-11-12", nights: 2, bookingStatus: "confirmed", stayStatus: "checked_out" },
    { kind: "receipt", ...head("o3", 9), ...money, amount: 320000, paid: 240000, status: "partRefunded", orderId: "o3" as Id<"orders">, title: "Receipt R-000003", voided: false, noMoneyReceived: false, refunded: 80000 },
    { kind: "credit", ...head("e1", 2), change: "issue", label: "Credit · Main", before: 0, after: 200000, reason: null },
  ];
  /** The same rows as the server sends them to a viewer without money: no amount, paid or refunded fields. */
  const trimmed = rows.map((row) => {
    const copy: Record<string, unknown> = { ...row };
    delete copy.amount;
    delete copy.paid;
    delete copy.refunded;
    return copy as TransactionRow;
  });
  const render = (canSeeMoney: boolean) => act(async () => root.render(createElement(CustomerTransactions, { customerId, money: canSeeMoney })));
  const headers = () => [...document.querySelectorAll("th")].map((th) => th.textContent);
  const cells = (label: string) => [...document.querySelectorAll(`td[data-label="${label}"]`)].map((td) => td.textContent);

  it("shows Amount and Paid, statuses, the bill a stay is on, and opens a row's payments when asked", async () => {
    state.transactions.set("all:", { rows, next: null, partial: false });
    await render(true);
    expect(headers()).toEqual(["Date", "What", "Amount", "Paid", "Status"]);
    expect(cells("Amount")).toEqual(["฿9,000", "฿8,500", "—", "฿3,200", "—"]);
    expect(cells("Paid")).toEqual(["฿2,700", "฿0", "—", "฿2,400", "—"]);
    expect(cells("Status")).toEqual(["Part paid", "Unpaid", "On bill", "฿800 refunded", "—"]);
    expect(cells("What")[2]).toContain("On Receipt R-000003");
    expect(cells("What")[4]).toContain("Credit bought · ฿0 → ฿2,000 left");
    // Ledger rows open nothing; money rows open their payments, read only once opened.
    const toggles = [...document.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")];
    expect(toggles).toHaveLength(4);
    expect(state.paymentArgs).toHaveLength(0);
    state.payments = { payments: [{ key: "p1", at: at(3), type: "payment", method: "promptpay", amount: 270000, refunded: 0, cancelled: false, onBill: null, note: null }], more: false };
    await act(async () => toggles[0].click());
    expect(toggles[0].getAttribute("aria-expanded")).toBe("true");
    expect(state.paymentArgs.at(-1)).toEqual({ customerId, kind: "stay", id: "b9" });
    expect(document.querySelector('ul[aria-label^="Payments and refunds"]')?.textContent).toContain("PromptPay");
    expect(document.querySelector('ul[aria-label^="Payments and refunds"]')?.textContent).toContain("฿2,700");
    await act(async () => toggles[0].click());
    expect(document.querySelector('ul[aria-label^="Payments and refunds"]')).toBeNull();
  });

  it("filters by kind from the first page, and pages with the filter's own cursors", async () => {
    state.transactions.set("all:", { rows, next: "c1", partial: false });
    state.transactions.set("unpaid:", { rows: [rows[1]], next: null, partial: true });
    await render(true);
    const tab = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === label)!;
    expect([...document.querySelectorAll('[role="tab"]')].map((b) => b.textContent)).toEqual(["All", "Stays", "Spa", "Bills", "Credit & packages", "Unpaid"]);
    await act(async () => button("Older")!.click());
    expect(state.transactionArgs.at(-1)).toMatchObject({ cursor: "c1", kind: null });
    await act(async () => tab("Unpaid").click());
    expect(state.transactionArgs.at(-1)).toMatchObject({ cursor: null, kind: "unpaid" });
    expect(tab("Unpaid").getAttribute("aria-selected")).toBe("true");
    expect(cells("What")).toHaveLength(1);
    expect(document.body.textContent).toContain("some transactions or amounts on this page may be missing");
  });

  it("hides Amount and Paid for a viewer without money, and an open bill shows what is due", async () => {
    state.transactions.set("all:", { rows: trimmed, next: null, partial: false });
    await render(false);
    expect(headers()).toEqual(["Date", "What", "Status"]);
    expect(document.querySelector('td[data-label="Amount"], td[data-label="Paid"]')).toBeNull();
    expect(cells("Status")).toEqual(["Part paid", "Due ฿8,500", "On bill", "Part refunded", "—"]);
    expect(document.querySelectorAll("button[aria-expanded]")).toHaveLength(0);
    expect(document.body.textContent).toContain("Amounts are hidden for your role. Open bills show what is due.");
  });

  it("notes amounts in other currencies, and says when there is nothing yet", async () => {
    state.transactions.set("all:", { rows: [{ ...rows[3], currency: "USD", inSpend: false, amount: 5000, paid: 5000, status: "paid" }], next: null, partial: false });
    await render(true);
    expect(cells("Amount")).toEqual(["$50"]);
    expect(document.body.textContent).toContain("are not added to lifetime spend");
    state.transactions.set("all:", { rows: [], next: null, partial: false });
    await render(true);
    expect(document.body.textContent).toContain("No transactions yet.");
  });

  it("keeps a refused payments read inside its row, and words deposits and voided bills", async () => {
    state.transactions.set("all:", {
      rows: [
        { ...rows[1], amount: 350000, paid: 0, due: 350000, deposits: 500000 } as TransactionRow,
        { ...rows[0], status: "billVoided", paid: 0 } as TransactionRow,
      ],
      next: null, partial: false,
    });
    await render(true);
    expect(cells("What")[0]).toContain("Open bill · after ฿5,000 in deposits");
    expect(cells("Status")).toEqual(["Unpaid", "Bill voided"]);
    state.payments = new Error("This row isn't on this customer any more. Reload the profile.");
    await act(async () => document.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click());
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Couldn't load the payments for this row");
    // The rest of the card stays.
    expect(cells("What")).toHaveLength(2);
  });

  it("waits for the lens before showing the card, so amounts never flash as hidden", async () => {
    state.transactions.set("all:", { rows, next: null, partial: false });
    await act(async () => root.render(createElement(CustomerHistoryCard, { customerId })));
    expect(document.querySelector('[role="status"]')?.textContent).toBe("Loading transactions");
    expect(document.body.textContent).not.toContain("Amounts are hidden");
    expect(document.querySelector("table")).toBeNull();
  });

  it("switches the History card between Transactions, first, and Activity", async () => {
    state.lens = { money: true };
    state.transactions.set("all:", { rows, next: null, partial: false });
    state.pages.set(null, { events: [merged], next: null, partial: false });
    await act(async () => root.render(createElement(CustomerHistoryCard, { customerId })));
    const view = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="tablist"][aria-label="History view"] [role="tab"]')].find((b) => b.textContent === label)!;
    expect(view("Transactions").getAttribute("aria-selected")).toBe("true");
    expect(headers()).toContain("Paid");
    await act(async () => view("Activity").click());
    expect(state.timelineArgs.at(-1)).toEqual({ customerId, cursor: null, only: "activity" });
    expect(document.querySelector("h3")?.textContent).toBe("Activity");
    expect(document.body.textContent).toContain("Mia old merged into this profile");
    expect(document.querySelector("table")).toBeNull();
    await act(async () => view("Transactions").click());
    expect(document.querySelector("h3")?.textContent).toBe("Transactions");
    // Without money in the lens the card hides the money columns.
    state.lens = { money: false };
    await act(async () => root.render(createElement(CustomerHistoryCard, { customerId, key: "again" })));
    expect(headers()).toEqual(["Date", "What", "Status"]);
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
      summary: { voucherBalance: 120000, sessions: 3, instruments: 2, expiringSoon: 1, incomplete: false, creditUsable: false }, partial: true,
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
    state.balances = { items: [], summary: { voucherBalance: 0, sessions: 0, instruments: 0, expiringSoon: 0, incomplete: false, creditUsable: false }, partial: false };
    await render();
    expect(document.body.textContent).toContain("No packages, vouchers or credit on this profile.");
    // Adjust credit is a manager's action: hidden unless the profile allows it.
    expect(document.body.textContent).not.toContain("Adjust credit");
    await act(async () => root.render(createElement(CustomerLedger, { customerId, canAdjust: true })));
    expect([...document.querySelectorAll("button")].map((button) => button.textContent)).toContain("Adjust credit");
  });

  it("shows credit by its branch, with what is available and no end date", async () => {
    state.balances = {
      items: [ledgerItem({ kind: "credit", id: "credit:0", label: "Credit", branch: "Koh Samui", balance: 70000, total: 0, validThrough: null, expiresAt: null, lastUsedAt: null })],
      summary: { voucherBalance: 0, creditBalance: 70000, sessions: 0, instruments: 1, expiringSoon: 0, incomplete: false, creditUsable: false }, partial: false,
    };
    await render();
    const row = document.querySelector("li")?.textContent ?? "";
    expect(row).toContain("Credit");
    expect(row).toContain("฿700 recorded");
    expect(row).toContain("No end date · Not used yet · Koh Samui");
    expect(balancesText({ voucherBalance: 120000, creditBalance: 70000, sessions: 3, instruments: 3, expiringSoon: 0, incomplete: false, creditUsable: false })).toBe("฿1,200 in vouchers · ฿700 credit · 3 sessions");
  });

  it("says an ended item ended rather than is valid", () => {
    expect(ledgerText(ledgerItem({ state: "expired" })).ends).toMatch(/^Ended /);
  });
});

describe("Credit", () => {
  const credit = (extra: Partial<Extract<TimelineEvent, { kind: "credit" }>>): TimelineEvent =>
    ({ kind: "credit", key: "e1", at: at(5), from: null, change: "edit", label: "Credit · Koh Samui", before: 0, after: 50000, reason: "Spa was late", ...extra });

  it("says what happened to credit in plain words, with an adjustment's reason", () => {
    expect(eventText(credit({}))).toEqual({ title: "Credit · Koh Samui", detail: "Credit added · ฿0 → ฿500 left · Spa was late", amount: null });
    expect(eventText(credit({ before: 50000, after: 20000 })).detail).toMatch(/^Credit removed · ฿500 → ฿200 left/);
    expect(eventText(credit({ change: "transfer", reason: null })).detail).toBe("Moved by a merge · ฿0 → ฿500 left");
    expect(eventText(credit({ change: "spend", before: 50000, after: 0, reason: null })).detail).toBe("Credit used · ฿500 → ฿0 left");
  });

  it("adds credit from the dialog with a reason, sending the branch but no account id", async () => {
    state.balances = { items: [], summary: { voucherBalance: 0, creditBalance: 0, sessions: 0, instruments: 0, expiringSoon: 0, incomplete: false, creditUsable: false }, partial: false };
    state.options = { branches: [{ branchId: "b1", name: "Koh Samui", balance: 70000 }], selected: { branchId: "b1", balance: 70000, removable: 70000, partial: false }, partial: false };
    const saved = vi.fn();
    await act(async () => root.render(createElement(CustomerLedger, { customerId, canAdjust: true, onSaved: saved })));
    const open = [...document.querySelectorAll("button")].find((button) => button.textContent === "Adjust credit")!;
    await act(async () => open.click());
    expect(document.body.textContent).toContain("฿700 recorded at Koh Samui");
    expect(document.body.textContent).toContain("It can't be used at Checkout yet.");
    expect(document.body.textContent).not.toContain("Not every credit account could be read");
    const type = async (label: string, value: string) => {
      const field = [...document.querySelectorAll("label")].find((item) => item.textContent === label)!;
      const input = document.getElementById(field.htmlFor) as HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement;
      if (input instanceof HTMLButtonElement) return chooseOption(input, value);
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!;
      await act(async () => { setter.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
    };
    await type("Amount (฿)", "500");
    await type("Reason", "Guest request");
    await type("Description", "Birthday treat");
    const submit = [...document.querySelectorAll('button[type="submit"]')][0] as HTMLButtonElement;
    await act(async () => submit.click());
    expect(state.adjust).toHaveBeenCalledWith(expect.objectContaining({
      customerId, branchId: "b1", change: "add", amount: 50000, reasonCode: "guestRequest", reasonText: "Birthday treat",
    }));
    expect(saved).toHaveBeenCalledWith("Credit added. ฿1,200 recorded at Koh Samui.");
  });

  it("says when a credit balance may be low, and offers removal only up to what the server allows", async () => {
    state.balances = { items: [], summary: { voucherBalance: 0, creditBalance: 0, sessions: 0, instruments: 0, expiringSoon: 0, incomplete: false, creditUsable: false }, partial: false };
    state.options = { branches: [{ branchId: "b1", name: "Koh Samui", balance: 90000 }], selected: { branchId: "b1", balance: 90000, removable: 10000, partial: true }, partial: false };
    await act(async () => root.render(createElement(CustomerLedger, { customerId, canAdjust: true })));
    await act(async () => [...document.querySelectorAll("button")].find((button) => button.textContent === "Adjust credit")!.click());
    await act(async () => (document.querySelector('input[value="remove"]') as HTMLInputElement).click());
    expect(document.body.textContent).toContain("฿900 recorded at Koh Samui · ฿100 added by adjustments can be removed");
    expect(document.body.textContent).toContain("Not every credit account could be read, so a balance shown here may be low.");
  });

  it("says credit is recorded until Checkout takes it, without suggesting vouchers or sessions can't be used", () => {
    const item = ledgerItem({ kind: "credit", id: "credit:0", label: "Credit", balance: 70000, total: 0, validThrough: null, expiresAt: null });
    expect(ledgerText(item)).toMatchObject({ left: "฿700 recorded", state: "Recorded" });
    expect(ledgerText(item, true)).toMatchObject({ left: "฿700 available", state: "Available" });
    const summary = { voucherBalance: 0, creditBalance: 70000, sessions: 0, instruments: 1, expiringSoon: 0, incomplete: false, creditUsable: false };
    expect(balancesHint(summary)).toBe("Recorded credit. It can't be used at Checkout yet.");
    expect(balancesHint({ ...summary, sessions: 3 })).toBe("Vouchers and package sessions can be used now. Credit can't be used at Checkout yet.");
    expect(balancesHint({ ...summary, creditUsable: true })).toBe("Vouchers, credit and package sessions that can be used now");
    expect(balancesHint({ ...summary, creditBalance: 0, voucherBalance: 5000 })).toBe("Vouchers and package sessions that can be used now");
    expect(balancesHint({ ...summary, creditBalance: 0 })).toBe("No packages, vouchers or credit that can be used now");
  });

  it("keeps the dialog in place while a chosen branch reloads", async () => {
    state.balances = { items: [], summary: { voucherBalance: 0, creditBalance: 0, sessions: 0, instruments: 0, expiringSoon: 0, incomplete: false, creditUsable: false }, partial: false };
    state.options = { branches: [{ branchId: "b1", name: "Koh Samui", balance: 0 }, { branchId: "b2", name: "Beach", balance: 0 }], selected: null, partial: false, usable: false };
    await act(async () => root.render(createElement(CustomerLedger, { customerId, canAdjust: true })));
    await act(async () => [...document.querySelectorAll("button")].find((button) => button.textContent === "Adjust credit")!.click());
    const select = document.querySelector<HTMLButtonElement>('button[id$="-branch"]')!;
    select.focus();
    state.options = undefined;
    await chooseOption(select, "Beach · ฿0");
    expect(document.querySelector('[role="status"]')?.textContent ?? "").not.toBe("Loading branches");
    expect(document.activeElement).toBe(select);
  });

  it("checks the adjustment before sending it", () => {
    const draft = { change: "add" as const, branchId: "b1", amount: "500", reason: "guestRequest", note: "Birthday" };
    expect(readCreditDraft(draft, 0)).toEqual({ problem: null, amount: 50000 });
    expect(readCreditDraft({ ...draft, branchId: "" }, 0).problem).toBe("Choose a branch.");
    expect(readCreditDraft({ ...draft, amount: "0" }, 0).problem).toMatch(/^Enter an amount/);
    expect(readCreditDraft({ ...draft, amount: "abc" }, 0).problem).toMatch(/^Enter an amount/);
    expect(readCreditDraft({ ...draft, change: "remove" }, 20000).problem).toBe("Only ฿200 added by adjustments can be removed at this branch.");
    expect(readCreditDraft({ ...draft, reason: "" }, 0).problem).toBe("Choose a reason.");
    expect(readCreditDraft({ ...draft, note: " " }, 0).problem).toBe("Describe why, for the record.");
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
