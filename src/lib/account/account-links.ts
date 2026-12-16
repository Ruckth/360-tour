import { localizeHref, stripLocalePrefix } from "@/i18n/routing";
import { withSearch, type AppHref } from "@/platform/href";

/** Account sections in tab order. Each is its own URL so Back, reloads and shared links work. `invite` shows only while guest invites are on. */
export const ACCOUNT_SECTIONS = ["overview", "bookings", "points", "invite", "wallet", "settings"] as const;
export type AccountSection = (typeof ACCOUNT_SECTIONS)[number];

const SECTION_PATH: Record<AccountSection, AppHref> = {
  overview: "/account",
  bookings: "/account/bookings",
  points: "/account/points",
  invite: "/account/invite",
  wallet: "/account/wallet",
  settings: "/account/settings",
};

/** Public shop destinations, with no payment, booking confirmation, or chat capability links. */
const SHOP_PATH = /^\/(?:rooms\/[a-z0-9-]+|booking|services|experiences|privacy|terms)?\/?$/i;
const PUBLIC_SEARCH = new Set(["unit", "property", "checkin", "checkout", "nights", "guests", "adults", "children", "category"]);

/** A same-site public shop location, keeping the public filters or booking selections. */
export function safeReturnPath(value: unknown): AppHref | undefined {
  if (typeof value !== "string" || value.length === 0 || value.length > 300) return undefined;
  if (!value.startsWith("/") || /^\/[/\\]/.test(value) || /[\u0000-\u001f\u007f\\]/.test(value)) return undefined;
  const source = new URL(value, "https://shop.invalid");
  // Require the input path to already be canonical. URL normalization must never change its route.
  const separator = value.search(/[?#]/);
  if (source.pathname !== (separator < 0 ? value : value.slice(0, separator))) return undefined;
  const path = stripLocalePrefix(source.pathname);
  if (path.startsWith("//") || !SHOP_PATH.test(path)) return undefined;
  const search = new URLSearchParams();
  for (const [key, entry] of source.searchParams) {
    if (PUBLIC_SEARCH.has(key)) search.append(key, entry);
  }
  const query = search.toString();
  const fragment = /^#[a-z0-9-]+$/i.test(source.hash) ? source.hash : "";
  // SHOP_PATH admits only these shop pages, so the result is one of their app paths.
  return (path + (query ? `?${query}` : "") + fragment) as AppHref;
}

/** `from` carries the shop page between account sections so "Back to the shop" keeps working. */
export function accountHref(section: AccountSection, locale: string, from?: string) {
  return withFrom(SECTION_PATH[section], locale, from);
}

/** `back` names the section the guest opened the booking from (Points, Wallet), so Back returns there. */
export function accountBookingHref(bookingKey: string, locale: string, from?: string, back?: AccountSection) {
  return withFrom(`/account/bookings/${encodeURIComponent(bookingKey)}`, locale, from, back && back !== "bookings" ? back : undefined);
}

export function backSection(value: unknown): AccountSection {
  return typeof value === "string" && (ACCOUNT_SECTIONS as readonly string[]).includes(value) ? (value as AccountSection) : "bookings";
}

function withFrom(path: AppHref, locale: string, from?: string, back?: AccountSection) {
  const shop = safeReturnPath(from);
  const query = new URLSearchParams();
  if (back) query.set("back", back);
  if (shop) query.set("from", shop);
  return localizeHref(withSearch(path, query), locale);
}

/** The account entry from any shop page, remembering that page. */
export function accountEntryHref(currentPath: string, locale: string, search = "") {
  const query = search && !search.startsWith("?") ? `?${search}` : search;
  return accountHref("overview", locale, currentPath + query);
}

export function shopReturnHref(from: unknown, locale: string) {
  return localizeHref(safeReturnPath(from) ?? "/", locale);
}

/** Which tab is current for a pathname (booking detail belongs to Bookings). */
export function sectionForPath(pathname: string): AccountSection {
  const path = stripLocalePrefix(pathname).replace(/\/$/, "");
  const match = ACCOUNT_SECTIONS.find((section) => section !== "overview" && (path === SECTION_PATH[section] || path.startsWith(`${SECTION_PATH[section]}/`)));
  return match ?? "overview";
}
