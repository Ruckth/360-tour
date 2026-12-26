import { BedDouble, Boxes, Building2, CalendarClock, HelpCircle, House, Landmark, Mail, Megaphone, MessageCircle, Settings, ShoppingBag, Sparkles, UsersRound, type LucideIcon } from "lucide-react";
import type { RegisteredRouter } from "@tanstack/react-router";
import type { AppHref } from "@/platform/href";

/**
 * The Staff bookings tab hrefs, when `RoutePaths` (the generated route paths) has the exact tab route
 * `/admin/staff/$tab`; none once that route is renamed or moved, even within `/admin/staff`.
 */
export type StaffTabHref<RoutePaths extends string> =
  "/admin/staff/$tab" extends RoutePaths ? `/admin/staff/${AdminStaffTab}` | `/admin/staff/${AdminStaffTab}?${string}` : never;
/**
 * A registered admin path; under `/admin/staff/` only the real Staff bookings tabs (`/admin/staff/typo`
 * fails typecheck).
 */
export type AdminHref = Exclude<AppHref, `/admin/staff/${string}`> | StaffTabHref<RegisteredRouter["routeTree"]["types"]["fileRouteTypes"]["to"]>;

/**
 * `href` must name a registered route (so renaming a route breaks typecheck, not the sidebar).
 * `keywords` are extra words the sidebar search matches, e.g. the channels a page covers.
 */
export type AdminNavLink = { href: AdminHref; label: string; keywords?: readonly string[] };
/**
 * `shortLabel` names the section where space is tight: the iPad rail and the phone tab bar.
 * `tabBar` puts it on the phone tab bar.
 */
export type AdminNavItem = AdminNavLink & { icon: LucideIcon; shortLabel?: string; tabBar?: true; children?: readonly AdminNavLink[] };

export const ADMIN_STAFF_TABS = ["calendar", "roster", "staff", "services", "addons", "pay"] as const;
export type AdminStaffTab = (typeof ADMIN_STAFF_TABS)[number];

export const ADMIN_STAFF_TAB_LABELS: Record<AdminStaffTab, string> = {
  calendar: "Calendar",
  roster: "Roster",
  // Therapist profiles (who performs services); staff logins and access live in Settings → Team.
  staff: "Therapists",
  services: "Services",
  // Spa add-ons such as Hot stones; never "Extras" on screen.
  addons: "Add-ons",
  // Owner only, while staff pay is switched on (adminNavFor, AdminStaffTabs).
  pay: "Pay",
};

const STAFF_TAB_KEYWORDS: Record<AdminStaffTab, readonly string[]> = {
  calendar: ["appointments", "bookings"],
  roster: ["shifts", "schedule", "time off"],
  staff: ["staff", "people", "profiles"],
  services: ["treatments", "activities"],
  addons: ["extras", "upgrades", "hot stones"],
  pay: ["pay", "salary", "commission", "levels"],
};

/** The Pay tab's sections (`?section=`); the first is the default and has no `?section=`. */
export const PAY_SECTIONS = ["month", "levels", "groups", "rules"] as const;
export type PaySection = (typeof PAY_SECTIONS)[number];

export const PAY_SECTION_LABELS: Record<PaySection, string> = {
  month: "Month",
  levels: "Levels",
  groups: "Commission groups",
  rules: "Level-up rules",
};

/** The Pay section a `?section=` value opens; anything else opens Month. */
export function paySection(value: string | null): PaySection {
  return PAY_SECTIONS.find((section) => section === value) ?? "month";
}

export function adminStaffPayPath(section: PaySection): AdminHref {
  return section === "month" ? "/admin/staff/pay" : `/admin/staff/pay?section=${section}`;
}

/** A therapist's profile (pay, level and history). Owner only, while staff pay is switched on. */
export function adminStaffProfilePath(staffId: string): AppHref {
  return `/admin/staff/profile/${staffId}`;
}

/** Staff pay pages: the Pay tab and the staff profiles. */
export function isStaffPayPath(pathname: string): boolean {
  return /^\/admin\/staff\/(pay|profile)(\/|$)/.test(pathname);
}

