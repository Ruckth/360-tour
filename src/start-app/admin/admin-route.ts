import { redirect, type RegisteredRouter } from "@tanstack/react-router";
import { adminPageTitle, adminPropertyTab, adminRedirectPath, adminSettingsTabPath, isAdminStaffTab, type AdminPropertyTab, type AdminStaffTab } from "@/components/admin/admin-routes";
import { isLocale, type Locale } from "@/i18n/routing";

export type AdminLayoutInput = {
  locale: Locale;
};

export type AdminRedirectTarget =
  | { to: "/admin/chats"; replace: true; statusCode: 307 }
  | { to: "/admin/today"; replace: true; statusCode: 307 }
  | { to: "/admin/staff/$tab"; params: { tab: AdminStaffTab }; replace: true; statusCode: 307 }
  | { to: "/admin/stock/balances"; replace: true; statusCode: 307 }
  | { to: "/admin/marketing/dashboard"; replace: true; statusCode: 307 }
  | { to: "/admin/settings"; search: { tab: "team"; people?: "marketing" }; replace: true; statusCode: 307 };

export function validateAdminLayoutInput(value: unknown): AdminLayoutInput {
  if (!value || typeof value !== "object") {
    throw new Error("Invalid admin layout request");
  }
  const { locale } = value as { locale?: unknown };
  if (typeof locale !== "string" || !isLocale(locale)) {
    throw new Error("Unsupported admin locale");
  }
  return { locale };
}

/**
 * Converts a target returned by `adminRedirectPath` into typed TanStack Router
 * redirect options so both SSR (HTTP 307) and SPA navigation stay in-app.
 */
function toAdminRedirectTarget(target: string): AdminRedirectTarget {
  if (target === "/admin/chats") {
    return { to: "/admin/chats", replace: true, statusCode: 307 };
  }
  if (target === "/admin/today") {
    return { to: "/admin/today", replace: true, statusCode: 307 };
  }
  if (target === "/admin/stock/balances") {
    return { to: "/admin/stock/balances", replace: true, statusCode: 307 };
  }
  if (target === "/admin/marketing/dashboard") {
    return { to: "/admin/marketing/dashboard", replace: true, statusCode: 307 };
  }
  if (target.startsWith("/admin/staff/")) {
    const tab = target.slice("/admin/staff/".length);
    if (isAdminStaffTab(tab)) {
      return { to: "/admin/staff/$tab", params: { tab }, replace: true, statusCode: 307 };
    }
  }
  if (target === adminSettingsTabPath("team")) {
    return { to: "/admin/settings", search: { tab: "team" }, replace: true, statusCode: 307 };
  }
  return { to: "/admin/chats", replace: true, statusCode: 307 };
}

export function resolveAdminRedirect(pathname: string): AdminRedirectTarget | null {
  const target = adminRedirectPath(pathname);
  return target ? toAdminRedirectTarget(target) : null;
}

export function resolveMarketingAccessRedirect(): AdminRedirectTarget {
  return { to: "/admin/settings", search: { tab: "team", people: "marketing" }, replace: true, statusCode: 307 };
}

export function createAdminRedirect(target: AdminRedirectTarget) {
  switch (target.to) {
    case "/admin/chats":
      return redirect({ to: "/admin/chats", replace: true, statusCode: 307 });
    case "/admin/today":
      return redirect({ to: "/admin/today", replace: true, statusCode: 307 });
    case "/admin/stock/balances":
      return redirect({ to: "/admin/stock/balances", replace: true, statusCode: 307 });
    case "/admin/marketing/dashboard":
      return redirect({ to: "/admin/marketing/dashboard", replace: true, statusCode: 307 });
    case "/admin/staff/$tab":
      return redirect({ to: "/admin/staff/$tab", params: target.params, replace: true, statusCode: 307 });
    case "/admin/settings":
      return redirect({ to: "/admin/settings", search: target.search, replace: true, statusCode: 307 });
  }
}

/**
 * Admin viewport head (carried over from the retired Next admin layout):
 * edge-to-edge on notched phones/iPads with light & dark theme colors, and a tab title
 * naming the page that renders (the deepest route match), e.g. "Coupons · Marketing · Admin".
 */
type RouteId = RegisteredRouter["routeTree"]["types"]["fileRouteTypes"]["id"];

/**
 * Admin pages the sidebar doesn't list (one record), by route: named on their own, so
 * their tab doesn't read like the list they came from. Typed by route, so a renamed route fails typecheck.
 */
const ADMIN_PAGE_NAMES: Readonly<Record<string, string>> = {
  "/admin/receipt/$orderId": "Receipt",
  "/admin/customers/$id": "Customer",
  "/admin/customers/tags": "Manage tags",
  "/admin/customers/settings": "Customer settings",
  "/admin/customers/visit/$key": "Visit",
  "/admin/properties/$id": "Property",
  "/admin/staff/profile/$staffId": "Staff profile",
  "/admin/marketing/access": "Marketing access",
  "/admin/marketing/coupons/$id": "Coupon",
  "/admin/marketing/profitability/transactions": "Transactions",
  "/admin/stock/purchasing/requests/$id": "Purchase request",
  "/admin/stock/purchasing/orders/$id": "Purchase order",
  "/admin/stock/purchasing/receipts/$id": "Goods receipt",
  "/admin/stock/counts/$id": "Stock count",
  "/admin/how-to/": "How-to guides",
  "/admin/how-to/$guide": "How to",
} satisfies Partial<Record<RouteId, string>>;

/** The admin's head; `page` is the deepest route match, whose page names the tab ("Coupons · Marketing · Admin"). */
export function buildAdminHead(page?: { routeId: string; pathname: string; search: object }) {
  const tab = page && "tab" in page.search ? page.search.tab : undefined;
  const name = page && Object.hasOwn(ADMIN_PAGE_NAMES, page.routeId) ? ADMIN_PAGE_NAMES[page.routeId] : undefined;
  return {
    meta: [
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { name: "theme-color", media: "(prefers-color-scheme: light)", content: "#ffffff" },
      { name: "theme-color", media: "(prefers-color-scheme: dark)", content: "#0b0f17" },
      { title: name ? `${name} · Admin` : adminPageTitle(page?.pathname ?? "", typeof tab === "string" ? tab : null) },
    ],
  };
}

/**
 * Preserves all query parameters while typing `tab` for Settings links and redirects.
 */
export function validateAdminSettingsSearch(search: Record<string, unknown>): Record<string, unknown> & { tab?: string } {
  return typeof search.tab === "string" && search.tab.length > 0
    ? { ...search, tab: search.tab }
    : { ...search };
}

/**
 * Validates the villa editor `?tab=` query parameter, falling back to the default `details` section.
 */
export function validateAdminPropertySearch(search: Record<string, unknown>): Record<string, unknown> & { tab?: AdminPropertyTab } {
  if (search.tab === undefined) return { ...search, tab: undefined };
  // The router merges validated search over the raw values. Override an invalid tab explicitly.
  return { ...search, tab: adminPropertyTab(typeof search.tab === "string" ? search.tab : null) };
}
