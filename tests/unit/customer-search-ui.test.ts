// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import { customerLens } from "convex/shared/customerLens";
import { staffCapabilities } from "convex/shared/staffTypes";
import { resortTodayIso } from "convex/shared/time";

const state = vi.hoisted(() => ({
  lens: undefined as unknown,
  lensError: false,
  tags: undefined as unknown,
  suggest: undefined as unknown,
  suggestArgs: [] as unknown[],
  listArgs: [] as unknown[],
  valueArgs: [] as unknown[],
  list: { page: [], isDone: true, continueCursor: "" } as unknown,
  push: vi.fn(),
  replace: vi.fn(),
}));

/** A fixed answer, or one worked out from the arguments, as the server gives another day another answer. */
const answer = (value: unknown, args: unknown) => typeof value === "function" ? (value as (args: unknown) => unknown)(args) : value;
vi.mock("convex/react", () => ({
  useQueries: (requests: Record<string, { query: FunctionReference<"query">; args: unknown }>) => Object.fromEntries(Object.entries(requests).map(([key, { query, args }]) => {
    const name = getFunctionName(query);
    if (name === "pos/customers:customerLens") return [key, state.lensError ? new Error("offline") : state.lens];
    if (name === "pos/customerTags:listTags") return [key, state.tags];
    if (name === "pos/customerSearch:customerSuggest") {
      state.suggestArgs.push(args);
      return [key, answer(state.suggest, args)];
    }
    return [key, undefined];
  })),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    if (name === "pos/customers:listCustomers") { state.listArgs.push(args); return answer(state.list, args); }
    if (name === "pos/customerValue:listCustomerValues") { state.valueArgs.push(args); return state.list; }
    return undefined;
  },
  useMutation: () => vi.fn(),
  useConvex: () => ({}),
}));
vi.mock("@/platform/navigation", () => ({
  useRouter: () => ({ push: state.push, replace: state.replace }),
  usePathname: () => "/admin/customers",
  useSearchParams: () => new URLSearchParams(),
}));

import { CustomersDirectory } from "@/components/admin/customers/CustomersDirectory";
import { monthNameLong } from "@/shared/format/dates";
import { allowedFilters, filterPills, filterSearch, parseUrlFilters, serverFilters, withFilters } from "@/components/admin/customers/customer-filters";
import { CustomerLabel, customerContactText } from "@/components/checkout/customer-label";

const TODAY = resortTodayIso(Date.now());
const T1 = "k17abcdefghijklmnopqrstuv1";
const T2 = "k17abcdefghijklmnopqrstuv2";
const ownerLens = (extra: Record<string, boolean> = {}) => ({ ...customerLens({ role: "owner", companyScope: true, capabilities: staffCapabilities("owner"), finance: true }), ...extra });
const tag = (id: string, name: string) => ({ _id: id, name, color: "rose", customers: 3, archived: false, mergingInto: null });
const row = (id: string, name: string) => ({ _id: id, name, contact: { kind: "phone", last4: "4821" }, archived: false, mergedInto: null, value: null, tags: [] });
const suggestions = {
  customers: [{ _id: "cust_emma", name: "Emma Clarke", contact: { kind: "phone", last4: "4821" }, tier: "gold", why: "phone ends 4821" }],
  tags: [{ _id: T1, name: "Honeymoon", color: "rose", customers: 3, why: "tag" }],
  records: [{ kind: "booking", key: "b1", label: "CONF-2026-ABC123", customerId: "cust_kenji", customerName: "Kenji Sato", archived: false, why: "booking CONF-2026-ABC123" }],
};

let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  sessionStorage.clear();
  Object.assign(state, { lens: ownerLens(), lensError: false, tags: [tag(T1, "Honeymoon"), tag(T2, "Sea view")], suggest: suggestions, suggestArgs: [], listArgs: [], valueArgs: [], list: { page: [row("cust_1", "Nicha Sutham")], isDone: true, continueCursor: "" } });
  state.push.mockReset();
  state.replace.mockReset();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const render = (props: Record<string, unknown> = {}) => act(async () => root.render(createElement(CustomersDirectory, { archived: false, ...props })));