/** Settings tabs; the first is the page's default and has no `?tab=`. */
export const ADMIN_SETTINGS_TABS = [
  { id: "business", label: "Business", keywords: ["profile", "contact"] },
  { id: "bookingRules", label: "Booking rules", keywords: ["holds", "minimum nights", "cutoff", "booking limits", "rate limit"] },
  { id: "checkoutRules", label: "Checkout rules", keywords: ["refunds", "VAT", "vouchers", "packages", "sale switches", "new payments"] },
  { id: "guestPayments", label: "Guest payments", keywords: ["bank transfer", "PromptPay", "Stripe", "remember guest details", "pay links", "bill payments", "embedded PromptPay"] },
  { id: "website", label: "Website", keywords: ["demo", "live", "launch", "all-in rates", "service charge", "Google reviews", "FAQ", "Good to know"] },
  { id: "ai", label: "AI assistant", keywords: ["model", "concierge"] },
  { id: "notifications", label: "Notifications", keywords: ["email", "messages", "reminders", "guest messages"] },
  { id: "channels", label: "Channels", keywords: ["LINE", "Facebook", "Messenger", "Instagram", "WhatsApp"] },
  { id: "team", label: "Team", keywords: ["admins", "access", "users", "roles", "cashier", "manager", "invite"] },
  { id: "branches", label: "Branches", keywords: ["locations", "setup", "suspend", "archive", "issuer"] },
] as const;
export type AdminSettingsTab = (typeof ADMIN_SETTINGS_TABS)[number]["id"];

/** Tabs whose saves need the owner (the server's manageTeam or settings capability). */
export function isOwnerOnlySettingsTab(tab: AdminSettingsTab): boolean {
  return tab === "team" || tab === "branches" || tab === "guestPayments" || tab === "website";
}

export function adminSettingsTabPath(tab: AdminSettingsTab): AdminHref {
  return tab === "business" ? "/admin/settings" : `/admin/settings?tab=${tab}`;
}

/** The settings tab a `?tab=` value opens; old links still work: `admins` opens Team and `email` opens Notifications. */
export function adminSettingsTab(value: string | null): AdminSettingsTab {
  const id = value === "admins" ? "team" : value === "email" ? "notifications" : value;
  return ADMIN_SETTINGS_TABS.find((tab) => tab.id === id)?.id ?? "business";
}

/** Villa editor sections; `details` is the default and omits `?tab=`. */
export const ADMIN_PROPERTY_TABS = [
  ["details", "Details"],
  ["photos", "Photos"],
  ["tourScenes", "360 rooms"],
  ["pricing", "Pricing & OTA"],
  ["calendar", "Calendar sync"],
] as const;
export type AdminPropertyTab = (typeof ADMIN_PROPERTY_TABS)[number][0];

export function adminPropertyTab(value: string | null | undefined): AdminPropertyTab {
  return ADMIN_PROPERTY_TABS.find(([id]) => id === value)?.[0] ?? "details";
}

export function adminPropertyTabPath(propertyId: string, tab: AdminPropertyTab): AdminHref {
  return tab === "details" ? `/admin/properties/${propertyId}` : `/admin/properties/${propertyId}?tab=${tab}`;
}

/** Stock sub-pages, in sidebar order. `/admin/stock` opens Balances. */
export const ADMIN_STOCK_PAGES = [
  { id: "balances", label: "Balances", keywords: ["inventory", "on hand", "on order", "recount", "receive", "count", "adjust"] },
  { id: "counts", label: "Counts", keywords: ["stocktake", "count", "recount", "blind count", "cycle count"] },
  { id: "activity", label: "Activity", keywords: ["movements", "history", "ledger", "corrections", "needs review"] },
  { id: "valuation", label: "Valuation", keywords: ["stock value", "cost", "FIFO", "average cost", "needs a cost"] },
  { id: "products", label: "Products", keywords: ["catalog", "variants", "SKU", "barcode", "archive"] },
  { id: "purchasing", label: "Purchasing", keywords: ["requests", "PR", "orders", "PO", "suppliers", "receipts", "held goods"] },
  { id: "expansion", label: "Transfers & Lots", keywords: ["transfers", "lots", "expiry", "holds", "reservations"] },
] as const;
export type AdminStockPage = (typeof ADMIN_STOCK_PAGES)[number]["id"];
const ADMIN_STOCK_DEFAULT: AdminStockPage = "balances";

