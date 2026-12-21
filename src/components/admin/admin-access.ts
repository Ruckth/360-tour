import { RESORT_BRANCH_KEY } from "convex/shared/resortBranch";
import type { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { ADMIN_LANDING, ADMIN_NAV, ADMIN_TAB_BAR, adminNavItem, adminSettingsTab, adminStaffTabPath, isOwnerOnlySettingsTab, isStaffPayPath, type AdminHref, type AdminNavItem } from "./admin-routes";

/** auth/staffAccess.myAccess: the signed-in person's role, capabilities and the cashier rules. */
export type StaffAccessView = FunctionReturnType<typeof api.auth.staffAccess.myAccess>;
export type StaffCapabilities = StaffAccessView["capabilities"];
type Access = Pick<StaffAccessView, "role" | "capabilities"> & Partial<Pick<StaffAccessView, "companyScope">>;
type AccessWithBranches = Access & Pick<StaffAccessView, "branches">;

/** Match the server's legacy resort record access for Chats and Hotel. */
export function canOpenResortDesk(
  access: Pick<StaffAccessView, "capabilities" | "branches" | "companyScope">,
  capability: "chats" | "bookings",
) {
  return access.capabilities[capability] && (access.companyScope ||
    access.branches.some(branch => branch.key === RESORT_BRANCH_KEY && branch.state !== "archived"));
}

export const CASHIER_HOME: AdminHref = "/admin/checkout";

/**
 * Only owners see everything. Managers and cashiers get their role's sections; a signed-in person
 * without a role gets only what their capabilities open (Marketing for a marketing-only grant),
 * never the owner's navigation. Without access data (isolated fixtures) the admin reads as an owner.
 */
function restricted(access: Access | null | undefined): access is Access {
  return access != null && access.role !== "owner";
}

/**
 * Whether these capabilities open a page: its section's area (Guest transfers with Checkout), and Settings' owner
 * tabs (Team, Branches, Guest payments, Website) for owners only.
 * Customers is company-wide data until customers carry a branch, so it also needs company scope.
 * Staff pay (the Pay tab and staff profiles) needs `staffPay`: the owner, while the switch is on.
 */
export function adminPageAllowed(pathname: string, tab: string | null, caps: StaffCapabilities, companyScope = false): boolean {
  const section = adminNavItem(pathname)?.href;
  // Unknown paths are redirected by the proxy before they render.
  if (!section) return true;
  if (isStaffPayPath(pathname)) return caps.staffPay === true;
  if (section === "/admin/checkout" || section === "/admin/transfers") return caps.checkout;
  if (section === "/admin/customers") return caps.customers && companyScope;
  if (section === "/admin/chats") return caps.chats;
  if (section === "/admin/hotel") return caps.bookings;
  if (section === "/admin/stock/balances") return caps.operations || caps.stock === true;
  if (section.startsWith("/admin/marketing")) return caps.marketing;
  // Ask AI runs owner-only tasks (convex/concierge/staffTasks): `manageTeam` is the owner's capability.
  if (section === "/admin/ask-ai") return caps.manageTeam;
  if (section === "/admin/settings") return caps.operations && (!isOwnerOnlySettingsTab(adminSettingsTab(tab)) || caps.manageTeam);
  return caps.operations;
}

function linkAllowed(href: string, access: Access) {
  const url = new URL(href, "http://admin.local");
  return adminPageAllowed(url.pathname, url.searchParams.get("tab"), access.capabilities, access.companyScope);
}

const PAY_HREF = adminStaffTabPath("pay");
function withoutPay(item: AdminNavItem): AdminNavItem {
  return item.children?.some((child) => child.href === PAY_HREF) ? { ...item, children: item.children.filter((child) => child.href !== PAY_HREF) } : item;
}

/** Whether this person may open the standalone Customers pages (owners always may). */
export function canOpenCustomers(access: Access | null | undefined): boolean {
  return !restricted(access) || adminPageAllowed("/admin/customers", null, access.capabilities, access.companyScope);
}

/** The sidebar for this person, including any Stock or Marketing access granted to cashiers. */
export function adminNavFor(access: (Access & Partial<Pick<StaffAccessView, "branches" | "companyScope">>) | null | undefined, nav: readonly AdminNavItem[] = ADMIN_NAV): AdminNavItem[] {
  // Pay is the one page an owner may not have: it needs the staff pay switch, which fixtures never have.
  const staffPay = access?.capabilities.staffPay === true;
  if (!restricted(access)) return staffPay ? [...nav] : nav.map(withoutPay);
  return nav.flatMap((item) => {
    if (!linkAllowed(item.href, access)) return [];
    if (access.branches && access.companyScope !== undefined) {
      const desk = { ...access, branches: access.branches, companyScope: access.companyScope };
      if (item.href === "/admin/chats" && !canOpenResortDesk(desk, "chats")) return [];
      if (item.href === "/admin/hotel" && !canOpenResortDesk(desk, "bookings")) return [];
    }
    return [item.children ? { ...item, children: item.children.filter((child) => linkAllowed(child.href, access)) } : item];
  });
}

/**
 * Whether this person gets the till alone: no navigation, their account in the till's bar. That is a
 * cashier whose only section is Checkout (and its Guest transfers list). A cashier with Stock or Marketing access keeps navigation.
 */
export function adminTillOnly(access: Access | null | undefined): boolean {
  if (access?.role !== "cashier") return false;
  // Guest transfers comes with Checkout, so it alone doesn't give a cashier navigation.
  return adminNavFor(access).every((item) => item.href === CASHIER_HOME || item.href === "/admin/transfers");
}

/** The phone tab bar's sections, besides Menu: the daily ones this person has, else their first sections. */
export function adminTabBarFor(nav: readonly AdminNavItem[]): AdminNavItem[] {
  const daily = ADMIN_TAB_BAR.filter((item) => nav.some((allowed) => allowed.href === item.href));
  return daily.length ? daily : nav.slice(0, 3);
}

/**
 * Whether this signed-in person has no admin at all: no section opens for them (no role and no
 * Marketing grant), or a desk role with no branch left. The shell shows "No access" instead.
 */
export function adminNoAccess(access: AccessWithBranches): boolean {
  if (access.role === "owner") return false;
  if (access.role !== null && access.branches.length === 0) return true;
  return adminNavFor(access).length === 0;
}

/**
 * Where to send someone from a page their role doesn't open, or null to render it. Cashiers go to
 * checkout, which is also where `/admin` lands for them (the proxy sends it to Chats first). A
 * manager on Settings › Team goes to Settings. A manager without Marketing access stays, so the
 * Marketing gate can say why. A marketing-only person goes to Marketing.
 */
export function adminAccessRedirect(pathname: string, tab: string | null, access: Access | null | undefined): AdminHref | null {
  if (!restricted(access) || adminPageAllowed(pathname, tab, access.capabilities, access.companyScope)) return null;
  if (access.role === "cashier") return CASHIER_HOME;
  // A branch manager has no Customers yet; there is no gate page to explain it.
  if (adminNavItem(pathname)?.href === "/admin/customers") return ADMIN_LANDING;
  if (access.role === null) return adminNavFor(access)[0]?.href ?? null;
  return adminNavItem(pathname)?.href === "/admin/settings" ? "/admin/settings" : null;
}
