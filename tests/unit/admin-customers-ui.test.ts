// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";

const state = vi.hoisted(() => ({
  pages: new Map<string | null, unknown>(),
  listArgs: [] as { query: string; archived: boolean; paginationOpts: { numItems: number; cursor: string | null } }[],
  listError: false,
  money: undefined as unknown,
  profile: undefined as unknown,
  profileError: false,
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
  push: vi.fn(),
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    if (name === "pos/customers:listCustomers") {
      const listArgs = args as (typeof state.listArgs)[number];
      if (state.listError) throw new Error("offline");
      // The New customer form's masked contact check.
      if (listArgs.paginationOpts.numItems === 5) return { page: [], isDone: true, continueCursor: "" };
      state.listArgs.push(listArgs);
      return state.pages.get(listArgs.paginationOpts.cursor);
    }
    if (name === "pos/customers:customerMoney") return state.money;
    if (name === "pos/customers:getCustomer") {
      if (state.profileError) throw new Error("offline");
      return state.profile;
    }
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

const row = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ _id: id, name, contactHint: "Phone ending 4821", archived: false, mergedInto: null, lastOrderAt: Date.UTC(2026, 10, 14, 5), ...extra });
const bill = (id: string) => ({ _id: id, title: `Order #${id}`, due: 850000, updatedAt: Date.UTC(2026, 10, 20) });
const money = { posSpend: 8640000, paidOrders: 3, lastPaidAt: Date.UTC(2026, 10, 14, 5), unpaidTotal: 850000, openBillCount: 1, openBills: [bill("order_open")], voucherBalance: 200000, complete: true };
const profile = { _id: "cust_1", name: "Nicha Sutham", phone: "+66 81 234 4821", email: "nicha@example.com", notes: "", revision: 2, archivedAt: undefined, mergedInto: undefined, mergeEnabled: true, mergeProgress: null };

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  sessionStorage.clear();
  Object.assign(state, { pages: new Map(), listArgs: [], listError: false, money, profile, profileError: false, mutations: new Map() });
  state.push.mockReset();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === label);