const input = () => document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
const type = async (value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
};
const key = (name: string) => act(async () => { input().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })); });
const options = () => [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);

describe("Bangkok midnight on an open tab", () => {
  const EVENING = Date.parse("2026-12-23T23:58:30+07:00");
  /** What is on screen of yesterday's people: the list below, and the suggestions of an open search. */
  const names = () => ["Nicha Sutham", "Emma Clarke"].filter((name) => document.body.textContent?.includes(name));
  const onDay = (day: string, value: unknown) => (args: { today?: string; seenOn?: string }) => (args.today ?? args.seenOn) === day ? value : undefined;
  beforeEach(() => {
    vi.setSystemTime(EVENING);
    Object.assign(state, { list: onDay("2026-12-23", state.list), suggest: onDay("2026-12-23", suggestions) });
  });
  const open = async () => { await render(); await type("em"); expect(names()).toEqual(["Nicha Sutham", "Emma Clarke"]); };

  it("asks again for the new day and takes the old names away at once, before the new answer is there", async () => {
    await open();
    await act(async () => { await vi.advanceTimersByTimeAsync(80_000); });
    expect(names()).toEqual(["Nicha Sutham", "Emma Clarke"]);
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    expect(state.suggestArgs.at(-1)).toEqual({ query: "em", seenOn: "2026-12-24" });
    expect(state.listArgs.at(-1)).toMatchObject({ query: "em", today: "2026-12-24" });
    expect(names()).toEqual([]);
  });

  it.each([["focus", () => window], ["visibilitychange", () => document], ["pageshow", () => window], ["online", () => window]] as const)("does the same on coming back (%s) to a tab whose timers slept", async (name, target) => {
    await open();
    // The computer slept through midnight: the clock moved on, no timer ran.
    vi.setSystemTime(EVENING + 8 * 3_600_000);
    expect(names()).not.toEqual([]);
    await act(async () => { target().dispatchEvent(new Event(name)); });
    expect(state.suggestArgs.at(-1)).toMatchObject({ seenOn: "2026-12-24" });
    expect(names()).toEqual([]);
  });
});

