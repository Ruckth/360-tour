// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";

const state = vi.hoisted(() => ({
  pages: new Map<string | null, unknown>(),
  listArgs: [] as Record<string, unknown>[],
  moneyArgs: [] as unknown[],
  money: undefined as unknown,
  profile: undefined as unknown,
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
  push: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    if (name === "pos/customers:listCustomers") {
      const listArgs = args as { paginationOpts: { cursor: string | null } };
      state.listArgs.push(listArgs as unknown as Record<string, unknown>);
      return state.pages.get(listArgs.paginationOpts.cursor);
    }
    if (name === "pos/customers:customerMoney") { state.moneyArgs.push(args); return state.money; }
    if (name === "pos/customers:getCustomer") return state.profile;
    return undefined;
  },
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: () => undefined }),
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    if (!state.mutations.has(name)) state.mutations.set(name, vi.fn(async () => null));
    return state.mutations.get(name);
  },
  useConvex: () => ({}),
}));
vi.mock("@/platform/navigation", () => ({
  useRouter: () => ({ push: state.push, replace: state.push }),
  usePathname: () => "/admin/customers",
  useSearchParams: () => new URLSearchParams(),
}));

import { CustomersDirectory } from "@/components/admin/customers/CustomersDirectory";
import { CustomerProfile } from "@/components/admin/customers/CustomerProfile";

const row = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ _id: id, name, contactHint: "Phone ending 4821", archived: false, mergedInto: null, ...extra });
const money = { posSpend: 8640000, paidOrders: 3, lastPaidAt: Date.UTC(2026, 10, 14, 5), unpaidTotal: 850000, unpaidOrders: 1, openOrderId: "order_open", voucherBalance: 200000, complete: true };
const profile = { _id: "cust_1", name: "Nicha Sutham", phone: "+66 81 234 4821", email: "nicha@example.com", notes: "Prefers mornings", revision: 2, archivedAt: undefined, mergedInto: undefined, mergeEnabled: true, mergeProgress: null, orders: [], ordersHasMore: false };

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.pages = new Map();
  state.listArgs = [];
  state.moneyArgs = [];
  state.money = money;
  state.profile = profile;
  state.mutations = new Map();
  state.push.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === label);
const link = (label: string) => [...document.querySelectorAll<HTMLAnchorElement>("a")].find((a) => a.textContent?.trim() === label);

describe("Customers directory", () => {
  const render = (archived = false) => act(async () => root.render(createElement(CustomersDirectory, { archived })));

  it("lists masked contacts, last activity and POS spend, linking each name to its opaque profile", async () => {
    state.pages.set(null, { page: [row("cust_1", "Nicha Sutham")], isDone: true, continueCursor: "" });
    await render();
    expect(link("Nicha Sutham")?.getAttribute("href")).toBe("/admin/customers/cust_1");
    expect(text()).toContain("Phone ending 4821");
    expect(text()).toContain("14 Nov");
    expect(text()).toContain("฿86,400");
    expect(text()).not.toContain("nicha@example.com");
    expect(link("All")?.getAttribute("aria-current")).toBe("page");
    expect(state.listArgs.at(-1)).toMatchObject({ query: "", archived: false });
    // Only the two Phase 1 views are offered.
    expect([...document.querySelectorAll('nav[aria-label="Saved views"] a')].map((a) => a.textContent)).toEqual(["All", "Archived"]);
  });

  it("shows No orders for a customer who never paid", async () => {
    state.pages.set(null, { page: [row("cust_2", "Daniel Weber", { contactHint: "Email d***@weber.com" })], isDone: true, continueCursor: "" });
    state.money = { ...money, posSpend: 0, paidOrders: 0, lastPaidAt: null };
    await render();
    expect(text()).toContain("No orders");
    expect(text()).toContain("Email d***@weber.com");
  });

  it("marks merged rows and links to the kept customer without loading their money", async () => {
    state.pages.set(null, { page: [row("cust_old", "Old Copy", { archived: true, mergedInto: "cust_kept" })], isDone: true, continueCursor: "" });
    await render(true);
    expect(text()).toContain("Merged");
    expect(link("Open kept customer")?.getAttribute("href")).toBe("/admin/customers/cust_kept");
    expect(state.moneyArgs).toEqual([]);
    expect(link("Archived")?.getAttribute("aria-current")).toBe("page");
    expect(state.listArgs.at(-1)).toMatchObject({ archived: true });
  });

  it("pages with Previous and Next cursors", async () => {
    state.pages.set(null, { page: [row("cust_1", "First Page")], isDone: false, continueCursor: "cursor_2" });
    state.pages.set("cursor_2", { page: [row("cust_2", "Second Page")], isDone: true, continueCursor: "" });
    await render();
    expect(button("Previous")?.disabled).toBe(true);
    await act(async () => button("Next")!.click());
    expect(text()).toContain("Second Page");
    expect(button("Next")?.disabled).toBe(true);
    await act(async () => button("Previous")!.click());
    expect(text()).toContain("First Page");
  });

  it("searches from page state, not the URL, and says when nothing matches", async () => {
    vi.useFakeTimers();
    state.pages.set(null, { page: [], isDone: true, continueCursor: "" });
    await render();
    expect(text()).toContain("No customers yet");
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Name, phone or email"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Zed");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(state.listArgs.at(-1)).toMatchObject({ query: "Zed" });
    expect(text()).toContain("No customers match “Zed”.");
    expect(state.push).not.toHaveBeenCalled();
  });

  it("shows a loading state while the first page loads", async () => {
    await render();
    expect(document.querySelector('[role="status"]')?.textContent).toContain("Loading customers");
  });
});