const links = (label: string) => [...document.querySelectorAll<HTMLAnchorElement>("a")].filter((a) => a.textContent?.trim() === label);
const link = (label: string) => links(label)[0];
const type = (input: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
  const proto = input.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

describe("Customers directory", () => {
  const render = (archived = false) => act(async () => root.render(createElement(CustomersDirectory, { archived })));
  const search = async (value: string) => {
    await type(document.querySelector<HTMLInputElement>('input[aria-label="Name, phone or email"]')!, value);
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  };

  it("lists masked contacts and the last order, with the whole row opening the opaque profile", async () => {
    state.pages.set(null, { page: [row("cust_1", "Nicha Sutham"), row("cust_2", "Daniel Weber", { contactHint: "Email d***@weber.com", lastOrderAt: null })], isDone: true, continueCursor: "" });
    await render();
    const name = link("Nicha Sutham");
    expect(name.getAttribute("href")).toBe("/admin/customers/cust_1");
    expect(name.className).toContain("after:absolute");
    expect(name.closest("tr")?.className).toContain("relative");
    expect(text()).toContain("Last order");
    expect(text()).toContain("14 Nov");
    expect(text()).toContain("No orders");
    expect(text()).toContain("Email d***@weber.com");
    expect(text()).not.toContain("POS spend");
    expect([...document.querySelectorAll('[role="tab"]')].map((tab) => [tab.textContent, tab.getAttribute("aria-selected")])).toEqual([["All", "true"], ["Archived", "false"]]);
    expect(state.listArgs.at(-1)).toMatchObject({ query: "", archived: false });
  });

  it("switches views in the URL and marks merged rows with a link to the kept customer", async () => {
    state.pages.set(null, { page: [row("cust_old", "Old Copy", { archived: true, mergedInto: "cust_kept", lastOrderAt: null })], isDone: true, continueCursor: "" });
    await render(true);
    expect(text()).toContain("Merged");
    expect(link("Open kept customer")?.getAttribute("href")).toBe("/admin/customers/cust_kept");
    expect(state.listArgs.at(-1)).toMatchObject({ archived: true });
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) => tab.textContent === "All")!.click());
    expect(state.push).toHaveBeenCalledWith("/admin/customers");
  });

  it("keeps the current page on screen while the next loads, then focuses the list", async () => {
    state.pages.set(null, { page: [row("cust_1", "First Page")], isDone: false, continueCursor: "cursor_2" });
    await render();
    expect(button("Previous")?.disabled).toBe(true);
    await act(async () => button("Next")!.click());
    const list = document.querySelector('[aria-label="Customer list"]')!;
    expect(list.getAttribute("aria-busy")).toBe("true");
    expect(text()).toContain("First Page");
    state.pages.set("cursor_2", { page: [row("cust_2", "Second Page")], isDone: true, continueCursor: "" });
    await render();
    expect(text()).toContain("Second Page");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Customer list");
    expect(button("Next")?.disabled).toBe(true);
    await act(async () => button("Previous")!.click());
    expect(text()).toContain("First Page");
  });

  it("says when an archived page has no matches but more pages remain", async () => {
    state.pages.set(null, { page: [], isDone: false, continueCursor: "cursor_2" });
    await render(true);
    expect(text()).toContain("No matches on this page");
    expect(button("Next")?.disabled).toBe(false);
  });

  it("searches from page state, with hints and next steps when nothing matches", async () => {
    vi.useFakeTimers();
    state.pages.set(null, { page: [], isDone: true, continueCursor: "" });
    await render();
    expect(text()).toContain("No customers yet");
    expect(button("New customer")).toBeDefined();
    await search("Z");
    expect(text()).toContain("Type at least 2 characters");
    await search("Zed");
    expect(state.listArgs.at(-1)).toMatchObject({ query: "Zed" });
    expect(text()).toContain("No customers match “Zed”.");
    expect(button("Add “Zed” as new customer")).toBeDefined();
    await search("0812");
    expect(text()).toContain("Enter the full phone number");
    await act(async () => button("Clear search")!.click());
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Name, phone or email"]')!.value).toBe("");
    expect(state.push).not.toHaveBeenCalled();
  });

  it("returns to the same view, search and page from this tab's session", async () => {
    sessionStorage.setItem("admin:customers:directory", JSON.stringify({ archived: false, query: "Ann", cursors: [null, "cursor_2"] }));
    state.pages.set("cursor_2", { page: [row("cust_2", "Ann Second")], isDone: true, continueCursor: "" });
    await render();
    expect(state.listArgs[0]).toMatchObject({ query: "Ann", paginationOpts: { cursor: "cursor_2" } });
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Name, phone or email"]')!.value).toBe("Ann");
    expect(text()).toContain("Ann Second");
  });

  it("adds a customer from the search, with notes, and opens the new profile", async () => {
    vi.useFakeTimers();
    const create = vi.fn(async () => "cust_new");
    state.mutations.set("pos/customers:createCustomer", create);
    state.pages.set(null, { page: [], isDone: true, continueCursor: "" });
    await render();
    await search("Mali Chan");
    await act(async () => button("Add “Mali Chan” as new customer")!.click());
    // The form is loaded on demand.
    await act(async () => { await import("@/components/admin/customers/NewCustomerForm"); await vi.advanceTimersByTimeAsync(50); });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    const name = document.querySelector<HTMLInputElement>("#customer-name")!;
    expect(name.value).toBe("Mali Chan");
    expect(button("Cancel")).toBeDefined();
    await type(document.querySelector<HTMLTextAreaElement>("#customer-notes")!, "Allergic to nuts");
    await act(async () => { name.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(create).toHaveBeenCalledWith({ name: "Mali Chan", phone: undefined, email: undefined, notes: "Allergic to nuts" });
    expect(state.push).toHaveBeenCalledWith("/admin/customers/cust_new");
  });

  it("keeps a failed list inside a padded retry", async () => {
    state.listError = true;
    await render();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Couldn't load customers");
    expect(document.querySelector('[role="alert"]')?.className).toContain("p-4");
    state.listError = false;
    state.pages.set(null, { page: [row("cust_1", "Back Again")], isDone: true, continueCursor: "" });
    await act(async () => button("Try again")!.click());
    expect(text()).toContain("Back Again");
  });

  it("shows a loading state while the first page loads", async () => {
    await render();
    expect(document.querySelector('[role="status"]')?.textContent).toContain("Loading customers");
  });
});