describe("Customers search box", () => {
  it("is a combobox whose grouped suggestions say why each matched, picked with the arrow keys and Enter", async () => {
    await render();
    expect(input().getAttribute("aria-expanded")).toBe("false");
    expect(input().placeholder).toBe("Search customers");
    await type("4821");
    expect(state.suggestArgs.at(-1)).toEqual({ query: "4821", seenOn: resortTodayIso() });
    expect(input().getAttribute("aria-expanded")).toBe("true");
    const listbox = document.getElementById(input().getAttribute("aria-controls")!)!;
    expect(listbox.getAttribute("role")).toBe("listbox");
    expect([...listbox.querySelectorAll('[role="group"]')].map((group) => document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent)).toEqual(["Customers", "Filter by tag", "Bookings & bills"]);
    expect(options().map((option) => option.textContent)).toEqual([
      "ECEmma ClarkeGoldphone ends 4821 · Phone ending 4821", "Honeymoon3 customers", "CONF-2026-ABC123Kenji Sato · booking CONF-2026-ABC123", "Show all results in the list",
    ]);
    // The list below still searches as staff type.
    expect(state.listArgs.at(-1)).toMatchObject({ query: "4821" });
    await key("ArrowDown");
    expect(input().getAttribute("aria-activedescendant")).toBe(options()[0].id);
    expect(options()[0].getAttribute("aria-selected")).toBe("true");
    await key("ArrowUp");
    expect(input().getAttribute("aria-activedescendant")).toBe(options()[3].id);
    // Down from the last wraps to the first.
    await key("ArrowDown");
    await key("Enter");
    expect(state.push).toHaveBeenCalledWith("/admin/customers/cust_emma");
    // The profile's way back is this list.
    expect(JSON.parse(sessionStorage.getItem("admin:customers:origin")!)).toMatchObject({ href: "/admin/customers", label: "Customers · search results", row: "cust_emma" });
    expect(input().getAttribute("aria-expanded")).toBe("false");
  });

  it("opens a booking's customer, filters by a picked tag, and Enter with nothing picked keeps the list", async () => {
    await render();
    await type("conf");
    await act(async () => options()[2].click());
    expect(state.push).toHaveBeenCalledWith("/admin/customers/cust_kenji");
    await type("#hon");
    await act(async () => options()[1].click());
    expect(state.replace).toHaveBeenCalledWith(`/admin/customers?tags=${T1}`);
    expect(input().value).toBe("");
    await type("emma");
    await key("Enter");
    expect(input().getAttribute("aria-expanded")).toBe("false");
    expect(state.push).toHaveBeenCalledTimes(1);
    await type("emma ");
    await key("Escape");
    expect(input().getAttribute("aria-expanded")).toBe("false");
  });

  it("focuses with / from the page, but not while typing in another field", async () => {
    await render();
    expect(document.activeElement).not.toBe(input());
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true })); });
    expect(document.activeElement).toBe(input());
    const other = document.body.appendChild(document.createElement("textarea"));
    other.focus();
    await act(async () => { other.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true })); });
    expect(document.activeElement).toBe(other);
  });

  it("clears the highlight when new suggestions arrive, so Enter can't open a customer that moved into its place", async () => {
    await render();
    await type("4821");
    await key("ArrowDown");
    expect(input().getAttribute("aria-activedescendant")).toBe(options()[0].id);
    // A live update puts another customer first.
    state.suggest = { ...suggestions, customers: [{ ...suggestions.customers[0], _id: "cust_other", name: "Other Guest" }, ...suggestions.customers] };
    await render();
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
    expect(options().some((option) => option.getAttribute("aria-selected") === "true")).toBe(false);
    await key("Enter");
    expect(state.push).not.toHaveBeenCalled();
  });

  it("offers only direct matches when the list has no customer matches", async () => {
    state.suggest = { ...suggestions, customers: [] };
    await render();
    await type("CONF-2026-ABC123");
    expect(options()).toHaveLength(2);
    await key("ArrowUp");
    await key("Enter");
    expect(state.push).toHaveBeenCalledWith("/admin/customers/cust_kenji");
  });

  it("keeps the listbox to options and groups: Show all is an option of its own", async () => {
    await render();
    await type("4821");
    const listbox = document.getElementById(input().getAttribute("aria-controls")!)!;
    expect([...listbox.children].map((child) => child.getAttribute("role"))).toEqual(["group", "group", "group", "option"]);
    expect(listbox.lastElementChild?.textContent).toBe("Show all results in the list");
  });

  it("keeps the list inert until the suggestions are in, so rows don't move under a click", async () => {
    state.suggest = undefined;
    await render();
    await type("emma");
    const list = document.querySelector('[aria-label="Customer list"]')!;
    expect(list.hasAttribute("inert")).toBe(true);
    state.suggest = { customers: [], tags: [], records: [] };
    await render();
    expect(document.querySelector('[aria-label="Customer list"]')!.hasAttribute("inert")).toBe(false);
    // No suggestions: nothing opens over or above the list.
    expect(input().getAttribute("aria-expanded")).toBe("false");
  });
});