describe("Customer profile", () => {
  const render = () => act(async () => root.render(createElement(CustomerProfile, { customerId: "cust_1" })));

  it("masks contact until Show contact, then offers call and email links", async () => {
    await render();
    expect(document.querySelector("h2")?.textContent).toBe("Nicha Sutham");
    expect(text()).toContain("Phone ending 4821");
    expect(text()).not.toContain("nicha@example.com");
    const reveal = button("Show contact")!;
    expect(reveal.getAttribute("aria-expanded")).toBe("false");
    await act(async () => reveal.click());
    expect(document.querySelector('a[href="tel:+66 81 234 4821"]')).not.toBeNull();
    expect(document.querySelector('a[href="mailto:nicha@example.com"]')).not.toBeNull();
    expect(button("Hide contact")?.getAttribute("aria-expanded")).toBe("true");
  });

  it("shows money, opens the one open bill from Open checkout and keeps a phone action bar", async () => {
    await render();
    expect(text()).toContain("POS spend");
    expect(text()).toContain("฿86,400");
    expect(text()).toContain("3 paid orders");
    expect(text()).toContain("฿8,500");
    expect(text()).toContain("฿2,000");
    const checkout = [...document.querySelectorAll<HTMLAnchorElement>("a")].filter((a) => a.textContent?.includes("Open checkout"));
    expect(checkout.map((a) => a.getAttribute("href"))).toEqual(["/admin/checkout?order=order_open", "/admin/checkout?order=order_open"]);
    expect(button("Contact")?.closest(".sm\\:hidden")).not.toBeNull();
    expect(text()).toContain("Prefers mornings");
    expect(document.querySelector('nav[aria-label="Breadcrumb"] a')?.getAttribute("href")).toBe("/admin/customers");
  });

  it("opens plain checkout without a single open bill and hides it for archived customers", async () => {
    state.money = { ...money, openOrderId: null, unpaidOrders: 0, unpaidTotal: 0 };
    await render();
    expect(link("Open checkout")?.getAttribute("href")).toBe("/admin/checkout");
    state.profile = { ...profile, archivedAt: 1 };
    await render();
    expect(text()).toContain("Archived");
    expect(link("Open checkout")).toBeUndefined();
  });

  it("sends a merged profile to the kept customer and offers no actions", async () => {
    state.profile = { ...profile, archivedAt: 1, mergedInto: "cust_kept" };
    await render();
    expect(link("Open kept customer")?.getAttribute("href")).toBe("/admin/customers/cust_kept");
    expect(text()).not.toContain("POS spend");
    expect(button("Edit profile")).toBeUndefined();
    expect(document.querySelector('[aria-label="More customer actions"]')).toBeNull();
    expect(state.moneyArgs).toEqual([]);
  });

  it("edits the profile in a dialog with the loaded revision", async () => {
    await render();
    await act(async () => button("Edit profile")!.click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Edit profile");
    const name = document.querySelector<HTMLInputElement>("#customer-edit-name")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Nicha S.");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { name.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(state.mutations.get("pos/customers:updateCustomer")).toHaveBeenCalledWith(expect.objectContaining({ customerId: "cust_1", expectedRevision: 2, name: "Nicha S." }));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(text()).toContain("Customer saved.");
  });

  it("says when the customer doesn't exist and while it loads", async () => {
    state.profile = undefined;
    await render();
    expect(document.querySelector('[role="status"]')?.textContent).toContain("Loading customer");
    state.profile = null;
    await render();
    expect(text()).toContain("Customer not found");
    expect(link("Back to customers")?.getAttribute("href")).toBe("/admin/customers");
  });
});
