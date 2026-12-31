// @vitest-environment happy-dom
import { chooseOption } from "../support/select-field";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { commerceIntl } from "../support/commerce-intl";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "convex/_generated/dataModel";
import { ConvexError } from "convex/values";

type ListArgs = { query: string; archived: boolean; paginationOpts: { numItems: number; cursor: string | null } };
const state = vi.hoisted(() => ({
  pages: new Map<string | null, unknown>(),
  listArgs: [] as ListArgs[],
  listError: null as null | ((args: ListArgs) => boolean),
  matches: new Map<string, unknown[]>(),
  matchArgs: [] as { phone: string; email: string }[],
  candidates: [] as unknown[],
  money: undefined as unknown,
  bills: undefined as unknown,
  billsError: false,
  orders: [] as unknown[],
  profile: undefined as unknown,
  profileError: false,
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
  push: vi.fn(),
  stays: [] as unknown[],
  suggestions: [] as unknown[],
  review: undefined as unknown,
  /** When set, the review queue answers per cursor; a cursor without an entry is still loading. */
  reviewPages: null as Map<string | null, unknown> | null,
  reviewArgs: [] as unknown[],
  reviewCount: undefined as unknown,
  reviewCountError: false,
  staysError: false,
  bookingCustomer: undefined as unknown,
  value: undefined as unknown,
  tags: [] as unknown[],
  /** pos/customers:customerLens: undefined while it loads (build loaded lenses with ownerLens). */
  lens: undefined as unknown,
  /** pos/customerSearch:customerSuggest: the search box's grouped suggestions (none by default). */
  suggest: { customers: [], tags: [], records: [] } as unknown,
  valuePage: undefined as unknown,
  valueArgs: [] as unknown[],
  unpaid: undefined as unknown,
  balances: undefined as unknown,
  timeline: undefined as unknown,
  chase: undefined as unknown,
  /** pos/customerFollowUps:customerChase: one customer's To chase card. */
  profileChase: undefined as unknown,
}));

vi.mock("convex/react", () => ({
  // The directory's review count reads through useQueries, which reports a failure as an Error.
  useQueries: (requests: Record<string, { query: FunctionReference<"query">; args: unknown }>) => Object.fromEntries(Object.entries(requests).map(([key, { query }]) => {
    const name = getFunctionName(query);
    if (name === "pos/customerValue:notBackCounts") return [key, { 3: { count: 500, more: true }, 6: { count: 42, more: false }, 12: { count: 7, more: false } }];
    if (name === "bookings/guestLinks:linkReviewCount") return [key, state.reviewCountError ? new Error("offline") : state.reviewCount];
    if (name === "pos/customers:customerLens") return [key, state.lens];
    if (name === "pos/customerSearch:customerSuggest") return [key, state.suggest];
    if (name === "pos/customerTags:listTags") return [key, state.tags];
    return [key, undefined];
  })),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    if (name === "pos/customers:listCustomers") {
      const listArgs = args as ListArgs;
      if (state.listError?.(listArgs)) throw new Error("offline");
      state.listArgs.push(listArgs);
      return state.pages.get(listArgs.paginationOpts.cursor);
    }
    if (name === "pos/customers:contactMatches") {
      const { phone, email } = args as { phone: string; email: string };
      state.matchArgs.push({ phone, email });
      return [...(state.matches.get(phone) ?? []), ...(state.matches.get(email) ?? [])];
    }
    if (name === "pos/customers:customerMoney") return state.money;
    if (name === "pos/customerHistory:customerUnpaid") return state.unpaid;
    if (name === "pos/customerHistory:customerBalances") return state.balances;
    if (name === "pos/customerHistory:customerTimeline") return state.timeline;
    if (name === "pos/customerFollowUps:chaseQueue") return state.chase;
    if (name === "pos/customerTags:listTags") return state.tags;
    if (name === "pos/customerFollowUps:customerChase") return state.profileChase;
    if (name === "pos/customerValue:customerValue") return state.value;
    if (name === "pos/customerValue:listCustomerValues") {
      state.valueArgs.push(args);
      return state.valuePage;
    }
    if (name === "pos/customers:customerOpenBills") {
      if (state.billsError) throw new Error("offline");
      return state.bills;
    }
    if (name === "bookings/guestLinks:staySuggestions") return state.suggestions;
    if (name === "bookings/guestLinks:bookingCustomer") return state.bookingCustomer;
    if (name === "bookings/guestLinks:linkReviewCount") return state.reviewCount;
    if (name === "bookings/guestLinks:linkReviewQueue") {
      state.reviewArgs.push(args);
      const cursor = (args as { paginationOpts: { cursor: string | null } }).paginationOpts.cursor;
      if (cursor === "stale") throw new Error("InvalidCursor");
      if (state.reviewPages) return state.reviewPages.get(cursor);
      return state.review ?? { page: [], isDone: true, continueCursor: "" };
    }
    if (name === "pos/customers:getCustomer") {
      if (state.profileError) throw new Error("offline");
      return state.profile;
    }
    return undefined;
  },
  usePaginatedQuery: (ref: FunctionReference<"query">, args?: { range?: "upcoming" | "earlier"; today?: string }) => {
    const name = getFunctionName(ref);
    if (name === "pos/customers:customerOpenBills" && state.billsError) throw new Error("offline");
    if (name === "pos/customers:customerOpenBills") return { results: (state.bills as { page: unknown[] } | undefined)?.page ?? [], status: "Exhausted", loadMore: () => undefined };
    if (name === "pos/customers:listCustomerOrders") return { results: state.orders, status: "Exhausted", loadMore: () => undefined };
    if (name === "pos/customers:browseCustomers") return { results: state.candidates, status: "Exhausted", loadMore: () => undefined };
    if (name === "bookings/guestLinks:customerStays" && state.staysError) throw new Error("offline");
    if (name === "bookings/guestLinks:customerStays") {
      // As the server: upcoming (check-in after today) soonest first, earlier latest first.
      const rows = (state.stays as { checkIn: string }[]).filter((row) => (args?.range === "upcoming") === (row.checkIn > (args?.today ?? "")));
      rows.sort((a, b) => (args?.range === "upcoming" ? a.checkIn.localeCompare(b.checkIn) : b.checkIn.localeCompare(a.checkIn)));
      return { results: rows, status: "Exhausted", loadMore: () => undefined };
    }
    return { results: [], status: "Exhausted", loadMore: () => undefined };
  },
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    if (!state.mutations.has(name)) state.mutations.set(name, vi.fn(async () => (name.startsWith("bookings/guestLinks:") ? { state: null, changeId: "change_default", customer: { _id: "cust_x", name: "Someone", contact: { kind: "none" } } } : null)));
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
import { parseProfileTab, parseQuickView, type ProfileTab } from "@/components/admin/customers/customer-ui";
import { stayTiming } from "@/components/admin/customers/customer-stays";
import { BookingGuestCustomer } from "@/components/admin/customers/GuestCustomer";
import { addDaysIso } from "@/lib/booking/dates";
import { resortTodayIso } from "convex/shared/time";
import { customerLens } from "convex/shared/customerLens";
import { staffCapabilities } from "convex/shared/staffTypes";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";

const phoneContact = { kind: "phone", last4: "4821" };
/** A full lens as the server builds it for an owner, with service finance unless `finance` is false. */
const ownerLens = ({ finance = true, approve = true } = {}) =>
  customerLens({ role: "owner", companyScope: true, capabilities: { ...staffCapabilities("owner"), approve }, finance });
const value = (extra: Record<string, unknown> = {}) => ({ counted: true, tierSpend: 8640000, tier: "gold", tierAt: null, lifecycle: "active", stays: 2, autoStays: 0, lastStay: "2026-11-14", lastVisit: "2026-11-14", stayStatus: "none", stayDate: null, spend: 8640000, partial: false, otherCurrency: false, updating: false, vip: null, ...extra });
const row = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ _id: id, name, contact: phoneContact, archived: false, mergedInto: null, value: value(), ...extra });
const bill = (id: string, currency = "THB") => ({ _id: id, title: `Order #${id}`, total: 850000, currency, updatedAt: Date.UTC(2026, 10, 20) });
const noPartial = { olderOrders: false, refundRecords: false, otherCurrency: false, merging: false };
const money = { posSpend: 8640000, paidOrders: 3, receiptsCounted: 3, lastPaidAt: Date.UTC(2026, 10, 14, 5), openBills: 1, moreOpenBills: false, partial: noPartial };
const notes = () => [...document.querySelectorAll('[aria-label="About these totals"] li')].map((li) => li.textContent);
const oneBill = { page: [bill("order_open")], isDone: true, continueCursor: "" };
const unpaidBill = (id: string, due: number, extra: Record<string, unknown> = {}) => ({ _id: id, title: `Order #${id}`, due, currency: "THB", state: "due", updatedAt: Date.UTC(2026, 10, 20), ...extra });
const oneUnpaid = { total: 850000, counted: 1, bills: [unpaidBill("order_open", 850000)], moreBills: false, otherCurrency: false, checkPayment: 0, awaitingApproval: 0, couponReview: 0, reviewRows: 0, unchecked: 0, unbilled: [], moreUnbilled: false, owed: 850000 };
const noBalances = { items: [], summary: { voucherBalance: 0, sessions: 0, instruments: 0, expiringSoon: 0, incomplete: false }, partial: false };
const noHistory = { events: [], next: null, partial: false };
const profile = { _id: "cust_1", name: "Nicha Sutham", phone: "+66 81 234 4821", email: "nicha@example.com", notes: "", revision: 2, archivedAt: undefined, mergedInto: undefined, mergeProgress: null };

/** The profile's tab for the test, as the route's ?tab= gives it (the default is Transactions). */
let profileTab: ProfileTab | undefined;
const profileElement = () => createElement(CustomerProfile, { customerId: "cust_1", tab: profileTab });
const stat = (label: string) => [...document.querySelectorAll('[aria-label="Customer numbers"] dt')].find((el) => el.textContent === label)?.nextElementSibling?.textContent;
const statSub = (label: string) => [...document.querySelectorAll('[aria-label="Customer numbers"] dt')].find((el) => el.textContent === label)?.nextElementSibling?.nextElementSibling?.textContent;
const alertLines = () => [...document.querySelectorAll('[aria-label="Needs attention"] p')].map((el) => el.textContent);
const PROFILE_TABS_SELECTOR = '[aria-label="Customer profile"] [role="tab"]';
const tabNames = () => [...document.querySelectorAll(PROFILE_TABS_SELECTOR)].map((el) => el.textContent?.replace(/, \d+ due$/, "").trim());
const openTab = (name: string) => act(async () => [...document.querySelectorAll<HTMLElement>(PROFILE_TABS_SELECTOR)].find((el) => el.textContent?.startsWith(name))!.click());