describe("Customers filters", () => {
  it("sends the URL's filters to the server, shows each as a removable pill, and Clear all keeps the view", async () => {
    await render({ view: "lapsed", filters: { tags: [T1, T2], tagMode: "all", tiers: ["gold"], unpaid: true, birthday: true, consent: ["email"] } });
    expect(state.valueArgs.at(-1)).toMatchObject({ view: "lapsed", filters: { tags: [T1, T2], tagMode: "all", tiers: ["gold"], unpaid: true, birthdayMonth: Number(TODAY.slice(5, 7)), consent: ["email"] } });
    const pills = [...document.querySelectorAll('ul[aria-label="Active filters"] li')].map((li) => li.textContent?.trim()).filter(Boolean);
    expect(pills).toEqual(["All of: Honeymoon", "All of: Sea view", "Tier: Gold", "Has unpaid", `Birthday in ${monthNameLong(Number(TODAY.slice(5, 7)), "en-GB")}`, "Email opt-in", "Clear all"]);
    await act(async () => button("Remove filter All of: Sea view")!.click());
    expect(state.replace).toHaveBeenLastCalledWith(`/admin/customers?view=lapsed&tags=${T1}&tier=gold&unpaid=1&birthday=1&consent=email`);
    await act(async () => button("Clear all")!.click());
    expect(state.replace).toHaveBeenLastCalledWith("/admin/customers?view=lapsed");
    // Switching lists keeps the filters; To chase is its own queue.
    const views = [...document.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Customer views"] a')];
    expect(views.find((a) => a.textContent === "In house")?.getAttribute("href")).toBe(`/admin/customers?view=inHouse&tags=${T1},${T2}&match=all&tier=gold&unpaid=1&birthday=1&consent=email`);
    expect(views.find((a) => a.textContent === "To chase")?.getAttribute("href")).toBe("/admin/customers?view=chase");
  });

  it("toggles filters from the Tier and More menus, offering only what the lens allows", async () => {
    state.lens = ownerLens({ money: false, consent: false });
    await render();
    const trigger = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Filters"] button')].find((b) => b.textContent?.startsWith(label))!;
    await act(async () => trigger("Tier").click());
    const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')];
    expect(items().map((el) => el.textContent)).toEqual(["Platinum", "Gold", "Silver", "Bronze", "No tier"]);
    await act(async () => items()[1].click());
    expect(state.replace).toHaveBeenLastCalledWith("/admin/customers?tier=gold");
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    await act(async () => trigger("More").click());
    const month = Number(TODAY.slice(5, 7));
    const [thisMonth, nextMonth] = [month, month % 12 + 1].map((value) => `Birthday in ${monthNameLong(value, "en-GB")}`);
    expect(items().map((el) => el.textContent)).toEqual([thisMonth, nextMonth]);
    await act(async () => items()[1].click());
    expect(state.replace).toHaveBeenLastCalledWith("/admin/customers?birthday=next");
  });

  it("swaps one birthday month for the other: the list is read for one month", async () => {
    await render({ filters: { birthday: "next" } });
    expect(state.valueArgs.concat(state.listArgs).at(-1)).toMatchObject({ filters: { birthdayMonth: Number(TODAY.slice(5, 7)) % 12 + 1 } });
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Filters"] button')].find((b) => b.textContent?.startsWith("More"))!.click());
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].filter((el) => el.textContent?.startsWith("Birthday"));
    expect(items.map((el) => el.getAttribute("aria-checked"))).toEqual(["false", "true"]);
    await act(async () => items[0].click());
    expect(state.replace).toHaveBeenLastCalledWith("/admin/customers?birthday=1");
  });

  it("cleans filters the lens forbids out of the URL instead of asking the server for them, and waits for the lens first", async () => {
    state.lens = undefined;
    await render({ filters: { unpaid: true, tiers: ["silver"] } });
    expect(state.listArgs).toEqual([]);
    expect(state.replace).not.toHaveBeenCalled();
    state.lens = ownerLens({ money: false });
    await render({ filters: { unpaid: true, tiers: ["silver"] } });
    expect(state.replace).toHaveBeenCalledWith("/admin/customers?tier=silver", { onlyWhileOn: "/admin/customers" });
    expect(state.listArgs.at(-1)).toMatchObject({ filters: { tiers: ["silver"] } });
    expect(JSON.stringify(state.listArgs)).not.toContain("unpaid");
  });

  it("drops a tag that is no longer on the active list once the list has loaded, sending no tags before then", async () => {
    state.tags = undefined;
    await render({ filters: { tags: [T1, "k17deletedtagdeletedtag00"] } });
    expect(state.listArgs).toEqual([]);
    expect(state.replace).not.toHaveBeenCalled();
    state.tags = [tag(T1, "Honeymoon"), tag(T2, "Sea view")];
    await render({ filters: { tags: [T1, "k17deletedtagdeletedtag00"] } });
    expect(state.replace).toHaveBeenCalledWith(`/admin/customers?tags=${T1}`, { onlyWhileOn: "/admin/customers" });
    expect(JSON.stringify(state.listArgs)).not.toContain("k17deletedtag");
  });

  it("says when a page stopped at its read ceiling, when a search checked only its first hits, and how to clear an empty result", async () => {
    state.list = { page: [row("cust_1", "Nicha Sutham")], isDone: false, continueCursor: "c2", capped: true, searchLimited: false };
    await render({ filters: { birthday: true } });
    expect(document.body.textContent).toContain("Showing the first matches. Narrow the filters to see the rest");
    expect(document.body.textContent).toContain("All customers · Newest first");
    state.list = { page: [], isDone: true, continueCursor: "", capped: false, searchLimited: true };
    await type("somchai");
    expect(document.body.textContent).toContain("Checked the first 50 matches for this search against the filters.");
    expect(document.body.textContent).toContain("No customers match “somchai” and these filters.");
    await act(async () => button("Clear filters")!.click());
    expect(state.replace).toHaveBeenLastCalledWith("/admin/customers");
  });

  it("says once, in the list, when a capped page found nothing yet", async () => {
    state.list = { page: [], isDone: false, continueCursor: "c2", capped: true, searchLimited: false };
    await render({ filters: { birthday: true } });
    expect(document.body.textContent).toContain("Checked the first 300 customers — none matched yet. Next page continues.");
    expect(document.body.textContent).not.toContain("Showing the first matches");
    expect(document.body.textContent).not.toContain("No matches on this page");
  });

  it("suggests a phone ending when a phone search finds no one", async () => {
    state.list = { page: [], isDone: true, continueCursor: "" };
    state.suggest = { customers: [], tags: [], records: [] };
    await render();
    await type("0812");
    expect(document.body.textContent).toContain("No customers match “0812”. Try the full phone number, or its last 4 to 6 digits.");
  });

  it("lists a tag filter on All most recently tagged first, and leaves the Sort menu for when it can apply", async () => {
    await render({ filters: { tags: [T1] } });
    expect(document.body.textContent).toContain("Most recently tagged first");
    const sort = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.startsWith("Sort:"))!;
    expect(sort.disabled).toBe(true);
  });
});

