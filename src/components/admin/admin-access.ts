import { RESORT_BRANCH_KEY } from "convex/shared/resortBranch";
import { opensStaffPage, staffPageAt } from "convex/shared/staffPages";
import type { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { ADMIN_LANDING, ADMIN_NAV, ADMIN_TAB_BAR, adminNavItem, adminSettingsTab, adminSettingsTabPath, adminStaffTabPath, adminStockPath, type AdminHref, type AdminNavItem } from "./admin-routes";

/** auth/staffAccess.myAccess: the signed-in person's role, capabilities and the cashier rules. */
export type StaffAccessView = FunctionReturnType<typeof api.auth.staffAccess.myAccess>;
export type StaffCapabilities = StaffAccessView["capabilities"];
type Access = Pick<StaffAccessView, "role" | "capabilities"> & Partial<Pick<StaffAccessView, "companyScope" | "customerPages" | "customerSetup" | "noTill">>;
type AccessWithBranches = Access & Pick<StaffAccessView, "branches">;

/** Match the server's legacy resort record access for Chats and Hotel. */
export function canOpenResortDesk(
  access: Pick<StaffAccessView, "capabilities" | "branches" | "companyScope">,
  capability: "chats" | "bookings",
) {
  return access.capabilities[capability] && worksAtResort(access);
}

/** Guests, stays and appointments belong to the resort's own branch. */
export function worksAtResort(access: Pick<StaffAccessView, "branches" | "companyScope">) {
  return access.companyScope || access.branches.some(branch => branch.key === RESORT_BRANCH_KEY && branch.state !== "archived");
}

export const CASHIER_HOME: AdminHref = "/admin/checkout";
/** Where someone lands whose sign-in opens only their own work ("No till" in Team). Not a page of the admin. */
export const MY_SERVICES = "/service-fulfillment";
/** Where the Visit team lands (someone with their own list and no Checkout), and people whose list opens customer pages. */
const CUSTOMERS_HOME: AdminHref = "/admin/customers";

/**
 * Only owners see everything. Managers and cashiers get their role's sections; a signed-in person
 * without a role gets only what their capabilities open (Marketing for a marketing-only grant),
 * never the owner's navigation. Without access data (isolated fixtures) the admin reads as an owner.
 */
function restricted(access: Access | null | undefined): access is Access {
  return access != null && access.role !== "owner";
}

/** Whether these capabilities open a page (shared/staffPages): the page guard's question, and the menu's. */
export function adminPageAllowed(pathname: string, tab: string | null, caps: StaffCapabilities, companyScope = false, customerPages = false, resortDesk?: boolean): boolean {
  // Which Settings tab `?tab=` means, so an old or unknown value is read as the page reads it.
  const page = staffPageAt(/^\/admin\/settings(\/|$)/.test(pathname) ? adminSettingsTabPath(adminSettingsTab(tab)) : pathname);
  // Unknown paths are redirected by the proxy before they render.
  return !page || opensStaffPage(page, { can: caps, companyScope, customerPages, resortDesk }, pathname);
}

export function linkAllowed(href: string, access: Access & Partial<Pick<StaffAccessView, "branches">>) {
  const url = new URL(href, "http://admin.local"), { branches, companyScope } = access;
  const resortDesk = branches && companyScope !== undefined ? worksAtResort({ branches, companyScope }) : undefined;
  return adminPageAllowed(url.pathname, url.searchParams.get("tab"), access.capabilities, companyScope, access.customerPages, resortDesk);
}

/** Customer settings beside the list, for people with the `setup` switch. */
const withCustomerSettings = (item: AdminNavItem): AdminNavItem => item.href !== "/admin/customers" ? item : { ...item, children: [
  { href: "/admin/customers", label: "All customers" },
  { href: "/admin/customers/settings", label: "Customer settings", keywords: ["activities", "forms", "visit page", "permissions"] },
] };

const PAY_HREF = adminStaffTabPath("pay");
function withoutPay(item: AdminNavItem): AdminNavItem {
  return item.children?.some((child) => child.href === PAY_HREF) ? { ...item, children: item.children.filter((child) => child.href !== PAY_HREF) } : item;
}

/**
 * Whether this person works with customers company-wide (owners always do): customer links and panels on
 * the other desk pages. Someone with their own list opens customers from the Customers list instead.
 */
export function canOpenCustomers(access: Access | null | undefined): boolean {
  return !restricted(access) || adminPageAllowed("/admin/customers", null, access.capabilities, access.companyScope);
}

/** The sidebar for this person, including any Stock or Marketing access granted to cashiers. */
export function adminNavFor(access: (Access & Partial<Pick<StaffAccessView, "branches" | "companyScope">>) | null | undefined, nav: readonly AdminNavItem[] = ADMIN_NAV): AdminNavItem[] {
  // Pay is the one page an owner may not have: it needs the staff pay switch, which fixtures never have.
  const staffPay = access?.capabilities.staffPay === true;
  const items = access?.customerSetup ? nav.map(withCustomerSettings) : nav;
  if (!restricted(access)) return staffPay ? [...items] : items.map(withoutPay);
  return items.flatMap((item) => {
    if (!linkAllowed(item.href, access)) return [];
    return [item.children ? { ...item, children: item.children.filter((child) => linkAllowed(child.href, access)) } : item];
  });
}

/**
 * Whether this person gets the till alone: no navigation, their account in the till's bar. That is a
 * cashier whose only section is Checkout (and its Guest transfers list). A cashier with Stock, Marketing or
 * customer page access keeps navigation, as does one who approves (the bell is in it), and so does the Visit team, who have no till.
 */
export function adminTillOnly(access: Access | null | undefined): boolean {
  if (access?.role !== "cashier" || !access.capabilities.checkout || access.capabilities.approve) return false;
  // Guest transfers comes with Checkout, so it alone doesn't give a cashier navigation.
  return adminNavFor(access).every((item) => item.href === CASHIER_HOME || item.href === "/admin/transfers");
}

const STOCK_HREF = adminStockPath("balances");
/** The phone tab bar's sections, besides Menu: the daily ones this person has, with Stock where one of the four is free, else their first sections. */
export function adminTabBarFor(nav: readonly AdminNavItem[]): AdminNavItem[] {
  const daily = ADMIN_TAB_BAR.filter((item) => nav.some((allowed) => allowed.href === item.href));
  if (!daily.length) return nav.slice(0, 3);
  const stock = daily.length < ADMIN_TAB_BAR.length && nav.find((item) => item.href === STOCK_HREF);
  return stock ? [...daily, stock] : daily;
}

/**
 * Whether this signed-in person has no admin at all: no section opens for them (no role and no
 * Marketing grant), or a desk role with no branch left. The shell shows "No access" instead.
 */
export function adminNoAccess(access: AccessWithBranches): boolean {
  if (access.role === "owner") return false;
  if (access.role !== null && access.branches.length === 0) return true;
  // They have My services.
  if (access.noTill) return false;
  return adminNavFor(access).length === 0;
}

/**
 * Where to send someone from a page their role doesn't open, or null to render it. Cashiers go to
 * checkout, which is also where `/admin` lands for them (the proxy sends it to Chats first); without
 * Checkout (Visit team) they go to Customers, or to My services when no page here opens. A
 * manager on Settings › Team goes to Settings. A manager without Marketing access stays, so the
 * Marketing gate can say why. A marketing-only person goes to Marketing.
 */
export function adminAccessRedirect(pathname: string, tab: string | null, access: Access | null | undefined): AdminHref | typeof MY_SERVICES | null {
  // Profitability says itself which Marketing role it needs.
  if (access?.capabilities.marketing && /^\/admin\/marketing\/profitability(\/|$)/.test(pathname)) return null;
  if (!restricted(access) || adminPageAllowed(pathname, tab, access.capabilities, access.companyScope, access.customerPages)) return null;
  if (access.role !== null && !access.capabilities.checkout) return access.customerPages ? CUSTOMERS_HOME : adminNavFor(access)[0]?.href ?? (access.noTill ? MY_SERVICES : null);
  if (access.role === "cashier") return CASHIER_HOME;
  // A branch manager has no Customers yet; there is no gate page to explain it.
  const section = adminNavItem(pathname)?.href;
  if (section === "/admin/customers") return access.customerPages ? CUSTOMERS_HOME : ADMIN_LANDING;
  if (access.role === null) return adminNavFor(access)[0]?.href ?? null;
  // Chats and Leads close only by a list without "Open any customer", and neither page explains that.
  if (section === "/admin/chats" || section === "/admin/leads") return ADMIN_LANDING;
  return section === "/admin/settings" ? "/admin/settings" : null;
}