let root: Root;
beforeEach(() => {
  profileTab = undefined;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  sessionStorage.clear();
  Object.assign(state, { pages: new Map(), listArgs: [], listError: null, matches: new Map(), matchArgs: [], candidates: [], money, bills: oneBill, billsError: false, orders: [], profile, profileError: false, mutations: new Map(), stays: [], suggestions: [], review: undefined, reviewPages: null, reviewArgs: [], reviewCount: undefined, reviewCountError: false, staysError: false, bookingCustomer: undefined, value: undefined, lens: undefined, suggest: { customers: [], tags: [], records: [] }, valuePage: undefined, valueArgs: [], unpaid: oneUnpaid, balances: noBalances, timeline: noHistory, chase: undefined, profileChase: undefined, tags: [] });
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
const buttons = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.textContent?.trim() === label);
const link = (label: string) => [...document.querySelectorAll<HTMLAnchorElement>("a")].find((a) => a.textContent?.trim() === label);
const type = (input: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
  const proto = input.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const searchInput = () => document.querySelector<HTMLInputElement>('input[aria-label="Search customers by name, phone or email"]')!;

const filterButton = () => document.querySelector<HTMLButtonElement>('button[title="Customer filters"]')!;
const openFilters = () => act(async () => filterButton().click());
const viewOptions = () => [...document.querySelectorAll<HTMLInputElement>('[role="dialog"] input[type="radio"]')];
const viewLabel = (radio: HTMLInputElement) => radio.closest("label")?.textContent?.trim();
const selectView = (value: string) => act(async () => viewOptions().find((radio) => radio.value === value)!.click());

describe("Customers directory", () => {
  const render = (archived = false) => act(async () => root.render(createElement(CustomersDirectory, { archived })));
  const search = async (value: string) => {
    await type(searchInput(), value);
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  };
  const openNewCustomer = async () => {
    await act(async () => button("New customer")!.click());
    // The form is loaded on demand.
    await act(async () => { await import("@/components/admin/customers/NewCustomerForm"); await vi.advanceTimersByTimeAsync(50); });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
  };

  it("shows two tags and +N on a row, and links Manage tags only for viewers whose lens shows tags", async () => {
    const tags = [{ _id: "t1", name: "Honeymoon", color: "rose" }, { _id: "t2", name: "Sea view", color: "blue" }, { _id: "t3", name: "Vegan", color: "green" }];
    state.pages.set(null, { page: [row("cust_1", "Nicha Sutham", { tags }), row("cust_2", "Daniel Weber", { tags: [] })], isDone: true, continueCursor: "" });
    await render();
    expect(document.querySelector('a[aria-label="Manage tags"]')).toBeNull();
    const cell = link("Nicha Sutham")!.closest("td")!;
    expect([...cell.querySelectorAll('ul[aria-label="Tags"] li')].map((li) => li.textContent)).toEqual(["Honeymoon", "Sea view", "+1 more: Vegan"]);
    expect(link("Daniel Weber")!.closest("td")!.querySelector('ul[aria-label="Tags"]')).toBeNull();
    state.lens = ownerLens();
    await render();
    expect(document.querySelector('a[aria-label="Manage tags"]')?.getAttribute("href")).toBe("/admin/customers/tags");
  });

  it("lists masked contacts, tier, stay status, last stay and spend, each row linking to its opaque profile", async () => {
    state.pages.set(null, { page: [row("cust_1", "Nicha Sutham"), row("cust_2", "Daniel Weber", { contact: { kind: "email", masked: "d***@weber.com" }, value: value({ tier: "none", lastStay: null, spend: 0, updating: true }) })], isDone: true, continueCursor: "" });
    await render();
    expect(link("Nicha Sutham")?.getAttribute("href")).toBe("/admin/customers/cust_1");
    // The name and, on wide screens, a chevron cell link to the profile; no overlay covers a real table row.
    expect([...link("Nicha Sutham")!.closest("tr")!.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/admin/customers/cust_1", "/admin/customers/cust_1"]);
    // The chevron repeats the name's link, so it is skipped by Tab.
    expect(document.querySelector('a[aria-label="Open Nicha Sutham"]')?.getAttribute("tabindex")).toBe("-1");
    expect(text()).toContain("Phone ending 4821");
    expect(text()).toContain("Email d***@weber.com");
    expect(text()).toContain("14 Nov");
    expect(text()).toContain("฿86,400");
    // A tier badge, never the word VIP; a customer still being counted says so.
    expect(link("Nicha Sutham")!.closest("tr")!.textContent).toContain("Gold");
    expect(text()).not.toContain("VIP");
    expect(link("Daniel Weber")!.closest("tr")!.textContent).toContain("No stay yet");
    expect(link("Daniel Weber")!.closest("td")!.textContent).toContain("Updating…");
    expect(text()).not.toContain("POS spend");
    await openFilters();
    expect(viewOptions().map((radio) => [viewLabel(radio), radio.checked])).toEqual([["All customers", true], ["In house", false], ["Arriving", false], ["Not back in", false], ["To chase", false], ["Archived", false], ["Needs review", false]]);
    await act(async () => button("Done")!.click());
    expect(state.listArgs.at(-1)).toMatchObject({ query: "", archived: false });
  });

  it("offers who is not back in 3, 6 or 12 months, each in the address with its count", async () => {
    await act(async () => root.render(createElement(CustomersDirectory, { archived: false, view: "lapsed", months: 6 })));
    const chips = [...document.querySelectorAll('nav[aria-label="Not back in"] a')];
    expect(chips.map((chip) => [chip.textContent, chip.getAttribute("href"), chip.getAttribute("aria-current")])).toEqual([
      ["3 months(500+)", "/admin/customers?view=lapsed&months=3", null],
      ["6 months(42)", "/admin/customers?view=lapsed&months=6", "page"],
      ["12 months(7)", "/admin/customers?view=lapsed", null],
    ]);
    expect(state.valueArgs.at(-1)).toMatchObject({ view: "lapsed", quietMonths: 6 });
    expect(text()).toContain("Not back in 6 months");
  });

  it("switches views in the URL and marks merged rows with a link to the kept customer", async () => {
    state.pages.set(null, { page: [row("cust_old", "Old Copy", { archived: true, mergedInto: "cust_kept", value: null })], isDone: true, continueCursor: "" });
    await render(true);
    expect(text()).toContain("Merged");
    expect(link("Open kept customer")?.getAttribute("href")).toBe("/admin/customers/cust_kept");
    expect(state.listArgs.at(-1)).toMatchObject({ archived: true });
    await openFilters();
    await selectView("all");
    expect(state.push).toHaveBeenCalledWith("/admin/customers");
  });

  it("keeps the current page on screen while the next loads, then focuses the list", async () => {
    state.pages.set(null, { page: [row("cust_1", "First Page")], isDone: false, continueCursor: "cursor_2" });
    await render();
    expect(button("Previous")?.disabled).toBe(true);
    await act(async () => button("Next")!.click());
    const list = document.querySelector('[role="group"][aria-label="Customer list"]')!;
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

  it("says when an archived page has no matches, pointing to the next page or back", async () => {
    state.pages.set(null, { page: [], isDone: false, continueCursor: "cursor_2" });
    await render(true);
    expect(text()).toContain("No matches on this page. Try the next page.");
    expect(button("Next")?.disabled).toBe(false);
    state.pages.set("cursor_2", { page: [], isDone: true, continueCursor: "" });
    await act(async () => button("Next")!.click());
    expect(text()).toContain("No matches on this page. Go back a page.");
  });

  it("searches from page state, with hints and next steps when nothing matches", async () => {
    vi.useFakeTimers();
    state.pages.set(null, { page: [], isDone: true, continueCursor: "" });
    await render();
    expect(text()).toContain("No customers yet");
    expect(buttons("New customer")).toHaveLength(1);
    await search("Z");
    expect(text()).toContain("Type at least 2 characters");
    expect(document.getElementById(searchInput().getAttribute("aria-describedby")!)?.textContent).toContain("at least 2 characters");
    await search("Zed");
    expect(state.listArgs.at(-1)).toMatchObject({ query: "Zed" });
    expect(text()).toContain("No customers match “Zed”.");
    expect(button("Add “Zed” as new customer")).toBeUndefined();
    expect(buttons("New customer")).toHaveLength(1);
    await search("0812");
    expect(text()).toContain("Try the full phone number, or its last 4 to 6 digits.");
    await act(async () => button("Clear search")!.click());
    expect(searchInput().value).toBe("");
    expect(document.activeElement).toBe(searchInput());
    expect(state.push).not.toHaveBeenCalled();
  });

  it("marks an incomplete or THB-only lifetime spend beside the figure, and leaves a complete one plain", async () => {
    state.pages.set(null, { page: [
      row("cust_1", "Nicha Sutham", { value: value({ partial: true, otherCurrency: true }) }),
      row("cust_2", "Daniel Weber"),
      row("cust_3", "Mali Chan", { value: value({ otherCurrency: true }) }),
    ], isDone: true, continueCursor: "" });
    await render();
    // The stacked phone row and the desktop row are the same cell.
    const spend = (name: string) => link(name)!.closest("tr")!.querySelector('[data-label="Lifetime spend"]')!;
    expect(spend("Nicha Sutham").textContent).toBe("฿86,400Incomplete: Counts the latest 100 receipts, stays and visits onlyTHB only: Money in other currencies isn't counted");
    expect(spend("Daniel Weber").textContent).toBe("฿86,400");
    expect(spend("Mali Chan").textContent).toBe("฿86,400THB only: Money in other currencies isn't counted");
  });

  it("keeps a phone row to what there is to say: no dash, no empty cell, no label words", async () => {
    state.pages.set(null, { page: [
      row("cust_1", "Nicha Sutham", { value: value({ stayStatus: "upcoming", stayDate: "2099-01-05" }) }),
      row("cust_2", "Daniel Weber", { contact: { kind: "none" }, value: value({ spend: 0, lastStay: null, tier: "none" }) }),
    ], isDone: true, continueCursor: "" });
    await render();
    const cell = (name: string, label: string) => link(name)!.closest("tr")!.querySelector(`[data-label="${label}"]`)!;
    // Nothing to say: the cell is not in the stacked row at all.
    for (const label of ["Stay status", "Last stay", "Lifetime spend"]) expect(cell("Daniel Weber", label).classList.contains("max-lg:hidden"), label).toBe(true);
    expect(link("Daniel Weber")!.closest("tr")!.querySelector("p")!.classList.contains("max-sm:hidden")).toBe(true);
    // The next stay stands for the last one.
    expect(cell("Nicha Sutham", "Last stay").classList.contains("max-sm:hidden")).toBe(true);
    expect(cell("Nicha Sutham", "Lifetime spend").classList.contains("max-lg:hidden")).toBe(false);
    for (const label of ["Stay status", "Lifetime spend"]) expect(cell("Nicha Sutham", label).classList.contains("max-sm:before:sr-only"), label).toBe(true);
  });

  it("ticks customers and tags them together, keeps the ticks through a search, and Undo takes back only what was added", async () => {
    vi.useFakeTimers();
    state.lens = ownerLens();
    state.pages.set(null, { page: [row("cust_1", "Nicha Sutham"), row("cust_2", "Daniel Weber"), row("cust_3", "Mali Chan", { mergedInto: "cust_1", value: null })], isDone: true, continueCursor: "" });
    await render();
    const box = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
    expect(box("Select Mali Chan")).toBeNull();
    await act(async () => box("Select Nicha Sutham")!.click());
    await act(async () => box("Select Daniel Weber")!.click());
    const bar = () => document.querySelector('[role="toolbar"]')!;
    expect(bar().textContent).toContain("2 customers selected");
    state.pages.set(null, { page: [row("cust_2", "Daniel Weber")], isDone: true, continueCursor: "" });
    await search("Dan");
    expect(bar().textContent).toContain("2 customers selected");
    const add = vi.fn(async () => ["cust_2"]), remove = vi.fn(async () => null);
    state.mutations.set("pos/customerTags:addTagToCustomers", add);
    state.mutations.set("pos/customerTags:removeTagFromCustomers", remove);
    state.tags = [{ _id: "t1", name: "Vegan", color: "green", archived: false, mergingInto: null }];
    await act(async () => [...bar().querySelectorAll("button")].find((b) => b.textContent?.trim() === "Add tag")!.click());
    await act(async () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === "Vegan")!.click());
    expect(add).toHaveBeenCalledWith({ customerIds: ["cust_1", "cust_2"], tagId: "t1" });
    expect(text()).toContain("Added tag Vegan to 1 customer. 1 already had it.");
    expect(document.querySelector('[role="toolbar"]')).toBeNull();
    await act(async () => button("Undo")!.click());
    expect(remove).toHaveBeenCalledWith({ customerIds: ["cust_2"], tagId: "t1" });
  });

  it("says who can't be tagged and tags the others with one press, how many ticks are out of sight, and who keeps the tag after Undo (366)", async () => {
    vi.useFakeTimers();
    state.lens = ownerLens();
    state.pages.set(null, { page: [row("cust_1", "Nicha Sutham"), row("cust_2", "Daniel Weber")], isDone: true, continueCursor: "" });
    await render();
    const box = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    await act(async () => box("Select Nicha Sutham").click());
    await act(async () => box("Select Daniel Weber").click());
    const bar = () => document.querySelector('[role="toolbar"]')!;
    expect(bar().textContent).not.toContain("not in this list");
    // Archived by somebody else: gone from the list, still ticked.
    state.pages.set(null, { page: [row("cust_2", "Daniel Weber")], isDone: true, continueCursor: "" });
    await search("Dan");
    expect(bar().textContent).toContain("1 not in this list");
    const refusal = new ConvexError({ code: "tag_bulk_closed", message: "Nobody was tagged: “Nicha Sutham” is archived.", customers: ["cust_1"] });
    const add = vi.fn(async ({ customerIds }: { customerIds: string[] }) => { if (customerIds.includes("cust_1")) throw refusal; return customerIds; });
    const remove = vi.fn(async () => "Taken off 1 customer. It stays on the rest: “Daniel Weber” is archived.");
    state.mutations.set("pos/customerTags:addTagToCustomers", add);
    state.mutations.set("pos/customerTags:removeTagFromCustomers", remove);
    state.tags = [{ _id: "t1", name: "Vegan", color: "green", archived: false, mergingInto: null }];
    await act(async () => [...bar().querySelectorAll("button")].find((b) => b.textContent?.trim() === "Add tag")!.click());
    await act(async () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === "Vegan")!.click());
    expect(bar().querySelector('[role="alert"]')!.textContent).toContain("“Nicha Sutham” is archived");
    await act(async () => button("Tag the other 1")!.click());
    expect(add).toHaveBeenLastCalledWith({ customerIds: ["cust_2"], tagId: "t1" });
    expect(text()).toContain("Added tag Vegan to 1 customer.");
    await act(async () => button("Undo")!.click());
    expect(text()).toContain("It stays on the rest: “Daniel Weber” is archived.");
  });

  it("offers no ticking to someone who can't tag, and none on the archived list", async () => {
    state.pages.set(null, { page: [row("cust_1", "Nicha Sutham")], isDone: true, continueCursor: "" });
    state.lens = customerLens({ role: "cashier", companyScope: false, capabilities: staffCapabilities("cashier"), finance: false, own: { permissions: ["money", "openAll"], visitOn: true } });
    await render();
    expect(document.querySelector('input[type="checkbox"]')).toBeNull();
    state.lens = ownerLens();
    await render(true);
    expect(document.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it("says the current view and sort in words, with the working views one tap away", async () => {
    state.valuePage = { page: [row("cust_1", "Nicha Sutham")], isDone: true, continueCursor: "" };
    await act(async () => root.render(createElement(CustomersDirectory, { archived: false, sort: "spend" })));
    expect(text()).toContain("All customers · Sorted by lifetime spend in THB. Amounts marked Incomplete or THB only may be higher.");
    const views = [...document.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Customer views"] a')];
    expect(views.map((a) => a.textContent)).toEqual(["All customers", "In house", "Arriving", "Not back in", "To chase", "Archived", "Needs review"]);
    expect(views.filter((a) => a.getAttribute("aria-current") === "page").map((a) => a.textContent)).toEqual(["All customers"]);
  });

  it("brings focus back to the row staff opened, or the one now in its place once it has gone", async () => {
    state.pages.set(null, { page: [row("cust_1", "Nicha Sutham"), row("cust_2", "Daniel Weber"), row("cust_3", "Mali Chan")], isDone: true, continueCursor: "" });
    await render();
    await act(async () => link("Daniel Weber")!.click());
    expect(JSON.parse(sessionStorage.getItem("admin:customers:origin")!)).toMatchObject({ href: "/admin/customers", label: "Customers", row: "cust_2", index: 1, today });
    const remount = async () => { await act(async () => root.unmount()); root = createRoot(document.body.appendChild(document.createElement("div"))); await render(); };
    await remount();
    expect(document.activeElement).toBe(link("Daniel Weber"));
    // Restored once: the next visit doesn't steal focus.
    await remount();
    expect(document.activeElement).toBe(document.body);
    await act(async () => link("Daniel Weber")!.click());
    state.pages.set(null, { page: [row("cust_1", "Nicha Sutham"), row("cust_3", "Mali Chan")], isDone: true, continueCursor: "" });
    await remount();
    expect(document.activeElement).toBe(link("Mali Chan"));
  });

  it("restores contact search without serializing the contact or its cursor", async () => {
    vi.useFakeTimers();
    const email = "private.guest@example.test";
    state.pages.set(null, { page: [row("cust_1", "Nicha Sutham")], isDone: false, continueCursor: email });
    state.pages.set(email, { page: [row("cust_2", "Daniel Weber")], isDone: true, continueCursor: "" });
    await render();
    await search(email);
    await act(async () => button("Next")!.click());
    await act(async () => link("Daniel Weber")!.click());
    for (const key of Object.keys(sessionStorage)) expect(sessionStorage.getItem(key)).not.toContain(email);
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await render();
    expect(searchInput().value).toBe(email);
    expect(state.listArgs.at(-1)).toMatchObject({ paginationOpts: { cursor: email } });
    expect(document.activeElement).toBe(link("Daniel Weber"));
  });

  it("focuses the directory when the last result has disappeared", async () => {
    state.pages.set(null, { page: [row("cust_1", "Nicha Sutham")], isDone: true, continueCursor: "" });
    await render();
    await act(async () => link("Nicha Sutham")!.click());
    state.pages.set(null, { page: [], isDone: true, continueCursor: "" });
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await render();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Customers");
    expect(document.activeElement?.textContent).toContain("No customers yet");
  });

  it("returns this person to the same view, applied search and page, but not another person", async () => {
    sessionStorage.setItem("admin:customers:directory", JSON.stringify({ owner: "", archived: false, search: "Ann", cursors: [null, "cursor_2"] }));
    state.pages.set("cursor_2", { page: [row("cust_2", "Ann Second")], isDone: true, continueCursor: "" });
    await render();
    expect(state.listArgs[0]).toMatchObject({ query: "Ann", paginationOpts: { cursor: "cursor_2" } });
    expect(searchInput().value).toBe("Ann");
    expect(text()).toContain("Ann Second");
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    sessionStorage.setItem("admin:customers:directory", JSON.stringify({ owner: "someone@else.test", archived: false, search: "Ann", cursors: [null] }));
    state.listArgs = [];
    await render();
    expect(state.listArgs[0]).toMatchObject({ query: "" });
  });

  it("keeps the last results on screen while a new search loads", async () => {
    vi.useFakeTimers();
    state.pages.set(null, { page: [row("cust_1", "Earlier Result")], isDone: true, continueCursor: "" });
    await render();
    state.pages.delete(null);
    await search("Ann");
    expect(text()).toContain("Earlier Result");
    const list = document.querySelector('[aria-label="Customer list"]')!;
    expect(list.getAttribute("aria-busy")).toBe("true");
    // The old rows can't be used while the new search loads; only the result is announced.
    expect(list.hasAttribute("inert")).toBe(true);
    const statuses = () => [...document.querySelectorAll('[role="status"]')].map((el) => el.textContent).filter(Boolean);
    expect(statuses()).toEqual([]);
    state.pages.set(null, { page: [row("cust_2", "Ann Lee"), row("cust_3", "Ann Wu")], isDone: true, continueCursor: "" });
    await render();
    expect(statuses()).toEqual(["2 customers"]);
    expect(document.querySelector('[aria-label="Customer list"]')!.hasAttribute("inert")).toBe(false);
  });

  it("keeps one live region through loading and announces an empty search's count", async () => {
    vi.useFakeTimers();
    await render();
    const region = () => document.querySelector('p[role="status"].sr-only');
    const first = region();
    expect(first).not.toBeNull();
    expect(text()).toContain("Loading customers");
    state.pages.set(null, { page: [], isDone: true, continueCursor: "" });
    await render();
    await search("Zed");
    // The same element announces, so a screen reader hears the result after an empty search.
    expect(region()).toBe(first);
    expect(region()?.textContent).toBe("0 customers");
  });

  it("treats a dotted phone search as a phone: hint and New customer prefill", async () => {
    vi.useFakeTimers();
    state.pages.set(null, { page: [], isDone: true, continueCursor: "" });
    await render();
    await search("081.234.5678");
    expect(text()).toContain("Try the full phone number, or its last 4 to 6 digits.");
    await openNewCustomer();
    expect(document.querySelector<HTMLInputElement>("#customer-phone")!.value).toBe("081.234.5678");
    expect(document.querySelector<HTMLInputElement>("#customer-name")!.value).toBe("");
  });

  it("starts a cleared search at page one, not the page it was on", async () => {
    vi.useFakeTimers();
    sessionStorage.setItem("admin:customers:directory", JSON.stringify({ owner: "", archived: false, search: "", cursors: [null, "cursor_2"] }));
    state.pages.set(null, { page: [row("cust_1", "First Page")], isDone: false, continueCursor: "cursor_2" });
    state.pages.set("cursor_2", { page: [row("cust_2", "Second Page")], isDone: true, continueCursor: "" });
    await render();
    expect(text()).toContain("Second Page");
    await search("Ann");
    await search("");
    expect(state.listArgs.at(-1)).toMatchObject({ query: "", paginationOpts: { cursor: null } });
    expect(text()).toContain("First Page");
  });

  it("starts again at page one when a saved page can't load", async () => {
    sessionStorage.setItem("admin:customers:directory", JSON.stringify({ owner: "", archived: false, search: "", cursors: [null, "stale"] }));
    state.listError = (args) => args.paginationOpts.cursor === "stale";
    state.pages.set(null, { page: [row("cust_1", "Back Again")], isDone: true, continueCursor: "" });
    await render();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Couldn't load customers");
    await act(async () => button("Try again")!.click());
    expect(text()).toContain("Back Again");
    expect(state.listArgs.at(-1)).toMatchObject({ paginationOpts: { cursor: null } });
  });

  it("adds a customer from the search, with notes, and opens the new profile", async () => {
    vi.useFakeTimers();
    const create = vi.fn(async () => "cust_new");
    state.mutations.set("pos/customers:createCustomer", create);
    state.pages.set(null, { page: [], isDone: true, continueCursor: "" });
    await render();
    await search("Mali Chan");
    await openNewCustomer();
    const name = document.querySelector<HTMLInputElement>("#customer-name")!;
    expect(name.value).toBe("Mali Chan");
    expect(button("Cancel")).toBeDefined();
    await type(document.querySelector<HTMLTextAreaElement>("#customer-notes")!, "Allergic to nuts");
    await act(async () => { name.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(create).toHaveBeenCalledWith({ name: "Mali Chan", phone: undefined, email: undefined, notes: "Allergic to nuts" });
    expect(state.push).toHaveBeenCalledWith("/admin/customers/cust_new");
  });

  it("offers existing customers with the same phone or email, masked, and opens the kept one for a merged match", async () => {
    vi.useFakeTimers();
    state.pages.set(null, { page: [], isDone: true, continueCursor: "" });
    state.matches.set("0812345678", [row("cust_a", "Active Match")]);
    state.matches.set("ann@example.com", [row("cust_old", "Merged Match", { archived: true, mergedInto: "cust_kept", contact: { kind: "email", masked: "a***@example.com" } })]);
    state.matches.set("ann@", [row("cust_never", "Too Early")]);
    await render();
    await openNewCustomer();
    await type(document.querySelector<HTMLInputElement>("#customer-phone")!, "081.234.5678");
    // An email is only checked once it looks like one.
    await type(document.querySelector<HTMLInputElement>("#customer-email")!, "ann@");
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(text()).not.toContain("Too Early");
    await type(document.querySelector<HTMLInputElement>("#customer-email")!, "ann@example.com");
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(state.matchArgs.at(-1)).toEqual({ phone: "0812345678", email: "ann@example.com" });
    expect(text()).toContain("Already a customer with this contact?");
    expect(text()).toContain("Active Match");
    expect(text()).toContain("Merged · Open kept customer");
    expect(text()).not.toContain("0812345678");
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("Merged Match"))!.click());
    expect(state.push).toHaveBeenCalledWith("/admin/customers/cust_kept");
  });

  it("shows a loading state while the first page loads", async () => {
    await render();
    expect([...document.querySelectorAll('[role="status"]')].map((el) => el.textContent).join(" ")).toContain("Loading customers");
  });
});

const today = resortTodayIso();
type State = { customerId: string | null; source: "auto" | "staff" | null; review: boolean };
const st = (customerId: string | null, source: State["source"] = null, review = false): State => ({ customerId, source, review });
const stay = (id: string, checkIn: string, checkOut: string, extra: Record<string, unknown> = {}) => ({
  _id: id, propertyName: "Pool Villa", guestName: "Nicha", checkIn, checkOut, nights: 2, status: "confirmed", stayStatus: null, confirmationCode: null,
  link: { source: "auto", at: 1, by: "owner@example.com" }, state: st("cust_1", "auto"), ...extra,
});
const mutation = (name: string) => state.mutations.get(name);
/** A link mutation's result: the new state, the change Undo refers to, and the linked customer. */
const changed = (changeId: string, customer = { _id: "cust_1", name: "Nicha Sutham", contact: { kind: "phone", last4: "4821" } }) => ({ state: st(null), changeId, customer });
const returns = (name: string, result: unknown) => { const fn = vi.fn(async () => result); state.mutations.set(name, fn); return fn; };
const toastText = () => document.querySelector('[data-testid="toast"]')?.textContent ?? "";
const toastButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="toast"] button')].find((b) => b.textContent?.trim() === label);
const byLabel = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const LINK = "bookings/guestLinks:linkGuestCustomer";
const UNLINK = "bookings/guestLinks:unlinkGuestCustomer";
const UNDO = "bookings/guestLinks:undoGuestLinkChange";
/** Runs a click, then re-renders with the data the server would send next (the reactive update). */
const clickThen = async (target: () => HTMLElement | null | undefined, update: () => void, rerender: () => void) => {
  await act(async () => {
    target()!.click();
    await Promise.resolve();
    update();
    rerender();
  });
  await act(async () => { await Promise.resolve(); });
};

/** Lets a closing dialog release its focus trap and the next frame's queued focus run. */
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)); await new Promise((done) => requestAnimationFrame(done)); });

/** Dismisses the open dialog with Escape, as the ⋯ menu test does, and lets it close. */
const pressEscape = async () => {
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
};

describe("Stay timing", () => {
  it("uses recorded check-in and check-out first, then the booked dates; a cancelled stay is never current", () => {
    const base = { status: "confirmed", stayStatus: null } as const;
    expect(stayTiming({ ...base, checkIn: today, checkOut: addDaysIso(today, 2) }, today)).toBe("current");
    expect(stayTiming({ ...base, checkIn: addDaysIso(today, 1), checkOut: addDaysIso(today, 2) }, today)).toBe("upcoming");
    expect(stayTiming({ ...base, checkIn: addDaysIso(today, -3), checkOut: today }, today)).toBe("past");
    expect(stayTiming({ ...base, stayStatus: "checked_in", checkIn: addDaysIso(today, -3), checkOut: addDaysIso(today, -1) }, today)).toBe("current");
    expect(stayTiming({ ...base, stayStatus: "checked_out", checkIn: today, checkOut: addDaysIso(today, 2) }, today)).toBe("past");
    expect(stayTiming({ ...base, status: "cancelled", checkIn: today, checkOut: addDaysIso(today, 2) }, today)).toBe("past");
  });
});

describe("Customer stays", () => {
  beforeEach(() => { profileTab = "details"; state.lens = ownerLens(); });
  const render = () => act(async () => root.render(profileElement()));
  const section = () => [...document.querySelectorAll("section")].find((el) => el.querySelector("h3")?.textContent === "Stays")!;

  it("shows staying now, upcoming soonest first and past from their own ranges, with labelled actions", async () => {
    state.stays = [
      stay("b_later", addDaysIso(today, 20), addDaysIso(today, 22)),
      stay("b_next", addDaysIso(today, 10), addDaysIso(today, 12)),
      stay("b_now", addDaysIso(today, -1), addDaysIso(today, 1), { stayStatus: "checked_in", link: { source: "staff", at: 1, by: "owner@example.com" }, state: st("cust_1", "staff") }),
      stay("b_old", "2025-01-01", "2025-01-03", { status: "completed" }),
    ];
    await render();
    expect([...section().querySelectorAll("h4")].map((h) => h.textContent)).toEqual(["Staying now", "Upcoming", "Past"]);
    expect(section().textContent).toContain("Confirmed · Checked in · Linked by staff");
    expect(section().textContent).toContain("Linked from matching contact");
    expect([...section().querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/admin/hotel?booking=b_now", "/admin/hotel?booking=b_next", "/admin/hotel?booking=b_later", "/admin/hotel?booking=b_old"]);
    expect(section().querySelector("a")?.getAttribute("aria-label")).toMatch(/^Open booking: Pool Villa, /);
    // Stay money never joins POS spend; this section shows none.
    expect(section().textContent).not.toContain("฿");
  });

  it("unlinks with a toast; Undo calls the server's Undo and lands back on the restored stay", async () => {
    const next = stay("b_next", addDaysIso(today, 10), addDaysIso(today, 12));
    state.stays = [next, stay("b_old", "2025-01-01", "2025-01-03")];
    const unlink = returns(UNLINK, changed("change_1"));
    const undo = returns(UNDO, { state: st("cust_1", "auto") });
    await render();
    const rerender = () => root.render(profileElement());
    await clickThen(() => [...section().querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("aria-label")?.startsWith("Unlink stay: Pool Villa")), () => { state.stays = state.stays.slice(1); }, rerender);
    expect(unlink).toHaveBeenCalledWith({ bookingId: "b_next", expected: st("cust_1", "auto") });
    expect(toastText()).toMatch(/Stay at Pool Villa \(.+\) unlinked\./);
    const rowLabel = (id: string) => byLabel(`Open booking: ${[...section().querySelectorAll("li")].find((li) => li.querySelector(`a[href="/admin/hotel?booking=${id}"]`))?.getAttribute("aria-label")}`)?.closest("li")?.getAttribute("aria-label");
    // The stay that took its place (the past one) has focus.
    expect(document.activeElement?.getAttribute("aria-label")).toBe(rowLabel("b_old"));
    await clickThen(() => toastButton("Undo"), () => { state.stays = [next, ...state.stays]; }, rerender);
    expect(undo).toHaveBeenCalledWith({ bookingId: "b_next", changeId: "change_1" });
    // Focus lands on the restored stay.
    expect(document.activeElement?.getAttribute("aria-label")).toBe(rowLabel("b_next"));

    await clickThen(() => [...section().querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Unlink"), () => { state.stays = []; }, rerender);
    expect(document.activeElement?.textContent).toBe("Stays");
  });

  it("shows the server's conflict message beside the stay when another tab changed it", async () => {
    state.stays = [stay("b_next", addDaysIso(today, 10), addDaysIso(today, 12))];
    state.mutations.set(UNLINK, vi.fn(async () => { throw new Error("[Request ID: x] Server Error\nUncaught Error: This stay’s customer changed. Review it again.\n"); }));
    await render();
    await act(async () => button("Unlink")!.click());
    expect(section().querySelector('[role="alert"]')?.textContent).toBe("This stay’s customer changed. Review it again.");
    expect(toastText()).toBe("");
  });

  it("asks before moving a stay from another customer, naming them, then closes and focuses it in Stays", async () => {
    const other = { ...stay("b_other", addDaysIso(today, 7), addDaysIso(today, 8)), guestName: "Nicha S", state: st("cust_other", "auto"), currentCustomer: { _id: "cust_other", name: "Bee", contact: { kind: "phone", last4: "9999" } } };
    state.suggestions = [other];
    const link = returns(LINK, changed("change_2"));
    await render();
    await act(async () => button("Link a stay")!.click());
    let dialog = document.querySelector('[role="dialog"]')!;
    const move = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Move here…")!;
    await act(async () => move.click());
    expect(link).not.toHaveBeenCalled();
    expect(dialog.querySelector('[role="group"]')?.textContent).toContain("This stay is linked to Bee (Phone ending 9999), linked from matching contact. Move it to this customer?");
    expect(document.activeElement?.textContent).toBe("Move stay");
    await act(async () => { [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Cancel")!.click(); await new Promise((resolve) => requestAnimationFrame(resolve)); });
    expect(document.activeElement?.textContent).toBe("Move here…");
    await act(async () => (document.activeElement as HTMLButtonElement).click());
    dialog = document.querySelector('[role="dialog"]')!;
    await clickThen(() => [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Move stay"),
      () => { state.stays = [{ ...other, state: st("cust_1", "staff") }]; }, () => root.render(profileElement()));
    await settle();
    expect(link).toHaveBeenCalledWith({ bookingId: "b_other", customerId: "cust_1", expected: st("cust_other", "auto") });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(toastText()).toContain("moved from Bee");
    expect(toastButton("Undo")).toBeDefined();
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^Pool Villa, /);
  });

  it("keeps a failed link's error in the dialog only", async () => {
    state.suggestions = [{ ...stay("b_free", addDaysIso(today, 5), addDaysIso(today, 6)), link: null, state: st(null), currentCustomer: null }];
    state.stays = [stay("b_free_row", addDaysIso(today, 30), addDaysIso(today, 31))];
    state.mutations.set(LINK, vi.fn(async () => { throw new Error("Uncaught Error: This stay’s customer changed. Review it again.\n"); }));
    await render();
    await act(async () => button("Link a stay")!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    await act(async () => [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Link")!.click());
    expect([...document.querySelectorAll('[role="alert"]')].map((el) => el.textContent)).toEqual(["This stay’s customer changed. Review it again."]);
    expect(dialog.contains(document.querySelector('[role="alert"]'))).toBe(true);
  });

  it("shows a stay checked in early under Staying now, though its check-in is still ahead", async () => {
    state.stays = [stay("b_early", addDaysIso(today, 1), addDaysIso(today, 3), { stayStatus: "checked_in" }), stay("b_next", addDaysIso(today, 10), addDaysIso(today, 12))];
    await render();
    const groups = [...section().querySelectorAll("h4")].map((h) => [h.textContent, [...h.parentElement!.querySelectorAll("a")].map((a) => a.getAttribute("href"))]);
    expect(groups).toEqual([["Staying now", ["/admin/hotel?booking=b_early"]], ["Upcoming", ["/admin/hotel?booking=b_next"]]]);
  });

  it("after Undo of a Link a stay, focus leaves the gone stay for the next one", async () => {
    const free = { ...stay("b_free", addDaysIso(today, 5), addDaysIso(today, 6)), link: null, state: st(null), currentCustomer: null };
    const kept = stay("b_kept", addDaysIso(today, 20), addDaysIso(today, 21));
    state.suggestions = [free];
    state.stays = [kept];
    returns(LINK, changed("change_9"));
    const undo = returns(UNDO, { state: st(null) });
    await render();
    const rerender = () => root.render(profileElement());
    await act(async () => button("Link a stay")!.click());
    await clickThen(() => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent === "Link"), () => { state.stays = [{ ...free, state: st("cust_1", "staff") }, kept]; }, rerender);
    await settle();
    expect(document.activeElement?.closest("li")?.querySelector("a")?.getAttribute("href")).toBe("/admin/hotel?booking=b_free");
    await clickThen(() => toastButton("Undo"), () => { state.stays = [kept]; }, rerender);
    expect(undo).toHaveBeenCalledWith({ bookingId: "b_free", changeId: "change_9" });
    expect(document.activeElement?.querySelector("a")?.getAttribute("href")).toBe("/admin/hotel?booking=b_kept");
  });

  it("returns focus to Link a stay when its dialog is dismissed", async () => {
    await render();
    await act(async () => button("Link a stay")!.click());
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await pressEscape();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement?.textContent).toBe("Link a stay");
  });

  it("contains a Stays failure to its own section, with a retry, while the other tabs still show", async () => {
    state.staysError = true;
    await render();
    expect(text()).toContain("Couldn't load this customer's stays.");
    // The rest of the page, and the tab strip, still work.
    expect(tabNames()).toEqual(["Transactions", "Balances", "Activity", "Details"]);
    expect(text()).toContain("Notes");
  });

  it("offers no Link a stay on archived or merged profiles; a merged one keeps its stays read-only", async () => {
    state.profile = { ...profile, archivedAt: 1 };
    await render();
    expect(button("Link a stay")).toBeUndefined();
    state.profile = { ...profile, archivedAt: 1, mergedInto: "cust_kept" };
    state.stays = [stay("b_old", "2025-01-01", "2025-01-03")];
    await render();
    expect(button("Link a stay")).toBeUndefined();
    expect(button("Unlink")).toBeUndefined();
    expect(link("Open booking")?.getAttribute("href")).toBe("/admin/hotel?booking=b_old");
    state.stays = [];
    await render();
    expect(section().textContent).toContain("No stays on this profile.");
    expect(section().textContent).not.toContain("moved");
  });
});

describe("Customer quick view", () => {
  const rows = () => state.pages.set(null, { page: [row("cust_1", "Nicha Sutham"), row("cust_2", "Daniel Weber")], isDone: true, continueCursor: "" });
  const render = (qv?: string) => act(async () => root.render(commerceIntl(createElement(ConfirmProvider, null, createElement(CustomersDirectory, { archived: false, qv })))));
  const panel = () => document.querySelector<HTMLElement>('[data-testid="customer-quick-view"]');
  const click = (el: Element, init: MouseEventInit = {}) => {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init });
    act(() => { el.dispatchEvent(event); });
    return event;
  };
  beforeEach(() => { state.lens = ownerLens(); state.value = value(); rows(); });

  it("reads ?tab= and ?qv= as the route does, dropping anything else", () => {
    expect(parseProfileTab("balances")).toBe("balances");
    expect(parseProfileTab("money")).toBeUndefined();
    expect(parseProfileTab(["details"])).toBeUndefined();
    expect(parseQuickView("jd7abc123def456")).toBe("jd7abc123def456");
    expect(parseQuickView("../etc")).toBeUndefined();
    expect(parseQuickView(7)).toBeUndefined();
  });

  it("opens from a plain row click in the URL, while the row stays a real link", async () => {
    await render();
    const name = link("Nicha Sutham")!;
    expect(name.getAttribute("href")).toBe("/admin/customers/cust_1");
    const event = click(name);
    expect(event.defaultPrevented).toBe(true);
    expect(state.push).toHaveBeenCalledWith("/admin/customers?qv=cust_1", { scroll: false });
    // The chevron cell link does the same.
    state.push.mockClear();
    expect(click(document.querySelector('a[aria-label="Open Nicha Sutham"]')!).defaultPrevented).toBe(true);
    expect(state.push).toHaveBeenCalledWith("/admin/customers?qv=cust_1", { scroll: false });
  });

  it("leaves ⌘-click, Ctrl-click, Shift-click and middle click to the browser, and a lens without quick view opens the page", async () => {
    await render();
    const name = link("Nicha Sutham")!;
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { button: 1 }]) {
      expect(click(name, init).defaultPrevented).toBe(false);
    }
    expect(state.push).not.toHaveBeenCalledWith(expect.stringContaining("qv="));
    state.lens = { ...ownerLens(), quickView: false };
    await render();
    state.push.mockClear();
    expect(link("Nicha Sutham")!.hasAttribute("data-quick-view")).toBe(false);
    click(link("Nicha Sutham")!);
    expect(state.push).not.toHaveBeenCalledWith(expect.stringContaining("qv="));
  });

  /** The panel's code comes when it is first opened. */
  const panelShown = () => vi.waitFor(async () => { await act(async () => {}); expect(panel()).not.toBeNull(); });

  it("shows the same header, numbers and tabs in a modal panel, closes on Esc and puts focus back on the row", async () => {
    await render();
    const row1 = link("Nicha Sutham")!;
    row1.focus();
    await render("cust_1");
    await panelShown();
    expect(panel()!.getAttribute("role")).toBe("dialog");
    expect(panel()!.textContent).toContain("Nicha Sutham");
    expect(stat("Lifetime spend")).toBe("฿86,400");
    expect(document.querySelector('[aria-label="Customer profile"] [role="tab"][aria-selected="true"]')?.textContent).toBe("Transactions");
    expect(link("Open full profile")?.getAttribute("href")).toBe("/admin/customers/cust_1");
    await pressEscape();
    // Closing asks the URL to drop ?qv= (the directory's own address, filters kept).
    expect(state.push).toHaveBeenCalledWith("/admin/customers", { scroll: false });
    await render();
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(link("Nicha Sutham"));
  });

  it("closes with Back when the panel was opened over the list, also after a refresh, and replaces when it came from elsewhere", async () => {
    const back = vi.spyOn(window.history, "back").mockImplementation(() => undefined);
    onTestFinished(() => { back.mockRestore(); window.history.replaceState(null, "", "/"); });
    await render();
    click(link("Nicha Sutham")!);
    expect(state.push).toHaveBeenCalledWith("/admin/customers?qv=cust_1", { scroll: false });
    state.push.mockClear();
    // What the browser keeps of that push (panel-history.ts).
    window.history.replaceState({ __openedOver: "/admin/customers" }, "", "/admin/customers?qv=cust_1");
    await render("cust_1");
    await panelShown();
    await pressEscape();
    expect(back).toHaveBeenCalledTimes(1);
    expect(state.push).not.toHaveBeenCalled();
    // A panel opened from another page has no entry of the list to go back over.
    await render();
    back.mockClear();
    window.history.replaceState(null, "", "/admin/customers?qv=cust_2");
    await render("cust_2");
    await pressEscape();
    expect(back).not.toHaveBeenCalled();
    expect(state.push).toHaveBeenCalledWith("/admin/customers", { scroll: false });
  });

  it("names the panel after the customer and starts focus on Close", async () => {
    await render("cust_1");
    const heading = panel()!.querySelector("h2")!;
    expect(panel()!.getAttribute("aria-labelledby")).toBe(heading.id);
    expect(heading.textContent).toBe("Nicha Sutham");
    expect(document.activeElement?.getAttribute("data-slot")).toBe("dialog-close");
  });

  it("puts focus on the list when the customer's row is gone after the panel closes", async () => {
    await render();
    await render("cust_1");
    state.pages.set(null, { page: [row("cust_2", "Daniel Weber")], isDone: true, continueCursor: "" });
    await render("cust_1");
    await pressEscape();
    await render();
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    expect(document.activeElement).toBe(document.querySelector('section[aria-label="Customers"]'));
  });

  it("keeps the panel's tabs to itself and opens the full profile with the list remembered", async () => {
    await render("cust_2");
    await openTab("Details");
    expect(panel()!.textContent).toContain("Notes");
    click(link("Open full profile")!);
    expect(JSON.parse(sessionStorage.getItem("admin:customers:origin")!)).toMatchObject({ href: "/admin/customers", row: "cust_2", target: "/admin/customers/cust_2" });
  });

  it("draws only what the lens allows: no amounts or Balances without money and due", async () => {
    state.lens = { ...ownerLens(), money: false, due: false, adjustCredit: false, finance: false };
    await render("cust_1");
    expect(stat("Lifetime spend")).toBeUndefined();
    expect(stat("Stays")).toBeUndefined();
    expect(tabNames()).toEqual(["Activity", "Details"]);
  });

  it("ignores ?qv= for a lens without quick view", async () => {
    state.lens = { ...ownerLens(), quickView: false };
    await render("cust_1");
    expect(panel()).toBeNull();
  });
});

describe("Booking detail customer", () => {
  const guest = { name: "Ann", phone: "0812344821", email: "ann@example.com" };
  const render = () => act(async () => root.render(createElement(BookingGuestCustomer, { bookingId: "b1" as Id<"bookings">, guest })));
  const ann = { _id: "cust_a", name: "Ann", contact: phoneContact, archived: false, mergedInto: null };
  const unlinkedCard = (review = false) => ({ customer: null, link: null, state: st(null, null, review), candidates: [ann] });

  it("unlinks with Undo, returning focus to Choose customer after each change", async () => {
    state.bookingCustomer = { customer: ann, link: { source: "staff", at: Date.UTC(2026, 10, 14, 5), by: "owner@example.com" }, state: st("cust_a", "staff"), candidates: [] };
    const unlink = returns(UNLINK, changed("change_3"));
    const undo = returns(UNDO, { state: st("cust_a", "staff") });
    await render();
    expect(link("View customer")?.getAttribute("href")).toBe("/admin/customers/cust_a");
    expect(text()).toContain("Phone ending 4821 · Linked by staff");
    const linkedCard = state.bookingCustomer;
    await clickThen(() => button("Unlink"), () => { state.bookingCustomer = { ...unlinkedCard(), state: st(null, "staff"), candidates: [] }; }, render);
    expect(unlink).toHaveBeenCalledWith({ bookingId: "b1", expected: st("cust_a", "staff") });
    expect(toastText()).toContain("Ann unlinked from Ann (…4821).");
    expect(document.activeElement?.textContent).toBe("Choose customer…");
    await clickThen(() => toastButton("Undo"), () => { state.bookingCustomer = linkedCard; }, render);
    expect(undo).toHaveBeenCalledWith({ bookingId: "b1", changeId: "change_3" });
    expect(document.activeElement?.textContent).toBe("Change customer…");
  });

  it("links a match or leaves it unlinked, moving focus; the review badge opens the queue", async () => {
    state.bookingCustomer = unlinkedCard(true);
    const linkFn = returns(LINK, changed("change_4", { _id: "cust_a", name: "Ann", contact: phoneContact }));
    await render();
    expect(link("Needs review")?.getAttribute("href")).toBe("/admin/customers?view=review");
    await clickThen(() => button("Link"), () => { state.bookingCustomer = { customer: ann, link: { source: "staff", at: 2, by: "owner@example.com" }, state: st("cust_a", "staff"), candidates: [] }; }, render);
    expect(linkFn).toHaveBeenCalledWith({ bookingId: "b1", customerId: "cust_a", expected: st(null, null, true) });
    expect(toastText()).toContain("Ann linked to Ann (…4821).");
    expect(document.activeElement?.textContent).toBe("Change customer…");

    state.bookingCustomer = unlinkedCard(true);
    await render();
    await clickThen(() => button("Leave unlinked"), () => { state.bookingCustomer = { ...unlinkedCard(), state: st(null, "staff"), candidates: [] }; }, render);
    expect(mutation(UNLINK)).toHaveBeenCalledWith({ bookingId: "b1", expected: st(null, null, true) });
    expect(document.activeElement?.textContent).toBe("Choose customer…");
  });

  it("says why a stay waits: a lone match whose phone differs shows both numbers' country codes", async () => {
    state.bookingCustomer = { ...unlinkedCard(true), candidates: [{ ...ann, confirms: false, phoneHint: "+66 …1234" }], guestPhoneHint: "+687 …1234" };
    await render();
    expect(text()).toContain("Phone doesn't match exactly: guest +687 …1234, customer +66 …1234");
    state.bookingCustomer = { ...unlinkedCard(true), candidates: [ann, { ...ann, _id: "cust_b", name: "Ann B" }], guestPhoneHint: null };
    await render();
    expect(text()).toContain("2 possible customers");
  });

  it("returns focus to Choose customer when its dialog is dismissed", async () => {
    state.bookingCustomer = { ...unlinkedCard(), candidates: [] };
    await render();
    await act(async () => button("Choose customer…")!.click());
    await pressEscape();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement?.textContent).toBe("Choose customer…");
  });

  it("searches with the directory's masked search, pages it, and shows the guest's own masked contact", async () => {
    state.bookingCustomer = { ...unlinkedCard(), candidates: [] };
    state.pages.set(null, { page: [row("cust_x", "Ann"), row("cust_y", "Ann", { contact: { kind: "phone", last4: "9999" } })], isDone: false, continueCursor: "c2" });
    state.pages.set("c2", { page: [row("cust_z", "Ann Z")], isDone: true, continueCursor: "" });
    vi.useFakeTimers();
    await render();
    await act(async () => button("Choose customer…")!.click());
    const dialog = () => document.querySelector('[role="dialog"]')!;
    expect(dialog().textContent).toContain("Ann (Phone ending 4821 · Email a***@example.com)");
    await type(dialog().querySelector<HTMLInputElement>('input[aria-label="Name, phone or email"]')!, "Ann");
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(state.listArgs.at(-1)).toMatchObject({ query: "Ann", archived: false });
    expect(dialog().textContent).toContain("Phone ending 9999");
    expect(dialog().textContent).toContain("More customers match.");
    expect([...dialog().querySelectorAll("a")].map((a) => [a.getAttribute("href"), a.getAttribute("target")])).toEqual([["/admin/customers/cust_x", "_blank"], ["/admin/customers/cust_y", "_blank"]]);
    expect([...dialog().querySelectorAll("button")].map((b) => b.getAttribute("aria-label")).filter((name) => name?.startsWith("Link"))).toEqual(["Link Ann to Ann (…4821)", "Link Ann to Ann (…9999)"]);
    await act(async () => button("Next")!.click());
    expect(state.listArgs.at(-1)).toMatchObject({ paginationOpts: { numItems: 10, cursor: "c2" } });
    expect(dialog().textContent).toContain("Ann Z");
    expect(dialog().textContent).not.toContain("More customers match.");
  });

  it("links the new-customer form's match instead of opening it, offering no archived match", async () => {
    state.bookingCustomer = { ...unlinkedCard(), candidates: [] };
    state.matches.set("0812344821", [
      { _id: "cust_kept_src", name: "Ann Old", contact: phoneContact, archived: true, mergedInto: "cust_kept" },
      { _id: "cust_arch", name: "Ann Gone", contact: phoneContact, archived: true, mergedInto: null },
      { _id: "cust_live", name: "Ann Live", contact: phoneContact, archived: false, mergedInto: null },
    ]);
    // A merged profile whose kept customer is archived can't be linked, and one listed beside its kept customer appears once.
    state.matches.set("0812344821", [...(state.matches.get("0812344821") ?? []),
      { _id: "cust_src_archived_kept", name: "Ann Gone Kept", contact: phoneContact, archived: true, mergedInto: "cust_kept_archived", keptArchived: true },
      { _id: "cust_src_live", name: "Ann Copy", contact: phoneContact, archived: true, mergedInto: "cust_live", keptArchived: false },
    ]);
    const linkFn = returns(LINK, changed("change_5", { _id: "cust_kept", name: "Ann Kept", contact: phoneContact }));
    vi.useFakeTimers();
    await render();
    await act(async () => button("Choose customer…")!.click());
    await act(async () => button("New customer from guest details…")!.click());
    await act(async () => { await import("@/components/admin/customers/NewCustomerForm"); await vi.advanceTimersByTimeAsync(50); });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).not.toContain("Ann Gone");
    expect(dialog.textContent).not.toContain("Ann Copy");
    expect(dialog.textContent).not.toContain("Open profile");
    const choices = [...dialog.querySelectorAll<HTMLButtonElement>("button")].filter((b) => /Link (to this|kept) customer/.test(b.textContent ?? ""));
    expect(choices.map((b) => b.textContent)).toEqual(["Ann OldPhone ending 4821Merged · Link kept customer", "Ann LivePhone ending 4821Link to this customer"]);
    await act(async () => choices[0].click());
    expect(linkFn).toHaveBeenCalledWith({ bookingId: "b1", customerId: "cust_kept", expected: st(null) });
    expect(state.push).not.toHaveBeenCalled();
    // The toast names the customer the server linked, not the guest.
    expect(toastText()).toContain("Ann linked to Ann Kept (…4821).");
  });
});

describe("Needs review", () => {
  const render = () => act(async () => root.render(createElement(CustomersDirectory, { archived: false, review: true })));
  const candidate = (id: string, name: string, last4 = "4821") => ({ _id: id, name, contact: { kind: "phone", last4 }, archived: false, mergedInto: null });
  const reviewRow = (id: string, guest: string, extra: Record<string, unknown> = {}) => ({
    ...stay(id, addDaysIso(today, 3), addDaysIso(today, 5)), link: null, state: st(null, null, true),
    guest: { name: guest, phone: "0812344821", email: "ann@example.com" }, candidates: [candidate("cust_a", "Ann"), candidate("cust_b", "Ann Lee", "1111")], ...extra,
  });
  const page = (...rows: unknown[]) => ({ page: rows, isDone: true, continueCursor: "" });

  it("lists each stay with its dates, guest contact and matches, with a bounded count in the view picker", async () => {
    state.review = page(reviewRow("b_review", "Ann Lee"));
    state.reviewCount = { count: 100, more: true };
    await render();
    await openFilters();
    expect(viewOptions().map((radio) => [viewLabel(radio), radio.checked])).toEqual([["All customers", false], ["In house", false], ["Arriving", false], ["Not back in", false], ["To chase", false], ["Archived", false], ["Needs review (99+)", true]]);
    await act(async () => button("Done")!.click());
    expect(searchInput()).toBeNull();
    expect(text()).toContain("0812344821 · ann@example.com");
    expect(text()).toMatch(/Ann Lee · .+ → .+/);
    expect(link("Open booking")?.getAttribute("href")).toBe("/admin/hotel?booking=b_review");
    expect(state.reviewArgs.at(-1)).toEqual({ today, paginationOpts: { numItems: 10, cursor: null } });
  });

  it("links a match with a toast naming both and the dates; focus moves on, and Undo brings it back focused", async () => {
    const one = reviewRow("b_one", "Ann Lee");
    state.review = page(one, reviewRow("b_two", "Bo"));
    const linkFn = returns(LINK, changed("change_6", { _id: "cust_b", name: "Ann Lee", contact: { kind: "phone", last4: "1111" } }));
    const undo = returns(UNDO, { state: st(null, null, true) });
    await render();
    const rerender = () => root.render(createElement(CustomersDirectory, { archived: false, review: true }));
    await clickThen(() => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("aria-label") === "Link Ann Lee to Ann Lee (…1111)"), () => { state.review = page(reviewRow("b_two", "Bo")); }, rerender);
    expect(linkFn).toHaveBeenCalledWith({ bookingId: "b_one", customerId: "cust_b", expected: st(null, null, true) });
    expect(toastText()).toMatch(/Ann Lee \(.+ → .+\) linked to Ann Lee \(…1111\)\./);
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^Bo, Pool Villa/);
    await clickThen(() => toastButton("Undo"), () => { state.review = page(one, reviewRow("b_two", "Bo")); }, rerender);
    expect(undo).toHaveBeenCalledWith({ bookingId: "b_one", changeId: "change_6" });
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^Ann Lee, Pool Villa/);

    await clickThen(() => buttons("Leave unlinked")[0], () => { state.review = page(); }, rerender);
    expect(mutation(UNLINK)).toHaveBeenCalledWith({ bookingId: "b_one", expected: st(null, null, true) });
    expect(document.activeElement?.textContent).toBe("Stays to review");
  });

  it("adds the guest as a new customer from their details, then links the stay to it", async () => {
    vi.useFakeTimers();
    const create = vi.fn(async () => "cust_new");
    state.mutations.set("pos/customers:createCustomer", create);
    const linkFn = returns(LINK, changed("change_7", { _id: "cust_new", name: "Ann Lee", contact: phoneContact }));
    state.review = page(reviewRow("b_review", "Ann Lee", { guest: { name: "Ann Lee", phone: "0812344821", email: null }, candidates: [] }));
    await render();
    expect(text()).toContain("The customers it matched were archived or changed.");
    await act(async () => button("Other or new customer…")!.click());
    await act(async () => button("New customer from guest details…")!.click());
    await act(async () => { await import("@/components/admin/customers/NewCustomerForm"); await vi.advanceTimersByTimeAsync(50); });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    const name = document.querySelector<HTMLInputElement>("#customer-name")!;
    expect([name.value, document.querySelector<HTMLInputElement>("#customer-phone")!.value]).toEqual(["Ann Lee", "0812344821"]);
    await act(async () => { name.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(create).toHaveBeenCalledWith({ name: "Ann Lee", phone: "0812344821", email: undefined });
    expect(linkFn).toHaveBeenCalledWith({ bookingId: "b_review", customerId: "cust_new", expected: st(null, null, true) });
    expect(state.push).not.toHaveBeenCalled();
  });

  it("links the new-customer form's match from Needs review too", async () => {
    vi.useFakeTimers();
    state.matches.set("0812344821", [{ _id: "cust_live", name: "Ann Live", contact: phoneContact, archived: false, mergedInto: null }]);
    const linkFn = returns(LINK, changed("change_8", { _id: "cust_live", name: "Ann Live", contact: phoneContact }));
    state.review = page(reviewRow("b_review", "Ann Lee", { candidates: [] }));
    await render();
    await act(async () => button("Other or new customer…")!.click());
    await act(async () => button("New customer from guest details…")!.click());
    await act(async () => { await import("@/components/admin/customers/NewCustomerForm"); await vi.advanceTimersByTimeAsync(50); });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent?.includes("Link to this customer"))!.click());
    expect(linkFn).toHaveBeenCalledWith({ bookingId: "b_review", customerId: "cust_live", expected: st(null, null, true) });
    expect(toastText()).toContain("linked to Ann Live (…4821).");
  });

  it("keeps its page when staff open a booking and come back, and returns focus on dialog dismissal", async () => {
    state.review = { page: [reviewRow("b_one", "Ann Lee")], isDone: false, continueCursor: "next-1" };
    await render();
    await act(async () => button("Next")!.click());
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await render();
    expect(state.reviewArgs.at(-1)).toEqual({ today, paginationOpts: { numItems: 10, cursor: "next-1" } });
    await act(async () => button("Other or new customer…")!.click());
    await pressEscape();
    expect(document.activeElement?.textContent).toBe("Other or new customer…");
  });

  it("makes the previous page's stays inert while the next page loads: pointer and keyboard can't link or unlink them", async () => {
    state.reviewPages = new Map<string | null, unknown>([[null, { page: [reviewRow("b_one", "Ann Lee")], isDone: false, continueCursor: "next-1" }]]);
    await render();
    const unlinkFn = returns(UNLINK, { state: st(null), changeId: "change_9", customer: null });
    const linkFn = returns(LINK, changed("change_10"));
    const oldRow = () => document.querySelector<HTMLElement>('li[aria-label^="Ann Lee, Pool Villa"]');
    // The old button is captured before Next, as a key press already queued on it would be.
    const oldUnlink = buttons("Leave unlinked")[0];
    const oldLink = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("aria-label") === "Link Ann Lee to Ann Lee (…1111)")!;
    await act(async () => button("Next")!.click());
    expect(oldRow()?.closest("ul")?.hasAttribute("inert")).toBe(true);
    expect(oldRow()?.closest("ul")?.getAttribute("aria-busy")).toBe("true");
    expect(text()).toContain("Loading stays…");
    expect(button("Previous")!.disabled).toBe(true);
    await act(async () => { oldUnlink.click(); oldLink.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); oldLink.click(); });
    expect(unlinkFn).not.toHaveBeenCalled();
    expect(linkFn).not.toHaveBeenCalled();
    // The requested page arrives: focus moves to the list heading, and its own rows act on their own stays.
    state.reviewPages.set("next-1", { page: [reviewRow("b_two", "Bo")], isDone: true, continueCursor: "" });
    await render();
    expect(document.activeElement?.textContent).toBe("Stays to review");
    expect(document.querySelector("ul[inert]")).toBeNull();
    expect(text()).toContain("Page 2");
    await act(async () => buttons("Leave unlinked")[0].click());
    expect(unlinkFn).toHaveBeenCalledTimes(1);
    expect(unlinkFn).toHaveBeenCalledWith({ bookingId: "b_two", expected: st(null, null, true) });
  });

  it("pages with Previous and Next; an emptied later page offers the first page", async () => {
    state.review = { page: [reviewRow("b_one", "Ann Lee")], isDone: false, continueCursor: "next-1" };
    await render();
    await act(async () => button("Next")!.click());
    expect(state.reviewArgs.at(-1)).toEqual({ today, paginationOpts: { numItems: 10, cursor: "next-1" } });
    state.review = page();
    await render();
    expect(text()).toContain("No more stays to review on this page.");
    await act(async () => button("Back to the first page")!.click());
    expect(state.reviewArgs.at(-1)).toEqual({ today, paginationOpts: { numItems: 10, cursor: null } });
  });

  it("keeps the directory working when the review count fails, and Try again reopens a stale page at page one", async () => {
    state.reviewCountError = true;
    sessionStorage.setItem("admin:customers:review", JSON.stringify({ owner: "", today, cursors: [null, "stale"] }));
    await render();
    await openFilters();
    expect(viewOptions().map(viewLabel)).toEqual(["All customers", "In house", "Arriving", "Not back in", "To chase", "Archived", "Needs review"]);
    await act(async () => button("Done")!.click());
    expect(text()).toContain("Couldn't load stays to review.");
    await act(async () => button("Try again")!.click());
    expect(state.reviewArgs.at(-1)).toEqual({ today, paginationOpts: { numItems: 10, cursor: null } });
    expect(text()).toContain("No stays need review.");
  });

  it("doesn't reopen a page saved on another business date: its cursors belong to that day's ranges", async () => {
    sessionStorage.setItem("admin:customers:review", JSON.stringify({ owner: "", today: addDaysIso(today, -1), cursors: [null, '{"range":"past","cursor":null}'] }));
    await render();
    expect(state.reviewArgs.at(-1)).toEqual({ today, paginationOpts: { numItems: 10, cursor: null } });
  });

  it("says when nothing needs review", async () => {
    await render();
    expect(text()).toContain("No stays need review.");
  });
});