describe("Filter URL state", () => {
  it("keeps known values, drops unknown ones, and writes them back in a fixed order", () => {
    const parsed = parseUrlFilters({ tags: `${T2},${T1},${T2},NOT AN ID`, match: "all", tier: "silver,diamond,gold", unpaid: "1", birthday: "yes", consent: ["whatsapp", "fax,email"] });
    expect(parsed).toEqual({ tags: [T2, T1], tagMode: "all", tiers: ["gold", "silver"], unpaid: true, consent: ["email", "whatsapp"] });
    expect(filterSearch(parsed)).toBe(`tags=${T2},${T1}&match=all&tier=gold,silver&unpaid=1&consent=email,whatsapp`);
    expect(parseUrlFilters(Object.fromEntries(new URLSearchParams(filterSearch(parsed))))).toEqual(parsed);
    // "Has all" means nothing with one tag.
    expect(parseUrlFilters({ tags: T1, match: "all" })).toEqual({ tags: [T1] });
    expect(parseUrlFilters({ view: "lapsed", sort: "spend" })).toEqual({});
    expect(withFilters("/admin/customers?view=archived", { birthday: true })).toBe("/admin/customers?view=archived&birthday=1");
  });

  it("names this month's and next month's birthdays, over New Year too, and keeps an old link as this month", () => {
    expect(parseUrlFilters({ birthday: "1" })).toEqual({ birthday: true });
    expect(parseUrlFilters({ birthday: "next" })).toEqual({ birthday: "next" });
    expect(filterSearch({ birthday: "next" })).toBe("birthday=next");
    expect(serverFilters({ birthday: true }, "2026-12-31")).toEqual({ birthdayMonth: 12 });
    expect(serverFilters({ birthday: "next" }, "2026-12-31")).toEqual({ birthdayMonth: 1 });
    expect(filterPills({ birthday: true }, new Map(), "2026-12-31").map((pill) => pill.label)).toEqual(["Birthday in December"]);
    expect(filterPills({ birthday: "next" }, new Map(), "2026-12-31").map((pill) => pill.label)).toEqual(["Birthday in January"]);
    expect(allowedFilters(null, { birthday: "next" })).toEqual({ birthday: "next" });
  });

  it("asks the server for this month's birthdays, and cleans by the same lens rule as the server", () => {
    expect(serverFilters({ birthday: true }, "2026-12-20")).toEqual({ birthdayMonth: 12 });
    expect(serverFilters({}, "2026-12-20")).toBeUndefined();
    const all = { tags: [T1, T2], tagMode: "all" as const, tiers: ["gold" as const], unpaid: true as const, birthday: true as const, consent: ["email" as const] };
    expect(allowedFilters(ownerLens(), all)).toEqual(all);
    expect(allowedFilters(ownerLens({ money: false, tagsView: false, consent: false }), all)).toEqual({ tiers: ["gold"], birthday: true });
    expect(allowedFilters(null, all)).toEqual({ tiers: ["gold"], birthday: true });
    expect(allowedFilters(ownerLens(), all, new Set([T1]))).toEqual({ ...all, tags: [T1], tagMode: undefined });
    expect(filterPills({ tags: [T1] }, new Map(), "2026-12-20").map((pill) => pill.label)).toEqual(["Tag: Tag"]);
  });

  it("validates the route search: every filter is kept in the URL, unknown values dropped", async () => {
    vi.resetModules();
    vi.doMock("@tanstack/react-router", () => ({ createFileRoute: () => (options: Record<string, unknown>) => ({ options }) }));
    const { Route } = await import("@/start-app/routes/admin.customers.index");
    const validate = (Route as unknown as { options: { validateSearch: (search: Record<string, unknown>) => Record<string, unknown> } }).options.validateSearch;
    expect(validate({ view: "inHouse", tags: `${T1},${T2}`, match: "all", tier: "gold,bogus", unpaid: "1", birthday: "1", consent: "email", sort: "weird" })).toMatchObject({
      view: "inHouse", sort: undefined, tags: `${T1},${T2}`, match: "all", tier: "gold", unpaid: "1", birthday: "1", consent: "email",
    });
    expect(validate({ tags: "?", tier: "x", unpaid: "true", consent: "fax" })).toMatchObject({ tags: undefined, tier: undefined, unpaid: undefined, consent: undefined });
    vi.doUnmock("@tanstack/react-router");
  });
});

describe("Checkout customer cards", () => {
  it("shows a masked contact when the search masked it, and the phone and email otherwise", async () => {
    expect(customerContactText({ phone: undefined, email: undefined, contact: { kind: "phone", last4: "4821" } })).toBe("Phone ending 4821");
    expect(customerContactText({ phone: "081 234 4821", email: "emma@example.com" })).toBe("081 234 4821 · emma@example.com");
    expect(customerContactText({ phone: undefined, email: "emma@example.com" }, "")).toBe("emma@example.com");
    expect(customerContactText({ phone: undefined, email: undefined })).toBe("No contact details");
    await act(async () => root.render(createElement(CustomerLabel, { customer: { name: "Emma Clarke", phone: undefined, email: undefined, contact: { kind: "phone", last4: "4821" } } })));
    expect(document.body.textContent).toBe("Emma ClarkePhone ending 4821");
  });
});
