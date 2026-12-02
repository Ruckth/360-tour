import type { MaskedContact } from "convex/shared/phone";
import type { ChaseFilter } from "./customer-chase";

/** Profile links carry the opaque customer id only, never a name or contact. */
export const customerPath = (customerId: string) => `/admin/customers/${customerId}`;

/** A chat in Chats, which checks its own access. */
export const chatPath = (conversationId: string) => `/admin/chats?session=${encodeURIComponent(conversationId)}`;

export const directoryPath = (archived: boolean) => (archived ? "/admin/customers?view=archived" : "/admin/customers");

/** Directory views read from each customer's value: who is in house or arriving today, lapsed guests, and VIP (finance only). */
export const VALUE_VIEWS = ["inHouse", "arriving", "lapsed", "vip"] as const;
export type ValueView = (typeof VALUE_VIEWS)[number];
/** All customers newest first (no sort), or by last stay or lifetime spend. */
export const DIRECTORY_SORTS = ["lastStay", "spend"] as const;
export type DirectorySort = (typeof DIRECTORY_SORTS)[number];

/** A directory view in the URL: `?view=inHouse`, or the All view with `?sort=spend`. */
export function viewPath(view: ValueView | "all", sort?: DirectorySort) {
  if (view !== "all") return `/admin/customers?view=${view}`;
  return sort ? `/admin/customers?sort=${sort}` : "/admin/customers";
}

/** Stays whose guest contact matched more than one customer (Customers › Needs review). */
export const REVIEW_PATH = "/admin/customers?view=review";

/** Link-styled buttons and text links get the 44px target on touch screens; buttons already have it. */
export const TOUCH = "pointer-coarse:min-h-11 pointer-coarse:min-w-11";

export const CUSTOMER_SELECT = "h-10 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm max-sm:h-11 max-md:text-base pointer-coarse:min-h-11 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50";

export function contactLabel(contact: MaskedContact) {
  switch (contact.kind) {
    case "phone": return `Phone ending ${contact.last4}`;
    case "email": return `Email ${contact.masked}`;
    case "phoneOnFile": return "Phone on file";
    case "none": return "No contact details";
  }
}

/** "Nicha Sutham" → "NS"; Thai leading vowels (เ แ โ ใ ไ) are skipped so "โสภา" gives "ส". */
export function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part.replace(/^[เ-ไ]/, "")[0] ?? "").join("").toUpperCase();
}

/**
 * Where the directory was for this staff member: view, the applied search and its page cursors,
 * saved together. Kept in this tab's session storage, never the URL. Another account signing in
 * on the tab replaces it rather than inheriting it. Storage can be unavailable; then nothing is kept.
 */
export type DirectoryState = { owner: string; archived: boolean; search: string; cursors: (string | null)[]; view?: ValueView; sort?: DirectorySort; today?: string; review?: boolean; chase?: ChaseFilter };

const KEY = "admin:customers:directory";

export function readDirectoryState(owner: string | null): DirectoryState | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as DirectoryState | null;
    if (!value || value.owner !== owner || typeof value.search !== "string" || !Array.isArray(value.cursors)) return null;
    return value;
  } catch {
    return null;
  }
}

export function saveDirectoryState(state: DirectoryState) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Private windows and blocked storage: returning to page one is fine.
  }
}