function isAdminStockPage(value: string): value is AdminStockPage {
  return ADMIN_STOCK_PAGES.some((page) => page.id === value);
}

export function adminStockPath(page: AdminStockPage): AdminHref {
  return `/admin/stock/${page}`;
}

/** Marketing sub-pages, in sidebar order. `/admin/marketing` opens the dashboard. */
export const ADMIN_MARKETING_PAGES = [
  { id: "dashboard", label: "Dashboard", keywords: ["report", "ROAS", "conversion", "attribution", "spend", "export"] },
  { id: "profitability", label: "Profitability", keywords: ["profit", "LTV", "CAC", "costs", "transactions"] },
  { id: "campaigns", label: "Campaigns", keywords: ["utm", "source", "medium", "budget"] },
  { id: "links", label: "Links & QR", keywords: ["short links", "QR code", "tracking"] },
  { id: "coupons", label: "Coupons", keywords: ["discount", "promo code", "offers"] },
  { id: "affiliates", label: "Affiliates", keywords: ["partners", "referrals", "credits"] },
  { id: "access", label: "Access", keywords: ["permissions", "roles", "invitations"] },
] as const;
export type AdminMarketingPage = (typeof ADMIN_MARKETING_PAGES)[number]["id"];
const ADMIN_MARKETING_DEFAULT: AdminMarketingPage = "dashboard";

export function isAdminMarketingPage(value: string): value is AdminMarketingPage {
  return ADMIN_MARKETING_PAGES.some((page) => page.id === value);
}

export function adminMarketingPath(page: AdminMarketingPage): AdminHref {
  return `/admin/marketing/${page}`;
}

/** A coupon's page; `new` opens the create form. */
export function adminCouponPath(couponId: string): AdminHref {
  return `/admin/marketing/coupons/${couponId}`;
}

/** Hotel sub-pages, in sidebar order. `/admin/hotel` opens Bookings. */
export const ADMIN_HOTEL_PAGES = [
  { id: "bookings", href: "/admin/hotel", label: "Bookings", keywords: ["reservations", "calendar", "tourScenes"] },
  { id: "stay-addons", href: "/admin/hotel/stay-addons", label: "Stay add-ons", keywords: ["addons", "breakfast", "extra bed", "catalogue", "upsell"] },
] as const;

/** Sidebar sections, in order. Add a route `src/start-app/routes/admin.<section>.tsx` and list it here. */
export const ADMIN_NAV: readonly AdminNavItem[] = [
  { href: "/admin/today", label: "Today", icon: House, keywords: ["home", "summary", "arrivals", "departures", "dashboard"] },
  { href: "/admin/chats", label: "Chats", icon: MessageCircle, tabBar: true, keywords: ["inbox", "messages", "conversations"] },
  {
    href: "/admin/hotel",
    label: "Hotel bookings",
    shortLabel: "Hotel",
    icon: BedDouble,
    tabBar: true,
    keywords: ["reservations", "tourScenes", "stay add-ons"],
    children: ADMIN_HOTEL_PAGES.map(({ href, label, keywords }) => ({ href, label, keywords })),
  },
  {
    href: "/admin/staff/calendar",
    label: "Staff bookings",
    shortLabel: "Spa",
    icon: CalendarClock,
    tabBar: true,
    children: ADMIN_STAFF_TABS.map((tab) => ({
      href: adminStaffTabPath(tab),
      label: ADMIN_STAFF_TAB_LABELS[tab],
      keywords: STAFF_TAB_KEYWORDS[tab],
    })),
  },
  { href: "/admin/checkout", label: "Checkout", icon: ShoppingBag, tabBar: true, keywords: ["POS", "pay", "orders", "receipt", "till", "bill"] },
  // W1a guest bank transfers staff check; for staff with Checkout (admin-access.ts).
  { href: "/admin/transfers", label: "Guest transfers", icon: Landmark, keywords: ["bank transfer", "PromptPay", "payment checks", "money arrived"] },
  { href: "/admin/customers", label: "Customers", icon: UsersRound, keywords: ["guests", "payers", "profiles", "contacts", "duplicates", "merge"] },
  {
    href: adminStockPath(ADMIN_STOCK_DEFAULT),
    label: "Stock",
    icon: Boxes,
    keywords: ["inventory", "warehouse", "goods", "replenish", "purchasing"],
    children: ADMIN_STOCK_PAGES.map(({ id, label, keywords }) => ({ href: adminStockPath(id), label, keywords })),
  },
  { href: "/admin/questions", label: "Business facts", shortLabel: "Facts", icon: HelpCircle, keywords: ["questions", "answers", "FAQ"] },
  { href: "/admin/properties", label: "Properties", icon: Building2, keywords: ["villas"] },
  { href: "/admin/leads", label: "Leads", icon: Mail },
  {
    href: adminMarketingPath(ADMIN_MARKETING_DEFAULT),
    label: "Marketing",
    icon: Megaphone,
    children: ADMIN_MARKETING_PAGES.filter(({ id }) => id !== "access").map(({ id, label, keywords }) => ({ href: adminMarketingPath(id), label, keywords })),
  },
  // Owners only (admin-access.ts); on the phone it is reached through Menu, not the tab bar.
  { href: "/admin/ask-ai", label: "Ask AI", icon: Sparkles, keywords: ["assistant", "AI", "tasks", "undo"] },
  {
    href: "/admin/settings",
    label: "Settings",
    icon: Settings,
    children: ADMIN_SETTINGS_TABS.map(({ id, label, keywords }) => ({ href: adminSettingsTabPath(id), label, keywords })),
  },
];