describe("Customer profile", () => {
  // The money tests live on Balances; the others pick their tab.
  beforeEach(() => { state.lens = ownerLens(); profileTab = "balances"; });
  const menuItem = async (label: string) => {
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="More customer actions"]')!.click());
    await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent === label)!.click());
  };
  const render = () => act(async () => root.render(profileElement()));
  const checkoutLinks = () => [...document.querySelectorAll<HTMLAnchorElement>("a")].filter((a) => a.textContent?.includes("Open checkout"));

  it("offers Adjust credit on Balances by the lens, and draws nothing the lens gates before it loads", async () => {
    await render();
    expect(button("Adjust credit")).toBeDefined();
    state.lens = ownerLens({ approve: false });
    await render();
    expect(button("Adjust credit")).toBeUndefined();
    state.lens = undefined;
    await render();
    expect(text()).toContain("Nicha Sutham");
    expect(tabNames()).toEqual([]);
  });

  it("hides Adjust credit from a viewer who can't approve, whether the lens has loaded or not", async () => {
    state.lens = ownerLens({ approve: false });
    await render();
    expect(text()).toContain("Nicha Sutham");
    expect(button("Adjust credit")).toBeUndefined();
    state.lens = undefined;
    const access = { email: "desk@example.com", role: "cashier", companyScope: false, branches: [], pendingInvitation: null, marketingInvitation: null, marketingRole: null,
      cashierRules: { revision: 0 }, capabilities: { ...staffCapabilities("cashier"), marketing: false, staffPay: false } } as unknown as StaffAccessView;
    await act(async () => root.render(createElement(StaffAccessProvider, { access }, profileElement())));
    expect(text()).toContain("Nicha Sutham");
    expect(button("Adjust credit")).toBeUndefined();
  });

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

  it("phone Contact reveals the number and focuses the call link", async () => {
    await render();
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Contact"]')!.click());
    expect(document.activeElement?.getAttribute("href")).toBe("tel:+66 81 234 4821");
  });

  it("shows lifetime spend, what open bills owe and credit in one strip, with Collect on the unpaid line, and lets staff open a bill or start a new one", async () => {
    state.value = value();
    await render();
    expect(stat("Lifetime spend")).toBe("฿86,400");
    expect(stat("Unpaid")).toBe("฿8,500");
    expect(stat("Credit & vouchers")).toBe("None");
    expect(alertLines()).toEqual(["฿8,500 unpaid · Across 1 open bill"]);
    expect(notes()).toEqual([]);
    expect(checkoutLinks()).toEqual([]);
    await act(async () => button("Collect")!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect([...dialog.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/admin/checkout?order=order_open", "/admin/checkout?customer=cust_1"]);
    expect(dialog.textContent).toContain("Start a new bill");
  });

  it("starts a new sale for the customer only once no open bill is confirmed, and says why money is partial", async () => {
    state.bills = undefined;
    await render();
    expect(button("Open checkout")?.disabled).toBe(true);
    state.bills = { page: [], isDone: true, continueCursor: "" };
    state.unpaid = { ...oneUnpaid, total: 0, counted: 0, bills: [] };
    state.value = { ...value(), partial: true };
    await render();
    expect(checkoutLinks().map((a) => a.getAttribute("href"))).toEqual(["/admin/checkout?customer=cust_1", "/admin/checkout?customer=cust_1"]);
    expect(notes()).toEqual(["Counts the latest 100 receipts, stays and visits only."]);
    expect(stat("Unpaid")).toBe("฿0");
    expect(alertLines()).toEqual([]);
    expect(buttons("Choose open bill")).toEqual([]);
  });

  it("offers a retry, not a new bill, when the bills can't be checked", async () => {
    state.billsError = true;
    await render();
    expect(checkoutLinks()).toEqual([]);
    expect(buttons("Retry checkout").length).toBeGreaterThan(0);
  });

  it("lists every open bill with Checkout's bill total in its own currency, and counts 20+", async () => {
    state.bills = { page: [bill("o1"), bill("o2", "SGD")], isDone: true, continueCursor: "" };
    state.value = { ...value(), partial: true, otherCurrency: true };
    await render();
    state.unpaid = { ...oneUnpaid, moreBills: true, otherCurrency: true };
    await render();
    expect(alertLines()).toEqual(["฿8,500 unpaid · Across 1 open bill (latest 20)"]);
    expect(notes()).toEqual(["Counts the latest 100 receipts, stays and visits only.", "Money in other currencies isn't counted.", "Only the latest 20 open bills are added up."]);
    await act(async () => buttons("Choose open bill")[0].click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector("h2")?.textContent).toBe("Choose open bill");
    const links = [...dialog.querySelectorAll("a")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["/admin/checkout?order=o1", "/admin/checkout?order=o2", "/admin/checkout?customer=cust_1"]);
    expect(links[1].textContent).toContain("Bill total SGD 8,500");
    expect(links[0].textContent).toContain("Bill total ฿8,500");
  });

  it("counts a stay the guest left without paying, by name, and opens it from there", async () => {
    // The stay is of 2026: in another year its dates also show the year.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-10-25T10:00:00+07:00") });
    const stay = { key: "stay:b1", kind: "stay", bookingId: "b1", title: "Stay at Pool Villa", checkIn: "2026-10-20", checkOut: "2026-10-22", at: Date.parse("2026-10-20T07:00:00Z"), currency: "THB", owed: 2700000, from: "2026-10-22" };
    state.unpaid = { ...oneUnpaid, unbilled: [stay], owed: 3550000 };
    await render();
    expect(stat("Unpaid")).toBe("฿35,500");
    expect(alertLines()).toEqual(["฿35,500 unpaid · Stay at Pool Villa, 1 open bill"]);
    const rows = [...document.querySelectorAll<HTMLAnchorElement>('[aria-label="Unpaid stays, visits and bills"] a')];
    expect(rows.map((a) => a.getAttribute("href"))).toEqual(["/admin/hotel?booking=b1", "/admin/checkout?order=order_open"]);
    expect(rows[0].textContent).toBe("Stay at Pool Villa · 20 Oct → 22 Oct฿27,000");
    state.unpaid = { ...oneUnpaid, total: 0, counted: 0, bills: [], unbilled: [stay], owed: 2700000 };
    await render();
    expect(alertLines()).toEqual(["฿27,000 unpaid · Stay at Pool Villa"]);
  });

  it("lists each open bill with what it still owes, linking to it in Checkout; bills to check, review or not checked aren't added up", async () => {
    state.unpaid = {
      total: 1250000, counted: 2, moreBills: false, otherCurrency: false, checkPayment: 1, awaitingApproval: 1, couponReview: 1, reviewRows: 1, unchecked: 1, unbilled: [], moreUnbilled: false, owed: 1250000,
      bills: [unpaidBill("o1", 850000), unpaidBill("o2", 400000, { state: "paying" }), unpaidBill("o3", 99000, { state: "checkPayment" }),
        unpaidBill("o4", 50000, { state: "reviewRows" }), unpaidBill("o5", 50000, { state: "unchecked" }),
        unpaidBill("o6", 50000, { state: "awaitingApproval" }), unpaidBill("o7", 50000, { state: "couponReview" })],
    };
    state.balances = { ...noBalances, summary: { voucherBalance: 170000, sessions: 6, instruments: 4, expiringSoon: 1, incomplete: false } };
    await render();
    expect(stat("Unpaid")).toBe("฿12,500");
    expect(alertLines()).toEqual(["฿12,500 unpaid · Across 2 open bills, 5 more to check"]);
    const bills = [...document.querySelectorAll<HTMLAnchorElement>('[aria-label="Unpaid stays, visits and bills"] a')];
    expect(bills.map((a) => a.getAttribute("href"))).toEqual(["o1", "o2", "o3", "o4", "o5", "o6", "o7"].map((id) => `/admin/checkout?order=${id}`));
    expect(bills.map((a) => a.textContent)).toEqual(["Order #o1฿8,500", "Order #o2 · Paying฿4,000", "Order #o3 · Check paymentIn Checkout", "Order #o4 · Rows changedIn Checkout",
      "Order #o5 · Not checkedIn Checkout", "Order #o6 · Waiting for approvalIn Checkout", "Order #o7 · Coupon needs reviewIn Checkout"]);
    expect(notes()).toEqual([
      "1 bill has a payment to check in Checkout, so it isn't added up.",
      "1 bill is waiting for a manager's approval, so it isn't added up.",
      "1 bill has a coupon to check in Checkout, so it isn't added up.",
      "1 bill has an item that changed since it was added (a stay, appointment, product or package). Update it in Checkout; until then it isn't added up.",
      "1 bill couldn't be checked here, so it isn't added up.",
    ]);
    expect(stat("Credit & vouchers")).toBe("฿1,700");
    expect(statSub("Credit & vouchers")).toBe("in vouchers · 6 sessions");
  });

  it("shows a foreign-only open bill in its own currency, never ฿0", async () => {
    state.unpaid = { ...oneUnpaid, total: 0, counted: 0, otherCurrency: true, bills: [unpaidBill("o_usd", 12000, { currency: "USD" })] };
    await render();
    expect(stat("Unpaid")).toBe("$120");
    expect(alertLines()).toEqual(["$120 unpaid · Across 1 open bill"]);
    expect(text()).not.toContain("Across 0 open bills");
    expect([...document.querySelectorAll('[aria-label="Unpaid stays, visits and bills"] a')].map((a) => [a.textContent, a.getAttribute("href")])).toEqual([["Order #o_usd$120", "/admin/checkout?order=o_usd"]]);
    expect(notes()).toEqual([]);
  });

  it("leads with the bill count for mixed currencies and shows each currency's subtotal, never added together", async () => {
    state.unpaid = { ...oneUnpaid, total: 1250000, counted: 2, otherCurrency: true, checkPayment: 1,
      bills: [unpaidBill("o1", 850000), unpaidBill("o2", 400000, { state: "paying" }), unpaidBill("o_usd", 18650, { currency: "USD" }), unpaidBill("o_eur", 5000, { currency: "EUR" }), unpaidBill("o_chk", 99000, { state: "checkPayment", currency: "USD" })] };
    await render();
    expect(stat("Unpaid")).toBe("4 open bills");
    expect(alertLines()).toEqual(["4 open bills · ฿12,500 · €50 · $186.50, 1 more to check"]);
    expect(notes()).toContain("Bills in different currencies are shown separately, never added together.");
    expect([...document.querySelectorAll('[aria-label="Unpaid stays, visits and bills"] a')].map((a) => a.getAttribute("href"))).toEqual(["o1", "o2", "o_usd", "o_eur", "o_chk"].map((id) => `/admin/checkout?order=${id}`));
  });

  it("keeps a foreign bill's amount when another bill awaits review", async () => {
    state.unpaid = { ...oneUnpaid, total: 0, counted: 0, otherCurrency: true, reviewRows: 1, bills: [unpaidBill("o_usd", 12000, { currency: "USD" }), unpaidBill("o_rev", 50000, { state: "reviewRows" })] };
    await render();
    expect(alertLines()).toEqual(["$120 unpaid · Across 1 open bill, 1 more to check"]);
  });

  it("says how many bills need checking instead of ฿0 when none can be added up", async () => {
    state.unpaid = { ...oneUnpaid, total: 0, counted: 0, checkPayment: 1, bills: [unpaidBill("o3", 99000, { state: "checkPayment" })] };
    await render();
    expect(stat("Unpaid")).toBe("To check");
    expect(alertLines()).toEqual(["1 open bill needs checking in Checkout"]);
  });

  it("says recorded credit can't be used at Checkout yet", async () => {
    state.balances = { ...noBalances, summary: { voucherBalance: 0, creditBalance: 70000, sessions: 0, instruments: 1, expiringSoon: 0, incomplete: false } };
    await render();
    expect(stat("Credit & vouchers")).toBe("฿700");
    expect(statSub("Credit & vouchers")).toBe("credit");
    await openTab("Balances");
    expect(text()).toContain("Recorded credit can't be used at Checkout yet.");
  });

  it("says when Balances may be more than shown", async () => {
    state.balances = { ...noBalances, summary: { voucherBalance: 5000, sessions: 0, instruments: 1, expiringSoon: 0, incomplete: true }, partial: true };
    await render();
    expect(stat("Credit & vouchers")).toBe("฿50");
    await openTab("Balances");
    expect(text()).toContain("May be more: not every package or voucher could be read");
  });

  it("doesn't offer a new bill for an archived customer", async () => {
    state.profile = { ...profile, archivedAt: 1 };
    await render();
    await act(async () => buttons("Choose open bill")[0].click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).not.toContain("Start a new bill");
    expect(dialog.textContent).not.toContain("or start a new one");
  });

  it("keeps a failed open-bills list inside its dialog", async () => {
    await render();
    await act(async () => buttons("Choose open bill")[0].click());
    state.billsError = true;
    await render();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Couldn't load this customer's open bills.");
    expect(document.querySelector("h2")?.textContent).toBe("Nicha Sutham");
  });

  it("returns focus to the ⋯ menu after a dialog opened from it closes", async () => {
    await render();
    const more = document.querySelector<HTMLButtonElement>('[aria-label="More customer actions"]')!;
    await act(async () => more.click());
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent === "Merge into another profile");
    expect(item).toBeDefined();
    await act(async () => item!.click());
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it("offers Restore instead of checkout for an archived customer", async () => {
    state.profile = { ...profile, archivedAt: 1 };
    await render();
    expect(text()).toContain("Archived");
    expect(checkoutLinks()).toEqual([]);
    const restore = buttons("Restore customer");
    expect(restore).toHaveLength(2);
    await act(async () => restore[0].click());
    expect(state.mutations.get("pos/customers:setCustomerArchived")).toHaveBeenCalledWith({ customerId: "cust_1", expectedRevision: 2, archived: false });
    expect(text()).toContain("Customer restored.");
    expect(document.activeElement?.tagName).toBe("H2");
  });

  it("offers Undo after archiving", async () => {
    await render();
    const archive = state.mutations.get("pos/customers:setCustomerArchived") ?? vi.fn(async () => null);
    state.mutations.set("pos/customers:setCustomerArchived", archive);
    await render();
    await act(async () => { await (document.querySelector('[aria-label="More customer actions"]') as HTMLButtonElement).click(); });
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent === "Archive customer");
    expect(item).toBeDefined();
    await act(async () => item!.click());
    expect(archive).toHaveBeenCalledWith({ customerId: "cust_1", expectedRevision: 2, archived: true });
    expect(text()).toContain("Customer archived.");
    await act(async () => button("Undo")!.click());
    expect(archive).toHaveBeenLastCalledWith({ customerId: "cust_1", expectedRevision: 3, archived: false });
    // The menu item is gone, so focus goes back to ⋯.
    expect(document.activeElement).toBe(document.querySelector('[aria-label="More customer actions"]'));
  });

  it("returns focus to the ⋯ menu after Edit opened from it closes", async () => {
    await render();
    const more = document.querySelector<HTMLButtonElement>('[aria-label="More customer actions"]')!;
    await menuItem("Edit profile");
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("Edit profile");
    await act(async () => button("Cancel")!.click());
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it("says in plain words why a merge stopped, and Resume shows the reason it still can't run", async () => {
    const stopped = "Merge stopped: the kept customer is archived. Restore it, then Resume merge.";
    state.profile = { ...profile, archivedAt: 1, mergedInto: "cust_kept", mergeProgress: { _id: "job_1", status: "running", movedOrders: 100, movedBookings: 0, stopped: "kept_archived" } };
    const resume = vi.fn(async () => ({ stopped }));
    state.mutations.set("pos/customers:resumeCustomerMerge", resume);
    await render();
    expect(text()).toContain(stopped);
    expect(text()).toContain("Merge stopped · 100 order references moved.");
    expect(text()).not.toContain("Merge in progress");
    await act(async () => button("Resume merge")!.click());
    expect(resume).toHaveBeenCalledWith({ sourceId: "cust_1" });
    expect([...document.querySelectorAll('[role="alert"]')].map((el) => el.textContent)).toContain(stopped);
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

  it("edits in a dialog with Cancel and Save; Notes opens titled Notes, starting on the notes field", async () => {
    await render();
    await menuItem("Notes…");
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("Notes");
    expect(document.activeElement?.id).toBe("customer-edit-notes");
    await act(async () => button("Cancel")!.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await menuItem("Edit profile");
    const name = document.querySelector<HTMLInputElement>("#customer-edit-name")!;
    await type(name, "Nicha S.");
    await act(async () => { name.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(state.mutations.get("pos/customers:updateCustomer")).toHaveBeenCalledWith(expect.objectContaining({ customerId: "cust_1", expectedRevision: 2, name: "Nicha S." }));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(text()).toContain("Customer saved.");
  });

  it("clears a failed save's error when the dialog closes", async () => {
    await render();
    state.mutations.set("pos/customers:updateCustomer", vi.fn(async () => { throw new Error("This customer changed."); }));
    await render();
    await menuItem("Edit profile");
    const name = document.querySelector<HTMLInputElement>("#customer-edit-name")!;
    await act(async () => { name.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain("changed");
    await act(async () => button("Cancel")!.click());
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("starts the merge search with this customer's name and masks candidates' contacts", async () => {
    profileTab = "details";
    state.candidates = [{ _id: "cust_2", name: "Nicha Sutham", phone: "+66 81 999 1234", email: undefined, revision: 0, archivedAt: undefined, mergedInto: undefined }];
    await render();
    await act(async () => button("Merge into another profile")!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Choose the profile to keep");
    expect(dialog.textContent).not.toContain("is archived");
    expect(document.querySelector<HTMLInputElement>('[aria-label="Find customer to keep"]')!.value).toBe("Nicha Sutham");
    expect(dialog.textContent).toContain("Nicha Sutham · Phone ending 1234");
    expect(dialog.textContent).not.toContain("999");
  });

  it("keeps history behind Show history", async () => {
    profileTab = "details";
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
    expect(text()).not.toContain("removed");
    expect(link("Back to customers")?.getAttribute("href")).toBe("/admin/customers");
  });

  it("returns from a customer's profile to the Outreach queue", async () => {
    state.chase = {
      page: [{
        customerId: profile._id, name: profile.name, contact: phoneContact, more: 0, updating: false,
        item: {
          key: "review:stay_1", kind: "outreach", reason: "Review request", due: today,
          dueState: "today", trigger: "review_request", channels: ["email"], owner: null, lastOutcome: null,
        },
      }],
      isDone: true, continueCursor: "",
    };
    await act(async () => root.render(createElement(CustomersDirectory, { archived: false, chase: "outreach" })));
    await act(async () => link(profile.name)!.click());
    await render();
    expect(link("To chase · Outreach")?.getAttribute("href")).toBe("/admin/customers?view=chase&filter=outreach");
  });

  it("returns to the work queue it came from, for this staff member and resort date only", async () => {
    const origin = (extra: Record<string, unknown>) => sessionStorage.setItem("admin:customers:origin", JSON.stringify({ owner: "", today, href: "/admin/customers?view=chase&filter=balances", label: "To chase · Balances", row: "cust_1", index: 3, ...extra }));
    const crumbs = () => [...document.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Breadcrumb"] a')].map((a) => [a.textContent?.trim(), a.getAttribute("href")]);
    origin({});
    await render();
    expect(crumbs()).toEqual([["Customers", "/admin/customers"], ["To chase · Balances", "/admin/customers?view=chase&filter=balances"]]);
    const remount = async () => { await act(async () => root.unmount()); root = createRoot(document.body.appendChild(document.createElement("div"))); await render(); };
    origin({ owner: "someone@else.test" });
    await remount();
    expect(crumbs()).toEqual([["Customers", "/admin/customers"]]);
    origin({ today: addDaysIso(today, -1) });
    await remount();
    expect(crumbs()).toEqual([["Customers", "/admin/customers"]]);
    state.profile = null;
    origin({});
    await remount();
    expect(link("Back to To chase · Balances")?.getAttribute("href")).toBe("/admin/customers?view=chase&filter=balances");
  });

  it("shows the VIP breadcrumb only with current finance access", async () => {
    sessionStorage.setItem("admin:customers:origin", JSON.stringify({ owner: "", today, href: "/admin/customers?view=vip", label: "VIP", row: "cust_1", index: 0 }));
    state.lens = ownerLens({ finance: false });
    await render();
    expect(document.querySelector('nav[aria-label="Breadcrumb"] a[href*="vip"]')).toBeNull();
    state.lens = ownerLens({ finance: true });
    await render();
    expect(document.querySelector('nav[aria-label="Breadcrumb"] a[href*="vip"]')?.textContent?.trim()).toBe("VIP");
  });

  it("opens on Transactions and switches tabs, keeping ?tab= in the route's hands", async () => {
    profileTab = undefined;
    await render();
    expect(tabNames()).toEqual(["Transactions", "Balances", "Activity", "Details"]);
    expect(document.querySelector('[aria-label="Customer profile"] [role="tab"][aria-selected="true"]')?.textContent).toBe("Transactions");
    // Uncontrolled, as the quick view is: a tab press shows that tab.
    await openTab("Details");
    expect(document.querySelector('[aria-label="Customer profile"] [role="tab"][aria-selected="true"]')?.textContent).toBe("Details");
    expect(document.querySelector('[role="tabpanel"]')?.textContent).toContain("Notes");
    await openTab("Activity");
    expect(document.querySelector('[role="tabpanel"]')?.textContent).toContain("To chase");
  });

  it("leaves out the tabs, stats and sections a lens without money, balances or contact removes, never disabled", async () => {
    state.value = value();
    state.lens = { ...ownerLens(), money: false, due: false, adjustCredit: false, finance: false, contact: false, consent: false, chats: false, merge: false };
    profileTab = "details";
    await render();
    // The server answers Transactions and every number of the strip only with money, and Activity only with contact.
    expect(tabNames()).toEqual(["Details"]);
    expect(stat("Lifetime spend")).toBeUndefined();
    expect(stat("Unpaid")).toBeUndefined();
    expect(stat("Credit & vouchers")).toBeUndefined();
    expect(stat("Stays")).toBeUndefined();
    expect(alertLines()).toEqual([]);
    expect(document.querySelector('[aria-label="Customer profile"] [role="tab"][disabled]')).toBeNull();
    expect(text()).not.toContain("Consent");
    expect(text()).not.toContain("Duplicates");
    expect(text()).not.toContain("Notes");
    // A tab the lens removed falls back to the first one the viewer has.
    profileTab = "balances";
    await render();
    expect(document.querySelector('[aria-label="Customer profile"] [role="tab"][aria-selected="true"]')?.textContent).toBe("Details");
  });

  it("shows Follow-up due as one line that opens Activity, and the tab says how many are due", async () => {
    const item = { key: "manual:1", kind: "manual", reason: "Confirm airport transfer", due: "2026-12-20", dueState: "today", amount: null, date: null, count: 1, billId: null, owner: null, mine: true, snoozedUntil: null, lastOutcome: null, channels: null };
    state.profileChase = { counted: true, updating: false, partial: false, more: 0, moreCapped: false, items: [item] };
    profileTab = undefined;
    await render();
    expect(alertLines()).toContain("Follow-up due today: Confirm airport transfer");
    expect(tabNames()).toContain("Activity");
    await act(async () => button("Open")!.click());
    expect(document.querySelector('[aria-label="Customer profile"] [role="tab"][aria-selected="true"]')?.textContent).toContain("Activity");
  });

  it("opens Balances and scrolls to the ledger from View ledger in To chase, and from an old #packages link", async () => {
    const item = { key: "expiring", kind: "expiring", reason: "Spa package", due: "2026-12-20", dueState: "today", amount: null, date: "2026-12-30", count: 1, billId: null, owner: null, mine: true, snoozedUntil: null, lastOutcome: null, channels: null, followUpId: null, revision: null };
    state.profileChase = { counted: true, updating: false, partial: false, more: 0, moreCapped: false, items: [item] };
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => undefined);
    // As the route does: the tab lives in the URL, so a tab change comes back as a new `tab`.
    const routed = (): ReturnType<typeof profileElement> => createElement(CustomerProfile, { customerId: "cust_1", tab: profileTab, onTab: (next) => { profileTab = next; root.render(routed()); } });
    profileTab = "activity";
    await act(async () => root.render(routed()));
    await act(async () => button("View ledger")!.click());
    expect(document.querySelector('[aria-label="Customer profile"] [role="tab"][aria-selected="true"]')?.textContent).toBe("Balances");
    expect(scroll).toHaveBeenCalledTimes(1);
    expect((scroll.mock.contexts[0] as HTMLElement).id).toBe("packages");
    scroll.mockClear();
    // The queue's link is /admin/customers/<id>#packages: the page opens Balances and scrolls once it has drawn.
    window.location.hash = "#packages";
    profileTab = undefined;
    await act(async () => root.render(createElement("div")));
    await render();
    expect(document.querySelector('[aria-label="Customer profile"] [role="tab"][aria-selected="true"]')?.textContent).toBe("Balances");
    expect(scroll).toHaveBeenCalled();
    window.location.hash = "";
    scroll.mockRestore();
  });

  it("draws nothing gated before the lens loads, and no ⋯ menu for a lens that can't edit", async () => {
    state.lens = { ...ownerLens(), edit: false, merge: false };
    profileTab = undefined;
    await render();
    expect(document.querySelector('button[aria-label="More customer actions"]')).toBeNull();
  });

  it("returns to the archived view it came from", async () => {
    sessionStorage.setItem("admin:customers:directory", JSON.stringify({ owner: "", archived: true, search: "", cursors: [null] }));
    await render();
    expect(document.querySelector('nav[aria-label="Breadcrumb"] a')?.getAttribute("href")).toBe("/admin/customers?view=archived");
  });
});

describe("Customer value", () => {
  const summary = { counted: true, tierSpend: 8640000, tier: "gold", tierAt: Date.UTC(2026, 8, 1), lifecycle: "active", stays: 3, autoStays: 2, lastStay: "2026-11-14", lastVisit: "2026-11-20", stayStatus: "none", stayDate: null, spend: 8640000, partial: false, otherCurrency: false, updating: false };
  const finance = { vip: true, score: 77, revenueScore: 63, retentionScore: 95, marginScore: 93, marginBps: 7600, marginCoverageBps: 1400, serviceRevenue: 1200000, coveredRevenue: 1200000, serviceCost: 288000 };
  const card = () => [...document.querySelectorAll("section")].find((el) => el.querySelector("h2")?.textContent === "Value")!;
  const renderProfile = () => {
    profileTab = "details";
    state.lens ??= ownerLens();
    return act(async () => root.render(profileElement()));
  };

  /** The sentence behind a figure's ⓘ. */
  const about = async (label: string) => {
    const tip = card().querySelector<HTMLButtonElement>(`button[aria-label="About ${label}"]`)!;
    await act(async () => tip.click());
    const said = document.querySelector('[role="tooltip"]')?.textContent ?? "";
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    return said;
  };

  it("shows everyone the tier, lifecycle, last stay and spend as figures, their explanations behind ⓘ, with no score, margin or VIP", async () => {
    state.value = { ...summary, finance: null };
    await renderProfile();
    const content = card().textContent ?? "";
    expect(content).toContain("Gold");
    expect(content).not.toContain("Inactivity and partial refunds");
    expect(await about("tier")).toContain("Inactivity and partial refunds don't lower it; a void or full refund within 30 days of reaching it can.");
    expect(content).not.toContain("never lowered");
    expect(content).toContain("Active");
    expect(content).toContain("14 Nov");
    expect(content).toContain("3 completed stays");
    expect(await about("last stay")).toContain("2 stays linked automatically by exact phone or email");
    expect(content).toContain("฿86,400");
    expect(content).toContain("฿113,600 more to Platinum");
    for (const word of ["Value score", "VIP", "Margin", "score"]) expect(content).not.toContain(word);
  });

  it("draws the score as one bar, each part as wide as its weight, hatched where there is no data", async () => {
    state.value = { ...summary, finance: { ...finance, marginScore: null, marginBps: null, marginCoverageBps: 0 } };
    await renderProfile();
    const slices = [...card().querySelectorAll<HTMLElement>("[data-slice]")];
    expect(slices.map((slice) => [slice.dataset.slice, slice.style.flexGrow])).toEqual([["Revenue", "35"], ["Retention", "30"], ["Margin", "20"]]);
    const hatched = (slice: HTMLElement) => slice.lastElementChild!.className.includes("repeating-linear-gradient");
    expect(slices.map(hatched)).toEqual([false, false, true]);
    expect([...card().querySelectorAll("li")].map((li) => li.querySelector(".tabular-nums")?.textContent)).toEqual(["63 / 100", "95 / 100", "No data"]);
    state.value = { ...summary, finance };
    await renderProfile();
    expect([...card().querySelectorAll<HTMLElement>("[data-slice]")].map(hatched)).toEqual([false, false, true]);
    expect(card().textContent).toContain("No data for 86% of its share");
  });

  it("shows finance the score, each part explained, margin as services only, and VIP", async () => {
    state.value = { ...summary, finance };
    await renderProfile();
    const content = card().textContent ?? "";
    expect(content).toContain("77 / 100");
    expect(content).toContain("VIP");
    expect(await about("margin")).toContain("Margin covers services only: 76%");
    expect(await about("value score")).toContain("Referrals aren't recorded yet");
    expect(await about("value score")).toContain("Includes 2 stays linked automatically by exact phone or email");
    // The numbers carry each part; the bar is decoration.
    expect([...card().querySelectorAll("li")].map((li) => li.querySelector(".tabular-nums")?.textContent)).toEqual(["63 / 100", "95 / 100", "93 / 100"]);
  });

  it("shows the tier badge, and VIP to finance, in the header and the tier card with Value, without VIP, only for a guest with a tier", async () => {
    const header = () => [...document.querySelectorAll("header")].find((el) => el.textContent?.includes("Nicha Sutham"))!;
    state.value = { ...summary, finance };
    await renderProfile();
    expect(header().textContent).toContain("Gold");
    expect(header().textContent).toContain("VIP");
    const tierCard = document.querySelector('[data-testid="tier-card"]')!;
    expect(tierCard.getAttribute("data-tier")).toBe("gold");
    expect(tierCard.textContent).toContain("฿113,600 to Platinum");
    expect(tierCard.innerHTML).not.toMatch(/vip/i);
    // Without Finance access the header never says VIP.
    state.lens = ownerLens({ finance: false });
    state.value = { ...summary, finance: null };
    await renderProfile();
    expect(header().textContent).not.toContain("VIP");
    state.value = { ...summary, tier: "none", tierSpend: 0, spend: 0, finance: null };
    await renderProfile();
    expect(document.querySelector('[data-testid="tier-card"]')).toBeNull();
    expect(header().textContent).not.toContain("Gold");
  });

  it("says Updating… while the value is being counted, and shows no result before the first count", async () => {
    state.value = { ...summary, updating: true, finance: null };
    await renderProfile();
    expect(card().querySelector('[role="status"]')?.textContent).toBe("Updating…");
    // A row queued but never counted: no ฿0, New or "No tier yet" beside Updating….
    for (const first of [null, { ...summary, counted: false, updating: true, tier: "none", lifecycle: "new", spend: 0, stays: 0, lastStay: null, finance: null }]) {
      state.value = first;
      await renderProfile();
      expect(card().querySelector('[role="status"]')?.textContent).toBe("Updating…");
      expect(card().textContent).toContain("Value appears here once this customer's records are counted.");
      for (const word of ["฿0", "New", "No tier yet", "Lifetime spend"]) expect(card().textContent).not.toContain(word);
    }
  });

  it("keeps saying Updating… after a failed first count, until a result exists", async () => {
    state.value = { ...summary, counted: false, updating: false, finance: null };
    await renderProfile();
    expect(card().querySelector('[role="status"]')?.textContent).toBe("Updating…");
  });

  it("shows All for a VIP link while finance access loads, without asking for the VIP list", async () => {
    state.pages.set(null, { page: [row("cust_1", "Nicha Sutham")], isDone: true, continueCursor: "" });
    await act(async () => root.render(createElement(CustomersDirectory, { archived: false, view: "vip" })));
    await openFilters();
    expect(viewOptions().find((radio) => radio.checked)?.value).toBe("all");
    expect(state.valueArgs).toEqual([]);
    expect(state.push).not.toHaveBeenCalled();
  });

  it("keeps a VIP return on its saved page while finance access loads", async () => {
    const today = resortTodayIso(Date.now());
    sessionStorage.setItem("admin:customers:directory", JSON.stringify({ owner: "", archived: false, search: "", cursors: [null, "vip-page-2"], view: "vip", today }));
    sessionStorage.setItem("admin:customers:origin", JSON.stringify({ owner: "", today, href: "/admin/customers?view=vip", label: "VIP", row: "cust_1", index: 0 }));
    state.valuePage = { page: [row("cust_1", "Nicha Sutham")], isDone: true, continueCursor: "" };
    const renderVip = () => act(async () => root.render(createElement(CustomersDirectory, { archived: false, view: "vip" })));
    await renderVip();
    expect(state.valueArgs).toEqual([]);
    state.lens = ownerLens({ finance: true });
    await renderVip();
    expect(state.valueArgs.at(-1)).toMatchObject({ view: "vip", paginationOpts: { cursor: "vip-page-2" } });
    expect(document.activeElement).toBe(link("Nicha Sutham"));
  });

  it("changes the chase reason in the same filter sheet and resets to all customers", async () => {
    await act(async () => root.render(createElement(CustomersDirectory, { archived: false, chase: "expiring" })));
    expect(filterButton().getAttribute("aria-label")).toContain("active");
    await openFilters();
    const reason = document.querySelector<HTMLButtonElement>('[role="dialog"] button[role="combobox"]')!;
    expect(document.querySelector(`label[for="${reason.id}"]`)?.textContent).toBe("To chase filter");
    expect(reason.textContent).toBe("Expiring");
    await chooseOption(reason, "Balances");
    expect(state.push).toHaveBeenCalledWith("/admin/customers?view=chase&filter=balances");
    await act(async () => button("Reset")!.click());
    expect(state.push).toHaveBeenCalledWith("/admin/customers");
  });

  it("shows Updating… for a customer with no value row yet, not blank figures", async () => {
    state.pages.set(null, { page: [row("cust_1", "Nicha Sutham", { value: null })], isDone: true, continueCursor: "" });
    await act(async () => root.render(createElement(CustomersDirectory, { archived: false })));
    expect(link("Nicha Sutham")!.closest("td")!.textContent).toContain("Updating…");
  });

  it("sends a shared VIP link to All when this person has no finance access, so a view stays selected", async () => {
    state.lens = ownerLens({ finance: false });
    state.valuePage = { page: [], isDone: true, continueCursor: "" };
    await act(async () => root.render(createElement(CustomersDirectory, { archived: false, view: "vip" })));
    expect(state.push).toHaveBeenCalledWith("/admin/customers", { onlyWhileOn: "/admin/customers" });
  });

  it("shows Updating… in a directory row until its first count lands, not ฿0 or No stay yet", async () => {
    state.pages.set(null, { page: [row("cust_1", "Nicha Sutham", { value: value({ counted: false, updating: true, tier: "none", spend: 0, lastStay: null }) })], isDone: true, continueCursor: "" });
    await act(async () => root.render(createElement(CustomersDirectory, { archived: false })));
    const cells = link("Nicha Sutham")!.closest("tr")!.textContent ?? "";
    // In the Customer cell, which stays visible when the row stacks at 360px.
    expect(link("Nicha Sutham")!.closest("td")!.textContent).toContain("Updating…");
    for (const word of ["฿0", "No stay yet"]) expect(cells).not.toContain(word);
  });

  it("keeps value view pages for one business date: a page saved yesterday reopens at page one", async () => {
    const today = resortTodayIso(Date.now());
    state.valuePage = { page: [row("cust_1", "Nicha Sutham", { value: value({ stayStatus: "in_house", stayDate: today }) })], isDone: false, continueCursor: "c2" };
    const save = (day: string) => sessionStorage.setItem("admin:customers:directory", JSON.stringify({ owner: "", archived: false, search: "", cursors: [null, "c2"], view: "inHouse", today: day }));
    save(addDaysIso(today, -1));
    await act(async () => root.render(createElement(CustomersDirectory, { archived: false, view: "inHouse" })));
    expect(state.valueArgs.at(-1)).toMatchObject({ today, paginationOpts: { cursor: null } });
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    save(today);
    await act(async () => root.render(createElement(CustomersDirectory, { archived: false, view: "inHouse" })));
    expect(state.valueArgs.at(-1)).toMatchObject({ today, paginationOpts: { cursor: "c2" } });
  });

  it("lists value views from the URL without search, labels stay status, and offers VIP to finance only", async () => {
    const today = resortTodayIso(Date.now());
    state.valuePage = { page: [row("cust_1", "Nicha Sutham", { value: value({ stayStatus: "in_house", stayDate: today }) }), row("cust_2", "Daniel Weber", { value: value({ stayStatus: "in_house", stayDate: addDaysIso(today, 2) }) })], isDone: true, continueCursor: "" };
    await act(async () => root.render(createElement(CustomersDirectory, { archived: false, view: "inHouse" })));
    expect(state.valueArgs.at(-1)).toEqual({ view: "inHouse", today, paginationOpts: { numItems: 20, cursor: null } });
    expect(link("Nicha Sutham")!.closest("tr")!.textContent).toContain("Departing today");
    expect(link("Daniel Weber")!.closest("tr")!.textContent).toContain("In house");
    expect(searchInput()).toBeNull();
    await openFilters();
    expect(viewOptions().map(viewLabel)).not.toContain("VIP");
    await act(async () => button("Done")!.click());
    state.lens = ownerLens({ finance: true });
    state.valuePage = { page: [], isDone: true, continueCursor: "" };
    await act(async () => root.render(createElement(CustomersDirectory, { archived: false, view: "arriving" })));
    expect(text()).toContain("No customers arrive today.");
    await openFilters();
    await selectView("vip");
    expect(state.push).toHaveBeenCalledWith("/admin/customers?view=vip");
  });

  it("sorts All by last stay or spend from the Sort menu, and a search uses search order", async () => {
    vi.useFakeTimers();
    state.lens = ownerLens();
    state.pages.set(null, { page: [row("cust_1", "Nicha Sutham")], isDone: true, continueCursor: "" });
    await act(async () => root.render(createElement(CustomersDirectory, { archived: false })));
    const sortButton = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.startsWith("Sort:"));
    expect(sortButton()?.textContent).toBe("Sort: Newest first");
    await act(async () => sortButton()!.click());
    const choices = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(choices.map((el) => el.textContent)).toEqual(["Newest first", "Last stay", "Lifetime spend"]);
    await act(async () => choices.find((el) => el.textContent === "Lifetime spend")!.click());
    expect(state.push).toHaveBeenCalledWith("/admin/customers?sort=spend");
    state.valuePage = { page: [row("cust_2", "Daniel Weber")], isDone: true, continueCursor: "" };
    await act(async () => root.render(createElement(CustomersDirectory, { archived: false, sort: "spend" })));
    expect(state.valueArgs.at(-1)).toMatchObject({ view: "bySpend" });
    expect(link("Daniel Weber")).toBeDefined();
    expect(sortButton()?.textContent).toBe("Sort: Lifetime spend");
    await type(searchInput(), "Nicha");
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(state.listArgs.at(-1)).toMatchObject({ query: "Nicha", archived: false });
    expect(sortButton()).toBeUndefined();
    // Lifetime spend needs money: a viewer without it isn't offered it.
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    state.lens = { ...ownerLens(), money: false };
    await act(async () => root.render(createElement(CustomersDirectory, { archived: false })));
    await act(async () => sortButton()!.click());
    expect([...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].map((el) => el.textContent)).toEqual(["Newest first", "Last stay"]);
  });

  it("shows the tier badge, without VIP, on the booking's customer card", async () => {
    state.bookingCustomer = { customer: { _id: "cust_a", name: "Ann", contact: phoneContact, archived: false, mergedInto: null, tier: "platinum" }, link: { source: "auto", at: 1, by: "system" }, state: { customerId: "cust_a", source: "auto", review: false }, candidates: [] };
    await act(async () => root.render(createElement(BookingGuestCustomer, { bookingId: "b1" as Id<"bookings">, guest: { name: "Ann", phone: "0812344821", email: "ann@example.com" } })));
    expect(document.querySelector('[title="Platinum tier"]')?.textContent).toBe("Platinum");
    expect(text()).not.toContain("VIP");
  });
});
