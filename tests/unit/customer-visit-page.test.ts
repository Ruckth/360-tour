// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { CARD_IDS, VISIT_CARDS } from "convex/shared/visitActivities";
import { DEFAULT_CASHIER_RULES, staffCapabilities } from "convex/shared/staffTypes";
import type { StaffAccessView } from "@/components/admin/admin-access";
import type { VisitCardProps, VisitData } from "@/components/admin/customer-visit/types";

const state = vi.hoisted(() => ({ mine: [] as CustomerPermission[], role: "owner" as "owner" | "manager", queries: [] as string[], ahead: [] as string[], params: {} as Record<string, string>, search: {} as Record<string, unknown>, broken: true }));
vi.mock("convex/react", () => ({ useConvex: () => ({ prewarmQuery: ({ query }: { query: FunctionReference<"query"> }) => { state.ahead.push(getFunctionName(query)); }, watchQuery: (query: FunctionReference<"query">) => ({ localQueryResult: () => undefined, onUpdate: () => { state.ahead.push(getFunctionName(query)); return () => {}; } }) }), useQuery: (ref: FunctionReference<"query">) => { state.queries.push(getFunctionName(ref)); return getFunctionName(ref) === "visits/pageLink:erased" ? false : undefined; }, useQueries: (requests: Record<string, { query: FunctionReference<"query"> }>) => Object.fromEntries(Object.entries(requests).map(([name, { query }]) => { state.queries.push(getFunctionName(query)); return [name, state.mine]; })) }));
vi.mock("@/components/admin/customers/CustomerProfile", () => ({ CustomerProfile: ({ customerId, tab }: { customerId: string; tab?: string }) => createElement("p", null, `Today's profile ${customerId} ${tab ?? "default"}`) }));
vi.mock("@/platform/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => "/admin/customers/settings" }));
vi.mock("@/platform/link", () => ({ default: ({ children, ...props }: { children: ReactNode }) => createElement("a", props, children) }));
vi.mock("../../src/start-app/admin/AdminBoundaries", () => ({ StartAdminNotFound: () => createElement("p", null, "Page not found"), StartAdminViewError: () => null }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...await original<object>(),
  createFileRoute: () => (options: object) => ({ options, useParams: () => state.params, useSearch: () => state.search }),
}));
vi.mock("@/components/admin/customer-visit/massage/HistoryCard", () => ({ default: ({ visit }: VisitCardProps) => { if (state.broken) throw new Error("private words"); return createElement("p", null, `History ${visit.key}`); } }));
vi.mock("@/components/admin/customer-visit/massage/SessionsCard", () => ({ default: () => createElement("p", null, "Sessions") }));
// The Settings tabs save and ask before leaving, which this page test doesn't provide; their own browser spec covers them.
vi.mock("@/components/admin/customer-visit/settings/ActivitiesTab", () => ({ default: () => createElement("p", null, "Activities tab") }));
vi.mock("@/components/admin/customer-visit/settings/FormsTab", () => ({ default: () => createElement("p", null, "Forms tab") }));

const { StaffAccessProvider } = await import("@/components/admin/staff-access");
const { VisitCardSlot } = await import("@/components/admin/customer-visit/page/cards");
const { VISIT_PARTS } = await import("@/components/admin/customer-visit/page/parts");
const { parseVisitParams, parseVisitTab } = await import("@/components/admin/customer-visit/page/visit-url");
const { customerVisitPath, oldSectionTab } = await import("@/components/admin/customer-visit/page/visit-links");

let root: Root, host: HTMLElement;
beforeEach(() => {
  Object.assign(state, { mine: ["setup", "care", "money", "forms"], role: "owner", queries: [], ahead: [], params: {}, search: {}, broken: true });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); });
const draw = async (node: ReactNode) => {
  await act(async () => root.render(node));
  await vi.waitFor(async () => { await act(async () => {}); expect(host.textContent).not.toMatch(/^$|Loading/); }, { timeout: 10_000 }); // The first draw imports the page.
  return host.textContent;
};

const access = (on: boolean): StaffAccessView => ({
  email: "owner@example.com", role: "owner", companyScope: true, branches: [], pendingInvitation: null, marketingInvitation: null, marketingRole: null, cashierRules: DEFAULT_CASHIER_RULES,
  capabilities: { ...staffCapabilities("owner"), marketing: true }, ...(on ? { role: state.role, customerPermissions: state.mine, customerSwitches: { visit: true, health: false, tax: false } } : {}),
});
type RouteModule = { Route: { options: { component: () => ReactNode; validateSearch?: (search: Record<string, unknown>) => Record<string, unknown> } } };
const routes = {
  customer: () => import("@/start-app/routes/admin.customers.$id") as unknown as Promise<RouteModule>,
  visit: () => import("@/start-app/routes/admin.customers.visit.$key") as unknown as Promise<RouteModule>,
  settings: () => import("@/start-app/routes/admin.customers.settings") as unknown as Promise<RouteModule>,
};
async function open(name: keyof typeof routes, on: boolean, params: Record<string, string>, search: Record<string, unknown> = {}) {
  const { options } = (await routes[name]()).Route;
  Object.assign(state, { params, search: options.validateSearch?.(search) ?? {} });
  return await draw(createElement(StaffAccessProvider, { access: access(on) }, createElement(options.component)));
}