describe("Customer profile", () => {
  const render = () => act(async () => root.render(createElement(CustomerProfile, { customerId: "cust_1" })));
  const checkoutLinks = () => [...document.querySelectorAll<HTMLAnchorElement>("a")].filter((a) => a.textContent?.includes("Open checkout"));

  it("masks contact until Show contact, then offers call and email links", async () => {
    await render();
    expect(document.querySelector("h2")?.textContent).toBe("Nicha Sutham");
    expect(text()).toContain("Phone ending 4821");
    expect(text()).not.toContain("nicha@example.com");
    const reveal = button("Show contact")!;
    expect(reveal.getAttribute("aria-expanded")).toBe("false");
    expect(reveal.className).toContain("pointer-coarse:min-h-11");
    await act(async () => reveal.click());
    expect(document.querySelector('a[href="tel:+66 81 234 4821"]')).not.toBeNull();
    expect(document.querySelector('a[href="mailto:nicha@example.com"]')).not.toBeNull();
    expect(button("Hide contact")?.getAttribute("aria-expanded")).toBe("true");
  });

  it("phone Contact reveals the number and focuses the call link", async () => {
    await render();
    await act(async () => button("Contact")!.click());
    expect(document.activeElement?.getAttribute("href")).toBe("tel:+66 81 234 4821");
    expect(button("Contact")?.closest(".sm\\:hidden")).not.toBeNull();
  });

  it("shows money and opens the one open bill", async () => {
    await render();
    expect(text()).toContain("POS spend");
    expect(text()).toContain("฿86,400");
    expect(text()).toContain("3 paid orders");
    expect(text()).toContain("Unpaid");
    expect(text()).toContain("฿8,500");
    expect(text()).toContain("฿2,000");
    expect(text()).not.toContain("Partial");
    expect(link("Open bill")?.getAttribute("href")).toBe("/admin/checkout?order=order_open");
    expect(checkoutLinks().map((a) => a.getAttribute("href"))).toEqual(["/admin/checkout?order=order_open", "/admin/checkout?order=order_open"]);
  });

  it("starts a new bill for this customer when none is open, and waits for money before offering checkout", async () => {
    state.money = undefined;
    await render();
    expect(button("Open checkout")?.disabled).toBe(true);
    state.money = { ...money, openBillCount: 0, openBills: [], unpaidTotal: 0, complete: false };
    await render();
    expect(checkoutLinks()[0]?.getAttribute("href")).toBe("/admin/checkout?customer=cust_1");
    expect(text()).toContain("Partial");
  });

  it("asks which bill to open when there are several", async () => {
    state.money = { ...money, openBillCount: 2, openBills: [bill("o1"), bill("o2")] };
    await render();
    await act(async () => button("Choose open bill (2)")!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect([...dialog.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/admin/checkout?order=o1", "/admin/checkout?order=o2", "/admin/checkout?customer=cust_1"]);
  });

  it("offers Restore instead of checkout for an archived customer", async () => {
    state.profile = { ...profile, archivedAt: 1 };
    await render();
    expect(text()).toContain("Archived");
    expect(checkoutLinks()).toEqual([]);
    const restore = [...document.querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.textContent?.trim() === "Restore customer");
    expect(restore).toHaveLength(2);
    await act(async () => restore[0].click());
    expect(state.mutations.get("pos/customers:setCustomerArchived")).toHaveBeenCalledWith({ customerId: "cust_1", expectedRevision: 2, archived: false });
    expect(text()).toContain("Customer restored.");
  });

  it("sends a merged profile to the kept customer and offers no actions", async () => {
    state.profile = { ...profile, archivedAt: 1, mergedInto: "cust_kept" };
    await render();
    expect(link("Open kept customer")?.getAttribute("href")).toBe("/admin/customers/cust_kept");
    expect(text()).not.toContain("POS spend");
    expect(button("Edit profile")).toBeUndefined();
    expect(button("Contact")).toBeUndefined();
    expect(document.querySelector('[aria-label="More customer actions"]')).toBeNull();
  });

  it("edits in a dialog with Cancel and Save, and Add notes starts on Notes", async () => {
    await render();
    await act(async () => button("Add notes")!.click());
    expect(document.activeElement?.id).toBe("customer-edit-notes");
    await act(async () => button("Cancel")!.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => button("Edit profile")!.click());
    const name = document.querySelector<HTMLInputElement>("#customer-edit-name")!;
    await type(name, "Nicha S.");
    await act(async () => { name.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(state.mutations.get("pos/customers:updateCustomer")).toHaveBeenCalledWith(expect.objectContaining({ customerId: "cust_1", expectedRevision: 2, name: "Nicha S." }));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(text()).toContain("Customer saved.");
  });

  it("starts the merge search with this customer's name", async () => {
    await render();
    await act(async () => button("Merge into another profile…")!.click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Choose the profile to keep");
    expect(document.querySelector<HTMLInputElement>('[aria-label="Find customer to keep"]')!.value).toBe("Nicha Sutham");
  });

  it("keeps history behind Show history", async () => {
    await render();
    expect(document.querySelector('[aria-label="Customer history"]')).toBeNull();
    await act(async () => button("Show history")!.click());
    expect(document.querySelector('[aria-label="Customer history"] h4')?.textContent).toBe("History");
  });

  it("keeps the way back when the profile fails, doesn't exist, or is loading", async () => {
    state.profileError = true;
    await render();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Couldn't load this customer");
    expect(document.querySelector('nav[aria-label="Breadcrumb"] a')?.getAttribute("href")).toBe("/admin/customers");
    state.profileError = false;
    state.profile = undefined;
    await act(async () => button("Try again")!.click());
    expect(document.querySelector('[role="status"]')?.textContent).toContain("Loading customer");
    state.profile = null;
    await render();
    expect(text()).toContain("Customer not found");
    expect(link("Back to customers")?.getAttribute("href")).toBe("/admin/customers");
  });

  it("returns to the archived view it came from", async () => {
    sessionStorage.setItem("admin:customers:directory", JSON.stringify({ archived: true, query: "", cursors: [null] }));
    await render();
    expect(document.querySelector('nav[aria-label="Breadcrumb"] a')?.getAttribute("href")).toBe("/admin/customers?view=archived");
  });
});