/** The sections on the phone tab bar, besides Menu: the ones staff use all day. Search is in Menu. */
export const ADMIN_TAB_BAR: readonly AdminNavItem[] = ADMIN_NAV.filter((item) => item.tabBar);

/** The tab title for an admin page: its sub-page, then its section, e.g. "Coupons · Marketing · Admin". */
export function adminPageTitle(pathname: string, tabParam: string | null): string {
  const section = adminNavItem(pathname);
  if (!section) return "Admin";
  const subHref = activeAdminSubLink(section, pathname, tabParam);
  const sub = section.children?.find((child) => child.href === subHref);
  return [sub?.label, section.label, "Admin"].filter(Boolean).join(" · ");
}

/** "/admin/staff/services" -> "/admin/staff": the part of a path that picks the sidebar section. */
function adminSection(pathname: string) {
  return pathname.split("/").slice(0, 3).join("/");
}

export function adminNavItem(pathname: string): AdminNavItem | undefined {
  // Receipts belong to checkout.
  const section = adminSection(pathname.replace(/^\/admin\/receipt(?=\/|$)/, "/admin/checkout"));
  return ADMIN_NAV.find((item) => adminSection(item.href) === section);
}

/** Hotel panels a link may open directly: `/admin/hotel?panel=ota-calendars` opens OTA calendars. */
const HOTEL_PANELS = ["ota-calendars"] as const;
export type HotelPanel = (typeof HOTEL_PANELS)[number];

export function hotelPanel(value: string | null): HotelPanel | null {
  return HOTEL_PANELS.find((panel) => panel === value) ?? null;
}

export function isAdminStaffTab(value: string): value is AdminStaffTab {
  return (ADMIN_STAFF_TABS as readonly string[]).includes(value);
}

export function adminStaffTabPath(tab: AdminStaffTab): AdminHref {
  return `/admin/staff/${tab}`;
}

/** Where unknown admin URLs land. `/admin` itself opens Today (people it doesn't open are sent on to their own landing). */
const ADMIN_HOME: AdminHref = "/admin/chats";
export const ADMIN_LANDING: AdminHref = "/admin/today";

/**
 * Used by the request middleware (site-redirect.server.ts): where to send an `/admin` URL whose section doesn't exist
 * (`/admin`, the old `/admin/chat`, typos), or null to render the page. An unknown Staff bookings or
 * Marketing sub-page renders (as not found) inside its own section, which offers that section's
 * permitted pages instead of dropping the person in Chats (see adminSectionRecovery).
 */
