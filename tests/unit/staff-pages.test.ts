import { afterAll, describe, expect, it, vi } from "vitest";
import { RESORT_BRANCH_KEY } from "convex/shared/resortBranch";
import { staffCapabilities, type StaffRole } from "convex/shared/staffTypes";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { adminNavFor, adminNoAccess, adminPageAllowed, adminTillOnly } from "@/components/admin/admin-access";
import { ADMIN_NAV } from "@/components/admin/admin-routes";
import { GUIDES } from "convex/shared/guides";
import type { Guide } from "convex/shared/guides/types";
import { STAFF_PAGES } from "convex/shared/staffPages";
import { MENU_PAGES, opensPage } from "../../convex/concierge/staffTasks/tools";

/*
 * Every role and grant mix against every page and settings tab: what the page guard, the menu and Ask AI answer.
 * staff-pages.answers.txt was written by the two rules this replaced (the menu's and Ask AI's), so a changed line
 * is a change in who sees what. Change it only on purpose: delete the file and run this again.
 */

// Written out here, not read from the list under test.
const MENU = [
  "today", "chats", "hotel", "hotel/stay-addons", "staff/calendar", "staff/roster", "staff/staff", "staff/services",
  "staff/addons", "staff/packages", "staff/pay", "checkout", "transfers", "customers", "stock/balances", "stock/counts", "stock/activity",
  "stock/valuation", "stock/products", "stock/purchasing", "stock/expansion", "questions", "properties", "leads",
  "marketing/dashboard", "marketing/profitability", "marketing/campaigns", "marketing/links", "marketing/coupons",
  "marketing/affiliates", "settings", "settings?tab=bookingRules", "settings?tab=checkoutRules",
  "settings?tab=guestPayments", "settings?tab=website", "settings?tab=ai", "settings?tab=notifications",
  "settings?tab=channels", "settings?tab=team", "settings?tab=branches",
].map((path) => `/admin/${path}`);
const OTHER = [
  "ask-ai", "staff", "staff/profile/x", "staff/unknown", "stock", "hotel/stay-addons/to-prepare", "customers/x",
  "customers/settings", "customers/tags", "customers/tags/x", "marketing", "marketing/coupons/x",
  "properties/x", "receipt/x", "settings?tab=admins", "settings?tab=nothing", "how-to", "nothing", "marketing/access", "cash-count",
].map((path) => `/admin/${path}`);

// Visit team: a list without `money`. Limited: a manager whose list lacks `openAll`.
const PEOPLE: [string, StaffRole, CustomerPermission[]?][] = [
  ["owner", "owner"], ["manager", "manager"], ["limited", "manager", ["book", "money"]], ["cashier", "cashier"],
  ["listed", "cashier", ["book", "money"]], ["visit", "cashier", ["book"]], ["nobody", null],
];
const BOOLS = [false, true];
const bits = (paths: readonly string[], open: (href: string) => boolean) => paths.map((href) => (open(href) ? "1" : "0")).join("");

