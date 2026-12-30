import { describe, expect, it } from "vitest";
import { adminAccessRedirect, adminNavFor, adminNoAccess, adminPageAllowed, adminTabBarFor, adminTillOnly } from "@/components/admin/admin-access";
import { ADMIN_NAV, activeAdminSubLink, adminSectionRecovery, adminNavItem, adminRedirectPath, adminSettingsTab, adminStaffTabPath, searchAdminNav } from "@/components/admin/admin-routes";
import { PHUKET, KOH_SAMUI, staffAccessFor, type ShellRole } from "./admin-shell-convex";

const nav = (role: ShellRole, patch: Partial<ReturnType<typeof staffAccessFor>["capabilities"]> & { stock?: boolean } = {}) => {
  const access = staffAccessFor(role);
  return adminNavFor({ ...access, capabilities: { ...access.capabilities, ...patch } });
};
const hrefs = (items: ReturnType<typeof nav>) => items.map((item) => item.href);
const settingsLinks = (items: ReturnType<typeof nav>) => items.find((item) => item.href === "/admin/settings")?.children?.map((child) => child.label);

describe("navigation by staff role", () => {
  it("gives owners, and fixtures without access data, the whole navigation; Pay only while staff pay is on", () => {
    const pay = adminStaffTabPath("pay");
    const withoutPay = ADMIN_NAV.map((item) => item.children ? { ...item, children: item.children.filter((child) => child.href !== pay) } : item);
    expect(nav("owner")).toEqual(withoutPay);
    expect(adminNavFor(undefined)).toEqual(withoutPay);
    expect(nav("owner", { staffPay: true })).toEqual([...ADMIN_NAV]);
  });

  it("only lists resort desks for staff with resort access, regardless of branch order", () => {
    const limited = staffAccessFor("manager", "limited@example.com", [PHUKET]);
    const eligible = { ...limited, branches: [PHUKET, KOH_SAMUI] };
    for (const href of ["/admin/chats", "/admin/hotel"]) {
      expect(hrefs(adminNavFor(limited))).not.toContain(href);
      expect(hrefs(adminNavFor(eligible))).toContain(href);
    }
  });

  it("never gives a person without a role the owner's navigation", () => {
    expect(nav(null)).toEqual([]);
    expect(adminNoAccess(staffAccessFor(null))).toBe(true);
    // A marketing-only grant opens Marketing alone, and other pages send them there.
    const marketer = { ...staffAccessFor(null), capabilities: { ...staffAccessFor(null).capabilities, marketing: true } };
    expect(hrefs(adminNavFor(marketer))).toEqual(["/admin/marketing/dashboard"]);
    expect(adminNoAccess(marketer)).toBe(false);
    expect(adminAccessRedirect("/admin/chats", null, marketer)).toBe("/admin/marketing/dashboard");
    expect(adminAccessRedirect("/admin/marketing/coupons", null, marketer)).toBeNull();
  });

  it("refuses a desk role with no branch left, never an owner", () => {
    const branch = { id: "b1", key: "samui", name: "Koh Samui", slug: "koh-samui", state: "active" } as never;
    expect(adminNoAccess({ ...staffAccessFor("manager"), branches: [] })).toBe(true);
    expect(adminNoAccess({ ...staffAccessFor("manager"), branches: [branch] })).toBe(false);
    expect(adminNoAccess({ ...staffAccessFor("owner"), branches: [] })).toBe(false);
  });

  it("gives a cashier only Checkout and its Transfers list, in the sidebar, its search and the phone tab bar", () => {
    const items = nav("cashier");
    expect(hrefs(items)).toEqual(["/admin/checkout", "/admin/transfers"]);
    expect(searchAdminNav("settings", items)).toEqual([]);
    expect(searchAdminNav("receipt", items).map((item) => item.href)).toEqual(["/admin/checkout"]);
    expect(adminTabBarFor(items).map((item) => item.href)).toEqual(["/admin/checkout"]);
  });

  it("adds Marketing for a cashier who also has a Marketing grant", () => {
    expect(hrefs(nav("cashier", { marketing: true }))).toEqual(["/admin/checkout", "/admin/transfers", "/admin/marketing/dashboard"]);
  });

  it("opens Stock for a cashier with a branch stock grant", () => {
    const cashier = staffAccessFor("cashier");
    const granted = { ...cashier, capabilities: { ...cashier.capabilities, stock: true } };
    expect(hrefs(adminNavFor(granted))).toEqual(["/admin/checkout", "/admin/transfers", "/admin/stock/balances"]);
    expect(adminTillOnly(granted)).toBe(false);
    // On the phone it takes a free place in the tab bar.
    expect(adminTabBarFor(adminNavFor(granted)).map((item) => item.href)).toEqual(["/admin/checkout", "/admin/stock/balances"]);
    expect(adminAccessRedirect("/admin/stock/purchasing", null, granted)).toBeNull();
    expect(adminAccessRedirect("/admin/stock/balances", null, cashier)).toBe("/admin/checkout");
  });

  it("gives a manager every section except Team, Customers and Ask AI, Stock only with a stock role and Marketing only with a Marketing grant", () => {
    expect(hrefs(nav("manager")).filter((href) => href.startsWith("/admin/stock"))).toEqual([]);
    const items = nav("manager", { stock: true });
    expect(hrefs(items)).toEqual(ADMIN_NAV.map((item) => item.href).filter((href) => !href.startsWith("/admin/marketing") && href !== "/admin/customers" && href !== "/admin/ask-ai"));
    expect(settingsLinks(items)).toEqual(["Business", "Booking rules", "Checkout rules", "AI assistant", "Notifications", "Channels"]);
    expect(settingsLinks(nav("owner"))).toContain("Team");
    expect(searchAdminNav("cashier", items)).toEqual([]);
    expect(hrefs(nav("manager", { marketing: true }))).toContain("/admin/marketing/dashboard");
    expect(adminTabBarFor(items).map((item) => item.href)).toEqual(["/admin/chats", "/admin/hotel", "/admin/staff/calendar", "/admin/checkout"]);
  });
});