export function adminRedirectPath(pathname: string): string | null {
  const [, , section, subpage] = pathname.split("/");
  if (!section) return ADMIN_LANDING;
  if (section === "receipt") return subpage ? null : ADMIN_HOME;
  if (section === "staff") {
    return subpage ? null : adminStaffTabPath("calendar");
  }
  if (section === "stock") {
    if (!subpage) return adminStockPath(ADMIN_STOCK_DEFAULT);
    return isAdminStockPage(subpage) ? null : ADMIN_HOME;
  }
  if (section === "marketing") {
    return subpage ? null : adminMarketingPath(ADMIN_MARKETING_DEFAULT);
  }
  // The guides' own pages: reached from a How to button, a shared link or the foot of the menu.
  if (section === "how-to") return null;
  return adminNavItem(pathname) ? null : ADMIN_HOME;
}

/**
 * The admin page a path shows: `/admin` and section roots such as `/admin/stock` name the page they open.
 * An unknown section is sent to Chats, but it isn't Chats, so it stays itself.
 */
export function adminPagePath(pathname: string): string {
  const target = /^\/admin(\/[^/]+)?$/.test(pathname) ? adminRedirectPath(pathname) : null;
  return target?.startsWith(pathname === "/admin" ? "/admin/" : `${pathname}/`) ? target : pathname;
}

/**
 * For a not-found admin URL: the section it was meant for and the pages there this person may open
 * (pass their filtered navigation), or null when the section isn't theirs or has no sub-pages.
 */
export function adminSectionRecovery(pathname: string, nav: readonly AdminNavItem[]): { label: string; links: readonly AdminNavLink[] } | null {
  const section = adminNavItem(pathname);
  const allowed = section && nav.find((item) => item.href === section.href);
  if (!allowed?.children?.length) return null;
  return { label: allowed.label, links: allowed.children };
}

function navMatchRank(link: AdminNavLink, query: string) {
  const label = link.label.toLowerCase();
  if (label === query) return 3;
  if (label.includes(query)) return 2;
  return link.keywords?.some((word) => word.toLowerCase().includes(query)) ? 1 : 0;
}

/** Keep matching pages in their sections, with the strongest match first for Enter. */
export function searchAdminNav(query: string, nav: readonly AdminNavItem[] = ADMIN_NAV): AdminNavItem[] {
  const q = query.trim().toLowerCase().replace(/\s+/g, " ");
  if (!q) return [...nav];
  const byRank = (a: { rank: number }, b: { rank: number }) => b.rank - a.rank;

  return nav.map((item) => {
    // "Settings team" names both levels. "Settings" alone still points at the section.
    const prefix = item.label.toLowerCase() + " ";
    const childQuery = q.startsWith(prefix) ? q.slice(prefix.length) : q;
    const matches = (item.children ?? [])
      .map((child) => ({ child, rank: navMatchRank(child, childQuery) }))
      .filter(({ rank }) => rank > 0)
      .sort(byRank);
    return {
      item: { ...item, children: matches.length ? matches.map(({ child }) => child) : undefined },
      rank: Math.max(navMatchRank(item, q), matches[0]?.rank ?? 0),
    };
  }).filter(({ rank }) => rank > 0).sort(byRank).map(({ item }) => item);
}

/** The sub-page link for this URL: an exact path and `?tab` match, else the section's link without a tab, else the page it's nested under. */
export function activeAdminSubLink(item: AdminNavItem, requested: string, tabParam: string | null): string | undefined {
  // A staff profile sits under Therapists.
  const pathname = requested.startsWith("/admin/staff/profile/") ? adminStaffTabPath("staff") : requested;
  const tab = tabParam === "admins" ? "team" : tabParam;
  const links = item.children ?? [];
  const parts = (href: string) => {
    const url = new URL(href, "http://admin.local");
    return { path: url.pathname, tab: url.searchParams.get("tab") };
  };
  return (
    links.find((link) => parts(link.href).path === pathname && parts(link.href).tab === tab) ??
    links.find((link) => parts(link.href).path === pathname && parts(link.href).tab === null) ??
    // A detail or nested page such as /admin/hotel/stay-addons/to-prepare or /admin/marketing/coupons/<id>
    // keeps its most specific (longest-prefix) list page highlighted.
    links
      .filter((link) => {
        const { path } = parts(link.href);
        return pathname.startsWith(path.endsWith("/") ? path : `${path}/`);
      })
      .sort((a, b) => parts(b.href).path.length - parts(a.href).path.length)[0]
  )?.href;
}
