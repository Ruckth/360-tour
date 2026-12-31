// @vitest-environment happy-dom
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MoneyTab from "@/components/admin/customer-visit/money/MoneyTab";

/** The Money tab's own behaviour on screen: what it says when it can't be read, refunds, and older pages. Invented rows. */
const mocks = vi.hoisted(() => ({
  /** Thrown by the "To pay" read. */
  refusal: null as Error | null,
  pages: 1,
  asked: 0,
}));

const row = (n: number) => ({ kind: "receipt", key: `r${n}`, at: 1_000_000 - n, orderId: `o${n}`, title: `Receipt R-${n}`, amount: 1000, paid: 1000, currency: "THB", status: "paid", voided: false, onBill: null, from: null });

vi.mock("convex/react", () => ({
  useQuery: (reference: Parameters<typeof getFunctionName>[0]) => {
    const name = getFunctionName(reference);
    if (name === "pos/customerMoney:unpaid") {
      if (mocks.refusal) throw mocks.refusal;
      return { bills: [], otherBills: [], items: [], totals: [], mayBeMore: false, moreBills: false, adjustCredit: false };
    }
    if (name === "pos/customerMoney:refundTargets") return { appointments: [], bookings: ["b1"], goods: false };
    if (name === "bookings/admin:getForAdmin") return { _id: "b1", status: "confirmed" };
    if (name === "bookings/admin:bookingFinancials") return { money: { refundable: 100 }, payments: [1, 2].map((n) => ({ _id: `p${n}`, refundable: 50, order: { _id: `o${n}` } })) };
    return undefined;
  },
  useQueries: (queries: Record<string, { query: Parameters<typeof getFunctionName>[0]; args: { cursor?: string | null } }>) =>
    Object.fromEntries(Object.entries(queries).map(([key, { query, args }]) => {
      if (getFunctionName(query) === "pos/customerMoney:payments") return [key, { payments: [], more: false }];
      if (getFunctionName(query) !== "pos/customerMoney:transactions") return [key, { papers: [], next: null }];
      const page = Number(args.cursor ?? 0);
      mocks.asked = Math.max(mocks.asked, page + 1);
      return [key, { rows: [row(page * 2 + 1), row(page * 2 + 2)], next: page + 1 < mocks.pages ? String(page + 1) : null, partial: false }];
    })),
  useMutation: () => vi.fn(),
}));
vi.mock("@/platform/navigation", () => ({ useNavigationStayed: () => {}, useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePagePathname: () => "/admin/customers/c1", usePageSearchParams: () => new URLSearchParams("tab=money") }));
vi.mock("@/platform/link", () => ({ default: ({ href, children }: { href: string; children: unknown }) => createElement("a", { href: String(href) }, children as never) }));
vi.mock("@/components/admin/staff-access", () => ({ useStaffAccess: () => ({ customerSwitches: { tax: false } }) }));
vi.mock("@/components/admin/customers/CustomerLedger", () => ({ CustomerLedger: () => createElement("section", { "data-testid": "balances" }, "Balances") }));
vi.mock("@/components/admin/BookingFinancials", () => ({
  RefundDialog: ({ initialTarget, onClose }: { initialTarget?: string; onClose: () => void }) => createElement("div", { "data-testid": "refund" }, initialTarget, createElement("button", { onClick: onClose }, "Close refund")),
}));
vi.mock("@/components/admin/AppointmentFinancials", () => ({ AppointmentMoneyDialog: () => null }));

let root: Root, host: HTMLDivElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.assign(mocks, { refusal: null, pages: 1, asked: 0 });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); });

const draw = (permissions = ["money", "refund"]) => act(async () => root.render(createElement(MoneyTab, { customerId: "c1", permissions } as never)));
const button = (name: string) => [...document.querySelectorAll("button")].find((one) => (one.getAttribute("aria-label") ?? one.textContent) === name);
const press = async (name: string) => {
  const found = button(name)!;
  found.focus();
  await act(async () => found.click());
  await act(async () => { await new Promise((done) => setTimeout(done, 5)); });
};

it("shows what the customer holds before the transactions", async () => {
  await draw();
  const balances = document.querySelector("[data-testid=balances]")!, history = document.querySelector("#money-history")!;
  expect(balances.compareDocumentPosition(history) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

describe("when the money can't be read", () => {
  it.each([
    [new ConvexError("This customer isn't open to you"), ["money"], "You can open customers who have a visit today."],
    [new ConvexError("This customer isn't open to you"), ["money", "openAll"], "This customer can't be opened right now."],
    [new ConvexError("Not authorized"), ["money"], "Your access doesn't include money here."],
    [new Error("[CONVEX Q(pos/customerMoney:unpaid)] Server Error"), ["money", "openAll"], "Check the connection and try again."],
  ])("says why in this tab: %s", async (refusal, permissions, words) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.refusal = refusal;
    await draw(permissions);
    expect(host.querySelector("[role=alert]")?.textContent).toContain(words);
    if (permissions.includes("openAll")) expect(host.textContent).not.toContain("visit today");
  });
});

it("starts a refund on the payment of the receipt it was opened from, and gives the focus back each time", async () => {
  await draw();
  for (const [receipt, target] of [["Receipt R-2", "payment:p2"], ["Receipt R-1", "payment:p1"]]) {
    // The row opens what is in it; Refund is there.
    const opens = [...document.querySelectorAll<HTMLButtonElement>("[data-testid=money-row] button")].find((one) => one.textContent?.includes(receipt))!;
    await act(async () => opens.click());
    await press(`Refund ${receipt}`);
    expect(document.querySelector("[data-testid=refund]")?.textContent).toContain(target);
    await press("Close refund");
    expect(document.activeElement).toBe(button(`Refund ${receipt}`));
    await press("Close");
    expect(button(`Refund ${receipt}`)).toBeUndefined();
  }
});

it("keeps Show older after the tenth page", async () => {
  mocks.pages = 14;
  await draw();
  for (let page = 2; page <= 13; page++) await press("Show older");
  expect(mocks.asked).toBe(13);
  expect(host.querySelectorAll("[data-testid=money-row]")).toHaveLength(26);
  expect(button("Show older")).toBeDefined();
});