describe("Transfers, for staff with Checkout (W1a, WIRE-1a)", () => {
  const owner = staffAccessFor("owner");
  const manager = staffAccessFor("manager");
  const cashier = staffAccessFor("cashier");
  const marketer = { ...staffAccessFor(null), capabilities: { ...staffAccessFor(null).capabilities, marketing: true } };

  it("lists the link only for staff with the checkout capability", () => {
    for (const access of [owner, manager, cashier]) expect(hrefs(adminNavFor(access))).toContain("/admin/transfers");
    expect(hrefs(adminNavFor(marketer))).not.toContain("/admin/transfers");
    // Owners see everything; any other role without checkout loses the link.
    expect(hrefs(nav("manager", { checkout: false }))).not.toContain("/admin/transfers");
    expect(hrefs(nav("manager", { checkout: false }))).toContain("/admin/today");
    expect(hrefs(nav("manager"))).toEqual(expect.arrayContaining(["/admin/checkout", "/admin/transfers"]));
  });

  it("opens the page by address only for them, and no longer sends it to Chats", () => {
    expect(adminRedirectPath("/admin/transfers")).toBeNull();
    expect(adminNavItem("/admin/transfers")?.label).toBe("Guest transfers");
    expect(adminPageAllowed("/admin/transfers", null, manager.capabilities)).toBe(true);
    expect(adminPageAllowed("/admin/transfers", null, { ...manager.capabilities, checkout: false })).toBe(false);
    expect(adminAccessRedirect("/admin/transfers", null, cashier)).toBeNull();
    expect(adminAccessRedirect("/admin/transfers", null, marketer)).toBe("/admin/marketing/dashboard");
  });

  it("keeps a cashier's till-only screen: Transfers comes with Checkout", () => {
    expect(adminTillOnly(cashier)).toBe(true);
    expect(adminTillOnly({ ...cashier, capabilities: { ...cashier.capabilities, marketing: true } })).toBe(false);
  });

  it("keeps Guest payments and Website, like Team and Branches, for owners", () => {
    expect(settingsLinks(nav("owner"))).toEqual(expect.arrayContaining(["Guest payments", "Website"]));
    for (const tab of ["guestPayments", "website"]) {
      expect(adminPageAllowed("/admin/settings", tab, owner.capabilities)).toBe(true);
      expect(adminPageAllowed("/admin/settings", tab, manager.capabilities)).toBe(false);
      expect(adminAccessRedirect("/admin/settings", tab, manager)).toBe("/admin/settings");
    }
  });
});

describe("the till-only shell", () => {
  it("is for cashiers whose only section is Checkout", () => {
    expect(adminTillOnly(staffAccessFor("cashier"))).toBe(true);
    const marketing = staffAccessFor("cashier");
    expect(adminTillOnly({ ...marketing, capabilities: { ...marketing.capabilities, marketing: true } })).toBe(false);
    for (const role of ["owner", "manager", null] as const) expect(adminTillOnly(staffAccessFor(role))).toBe(false);
    expect(adminTillOnly(undefined)).toBe(false);
  });
});