function answers() {
  const lines: string[] = [];
  for (const pay of BOOLS) {
    vi.stubEnv("STAFF_PAY_ENABLED", pay ? "true" : "");
    for (const [name, role, list] of PEOPLE) for (const scope of BOOLS) for (const marketing of BOOLS) for (const stock of BOOLS) for (const customerPages of BOOLS) {
      const actor = { role, capabilities: staffCapabilities(role, list), companyScope: scope };
      const capabilities = { ...actor.capabilities, marketing, ...(stock ? { stock } : {}), staffPay: pay && actor.capabilities.manageTeam, marketingSpend: actor.capabilities.manageTeam };
      const who = `${name}${scope ? " company" : ""}${marketing ? " marketing" : ""}${stock ? " stock" : ""}${customerPages ? " pages" : ""}${pay ? " pay" : ""}`;
      const guard = bits([...MENU, ...OTHER], (href) => {
        const url = new URL(href, "http://admin.local");
        return adminPageAllowed(url.pathname, url.searchParams.get("tab"), capabilities, scope, customerPages);
      });
      const menus = BOOLS.map((resort) => {
        const access = { role, capabilities, companyScope: scope, customerPages, customerSetup: customerPages, branches: [{ key: resort ? RESORT_BRANCH_KEY : "other", state: "active" }] } as unknown as Parameters<typeof adminNoAccess>[0];
        const links = new Set<string>(adminNavFor(access).flatMap((item) => (item.children ?? [item]).map(({ href }) => href)));
        return `${bits([...MENU, "/admin/ask-ai", "/admin/customers/settings"], (href) => links.has(href))}${adminNoAccess(access) ? " none" : ""}${adminTillOnly(access) ? " till" : ""}`;
      });
      lines.push(`${who}: guard ${guard} menu ${menus[0]} resort ${menus[1]} ai ${bits(MENU, (href) => opensPage(actor, href))}`);
    }
  }
  return lines.join("\n") + "\n";
}

afterAll(() => vi.unstubAllEnvs());

describe("who opens which staff page", () => {
  it("answers the same for every role, grant mix, page and tab", async () => {
    await expect(answers()).toMatchFileSnapshot("./staff-pages.answers.txt");
  });

  it("opens Valuation and Profitability only to those who read costs and campaign spend, whatever else they hold", () => {
    const open = (path: string, more: Record<string, boolean>) => (["manager", "cashier"] as const).map((role) =>
      adminPageAllowed(path, null, { ...staffCapabilities(role), marketing: false, ...more }));
    expect(open("/admin/stock/valuation", { stock: true })).toEqual([false, false]);
    expect(open("/admin/stock/valuation", { stock: true, stockCosts: true })).toEqual([true, true]);
    expect(open("/admin/marketing/profitability", { marketing: true })).toEqual([false, false]);
    expect(open("/admin/marketing/profitability", { marketing: true, marketingSpend: true })).toEqual([true, true]);
  });

  it("keeps the menu's order, labels, search words and icons", async () => {
    const menu = ADMIN_NAV.map(({ icon, children, ...item }) => ({ ...item, icon: icon.displayName, ...(children ? { children } : {}) }));
    await expect(JSON.stringify(menu, null, 1) + "\n").toMatchFileSnapshot("./staff-pages.menu.json");
  });

  // Marketing's Access is reached from inside Marketing, the end-of-day count from the till and Today.
  it("lists every page of the menu, and no other but those two", () => {
    const elsewhere = ["/admin/marketing/access", "/admin/cash-count"];
    const menu = ADMIN_NAV.flatMap((item) => (item.children ?? [item]).map(({ href }) => href as string));
    expect(STAFF_PAGES.map(({ href }) => href).filter((href) => !elsewhere.includes(href))).toEqual(menu);
    // The answers above ask about every page on the list, so a new page's right shows up there.
    const asked = new Set([...MENU, ...OTHER]);
    expect(STAFF_PAGES.map(({ href }) => href).filter((href) => !asked.has(href))).toEqual([]);
  });

  it("leaves addresses outside the staff app alone", () => {
    for (const path of ["/account/settings", "/partners/customers", "/partners/settings", "/admin", "/"]) {
      expect(adminPageAllowed(path, null, { ...staffCapabilities("cashier"), marketing: false }), path).toBe(true);
    }
  });

  // Ask AI offers a guide only when its page is on the list.
  it("lists the page of every guide", () => {
    const listed = STAFF_PAGES.map(({ href }) => href as string);
    for (const { id, page } of Object.values<Guide>(GUIDES)) expect(listed, id).toContain(page.href);
  });

  it("keeps the words Ask AI picks a page with", async () => {
    await expect(JSON.stringify(MENU_PAGES, null, 1) + "\n").toMatchFileSnapshot("./staff-pages.ai.json");
  });
});