describe("the switch", () => {
  it("off: a customer opens today's profile and asks the server nothing new", async () => {
    expect(await open("customer", false, { id: "c1" })).toBe("Today's profile c1 default");
    expect(await open("customer", false, { id: "c1" }, { tab: "balances" })).toBe("Today's profile c1 balances");
    // The new page's own parameters change nothing.
    expect(await open("customer", false, { id: "c1" }, { tab: "money", visit: "a_k1", compare: "nums" })).toBe("Today's profile c1 default");
    expect(state.queries).toEqual([]);
  });

  it("off: the new addresses don't exist", async () => {
    expect(await open("visit", false, { key: "a_k1" })).toBe("Page not found");
    expect(await open("settings", false, {})).toBe("Page not found");
    expect(state.queries).toEqual([]);
  });

  it("on: someone without a list keeps today's profile", async () => {
    Object.assign(state, { mine: [], role: "manager" });
    expect(await open("customer", true, { id: "c1" }, { tab: "details" })).toBe("Today's profile c1 details");
    expect(await open("visit", true, { key: "a_k1" })).toBe("Page not found");
    expect(await open("settings", true, {})).toBe("Page not found");
    expect([...state.queries, ...state.ahead]).toEqual([]);
  });

  it("on: someone with a list gets the page, its tabs, and Settings with `setup`", async () => {
    expect(await open("customer", true, { id: "c1" }, { visit: "a_k1" })).toContain("Visit");
    // Asked for together with the page's code: the visit and what it shows first, and nothing that goes on record as opened.
    expect(state.ahead).toEqual(["visits/visit:open", "visits/care:current", "visits/warnings:list", "visits/visit:pastForms", "visits/visit:pastBookings", "pos/customers:customerLens"]);
    expect([...host.querySelectorAll("nav a")].map((link) => link.getAttribute("href"))).toEqual(["visit", "files", "money", "profile"].map((tab) => `/admin/customers/c1?tab=${tab}&visit=a_k1`));
    expect(await open("customer", true, { id: "c1" }, { tab: "details" })).toContain("Today's profile c1 details");
    expect(await open("visit", true, { key: "a_k1" })).not.toContain("Page not found");
    expect(await open("settings", true, {}, { tab: "forms" })).toContain("Customer settings");
    Object.assign(state, { mine: ["care"], role: "manager" });
    await open("customer", true, { id: "c1" }, { visit: "a_k1" });
    // A tab they can open nothing in is not there, and its address opens the visit.
    expect([...host.querySelectorAll("nav a")].map((link) => link.textContent)).toEqual(["Visit", "Profile"]);
    await open("customer", true, { id: "c1" }, { tab: "money" });
    expect(host.querySelector('nav a[aria-current="page"]')?.textContent).toBe("Visit");
    expect(await open("settings", true, {})).toBe("Page not found");
  });
});

describe("addresses", () => {
  it("opens old tabs where the same thing is now, and drops what it doesn't know", () => {
    expect(["visit", "files", "money", "profile", "transactions", "balances", "activity", "details", "junk", "constructor", 1].map(parseVisitTab))
      .toEqual(["visit", "files", "money", "profile", "money", "money", "profile", "profile", undefined, undefined, undefined]);
    expect(parseVisitParams({ visit: "b_k1_2026-11-10", compare: "nums", doc: "d1", other: "x" })).toEqual({ visit: "b_k1_2026-11-10", compare: "nums", doc: "d1" });
    expect(parseVisitParams({ visit: "k1", compare: "<b>", doc: ["d1"] })).toEqual({});
    expect(customerVisitPath("c1")).toBe("/admin/customers/c1");
    expect(["#chase", "#activity", "#consent", "#stays", "#value", "#packages", "#x", ""].map(oldSectionTab)).toEqual(["profile", "profile", "profile", "profile", "profile", "money", undefined, undefined]);
    expect(customerVisitPath("c1", { doc: "d1", tab: "money" })).toBe("/admin/customers/c1?tab=money&doc=d1");
  });
});

describe("cards", () => {
  const visit = { key: "a_k1" } as VisitData;
  const props = { visit, customerId: null, permissions: [] };

  it("load every card and every part of the page", async () => {
    const files = import.meta.glob<{ default: unknown }>("../../src/components/admin/customer-visit/{access,settings,forms,files,health,papers,steps,massage,stay,list,contact,views,money}/*.tsx");
    expect(new Set(Object.keys(files).map((path) => path.split("/").at(-2))).size).toBe(13);
    for (const [path, load] of Object.entries(files)) expect((await load()).default, path).toBeTypeOf("function");
    expect(Object.keys(VISIT_PARTS).length).toBe(8);
    state.broken = false;
    await draw(createElement("div", null, "Page", ...CARD_IDS.map((id) => createElement(VisitCardSlot, { key: id, card: { id }, ...props }))));
    expect(host.querySelectorAll('[role="alert"], [role="status"]').length).toBe(0);
    expect(host.textContent).toBe("PageHistory a_k1Sessions");
    // It loads the real code of every part, which a busy computer needs more than the usual 5 seconds for.
  }, 30_000);

  it("keep the page when one fails, say which, and try again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const page = (key: string) => createElement("div", null, "Page ", createElement(VisitCardSlot, { card: { id: "hist" }, ...props, visit: { ...visit, key } }), createElement(VisitCardSlot, { card: { id: "pack" }, ...props }));
    await draw(page("a_k1"));
    const alert = host.querySelector('[role="alert"]')!;
    expect(alert.textContent).toBe(`Couldn't show ${VISIT_CARDS.hist.label}.Try again`);
    expect(host.textContent).toContain("Sessions");
    expect(host.textContent).not.toContain("private words");
    state.broken = false;
    await act(async () => alert.querySelector("button")!.click());
    expect(host.textContent).toContain("History a_k1");
    // Another visit tries again by itself.
    state.broken = true;
    await draw(page("a_k2"));
    state.broken = false;
    await draw(page("a_k3"));
    expect(host.textContent).toContain("History a_k3");
  });
});