describe("redirects by staff role", () => {
  const cashier = staffAccessFor("cashier");
  const manager = staffAccessFor("manager");

  it.each(["/admin/chats", "/admin/hotel", "/admin/hotel/stay-addons", "/admin/staff/calendar", "/admin/settings", "/admin/marketing/dashboard", "/admin/properties/abc"])(
    "sends a cashier from %s to checkout",
    (path) => expect(adminAccessRedirect(path, null, cashier)).toBe("/admin/checkout"),
  );

  it("opens the till for a cashier on /admin, and lands a manager on Today (D01)", () => {
    const landing = adminRedirectPath("/admin")!;
    expect(landing).toBe("/admin/today");
    expect(adminAccessRedirect(landing, null, cashier)).toBe("/admin/checkout");
    expect(adminAccessRedirect(landing, null, manager)).toBeNull();
  });

  it("keeps a cashier on checkout and its receipts", () => {
    expect(adminAccessRedirect("/admin/checkout", null, cashier)).toBeNull();
    expect(adminAccessRedirect("/admin/receipt/abc123", null, cashier)).toBeNull();
  });

  it("sends a manager from Team, under its old and new address, to Settings", () => {
    expect(adminAccessRedirect("/admin/settings", "team", manager)).toBe("/admin/settings");
    expect(adminAccessRedirect("/admin/settings", "admins", manager)).toBe("/admin/settings");
    expect(adminAccessRedirect("/admin/settings", "email", manager)).toBeNull();
    expect(adminAccessRedirect("/admin/chats", null, manager)).toBeNull();
    // Without a Marketing grant the Marketing gate explains itself.
    expect(adminAccessRedirect("/admin/marketing/coupons", null, manager)).toBeNull();
  });

  it("never redirects owners, nor a person without a role who has nowhere to go", () => {
    for (const role of ["owner", null] as const) {
      expect(adminAccessRedirect("/admin/settings", "team", staffAccessFor(role))).toBeNull();
      expect(adminAccessRedirect("/admin/chats", null, staffAccessFor(role))).toBeNull();
    }
  });

  it("decides each page from the capabilities alone", () => {
    expect(adminPageAllowed("/admin/settings", "team", manager.capabilities)).toBe(false);
    expect(adminPageAllowed("/admin/settings", null, manager.capabilities)).toBe(true);
    expect(adminPageAllowed("/admin/receipt/x", null, cashier.capabilities)).toBe(true);
  });

  it("opens Customers only with the customers capability and company scope", () => {
    const owner = staffAccessFor("owner");
    for (const path of ["/admin/customers", "/admin/customers/k57abc"]) {
      expect(adminPageAllowed(path, null, owner.capabilities, true)).toBe(true);
      expect(adminPageAllowed(path, null, { ...owner.capabilities, customers: false }, true)).toBe(false);
      // Managers hold the capability but are branch-scoped until customers carry a branch.
      expect(adminPageAllowed(path, null, manager.capabilities, manager.companyScope)).toBe(false);
      expect(adminPageAllowed(path, null, cashier.capabilities, cashier.companyScope)).toBe(false);
      expect(adminRedirectPath(path)).toBeNull();
      expect(adminAccessRedirect(path, null, manager)).toBe("/admin/today");
      expect(adminAccessRedirect(path, null, cashier)).toBe("/admin/checkout");
      expect(adminAccessRedirect(path, null, owner)).toBeNull();
    }
    expect(hrefs(nav("owner"))).toContain("/admin/customers");
    expect(hrefs(nav("manager"))).not.toContain("/admin/customers");
    expect(hrefs(nav("cashier"))).not.toContain("/admin/customers");
    expect(hrefs(adminNavFor({ ...manager, companyScope: true }))).toContain("/admin/customers");
  });
});

describe("Settings › Team address", () => {
  it("opens Team from ?tab=team and the old ?tab=admins", () => {
    expect(adminSettingsTab("team")).toBe("team");
    expect(adminSettingsTab("admins")).toBe("team");
    expect(adminSettingsTab(null)).toBe("business");
    expect(adminSettingsTab("nope")).toBe("business");
    const settings = adminNavItem("/admin/settings")!;
    expect(activeAdminSubLink(settings, "/admin/settings", "admins")).toBe("/admin/settings?tab=team");
  });
});

describe("stale admin bookmark recovery (N06)", () => {
  it("offers the Staff bookings pages a manager may open for an unknown staff sub-page", () => {
    const recovery = adminSectionRecovery("/admin/staff/old-tab", adminNavFor(staffAccessFor("manager")));
    expect(recovery?.label).toBe("Staff bookings");
    expect(recovery?.links.map((link) => link.label)).toEqual(["Calendar", "Roster", "Therapists", "Services", "Add-ons", "Packages & vouchers"]);
  });

  it("offers the Hotel sub-pages a manager may open for an unknown hotel sub-page", () => {
    const recovery = adminSectionRecovery("/admin/hotel/old-page", adminNavFor(staffAccessFor("manager")));
    expect(recovery?.label).toBe("Hotel bookings");
    expect(recovery?.links.map((link) => [link.label, link.href])).toEqual([
      ["Bookings", "/admin/hotel"],
      ["Stay add-ons", "/admin/hotel/stay-addons"],
    ]);
    expect(adminSectionRecovery("/admin/hotel/old-page", adminNavFor(staffAccessFor("cashier")))).toBeNull();
  });

  it("offers Marketing pages only with marketing access", () => {
    const marketer = { ...staffAccessFor(null), capabilities: { ...staffAccessFor(null).capabilities, marketing: true } };
    expect(adminSectionRecovery("/admin/marketing/retired", adminNavFor(marketer))?.links.map((link) => link.href)).toContain("/admin/marketing/dashboard");
    expect(adminSectionRecovery("/admin/marketing/retired", adminNavFor(staffAccessFor("cashier")))).toBeNull();
    expect(adminSectionRecovery("/admin/staff/old-tab", adminNavFor(staffAccessFor("cashier")))).toBeNull();
  });

  it("has nothing to offer for a section without sub-pages", () => {
    expect(adminSectionRecovery("/admin/leads/whatever", adminNavFor(undefined))).toBeNull();
  });
});
