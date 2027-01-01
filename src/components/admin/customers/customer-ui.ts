import type { MaskedContact } from "convex/shared/phoneText";
import type { AppHref } from "@/platform/href";

// The routes read their addresses with this, so it is in the script every page loads, a guest's too. Import only types here.

/** Profile links carry the opaque customer id only, never a name or contact. */
export const customerPath = (customerId: string): AppHref => `/admin/customers/${customerId}`;

/** A chat in Chats, which checks its own access. */
export const chatPath = (conversationId: string): AppHref => `/admin/chats?session=${encodeURIComponent(conversationId)}`;

export const directoryPath = (archived: boolean): AppHref => (archived ? "/admin/customers?view=archived" : "/admin/customers");

/**
 * Directory views read from each customer's value: who is in house or arriving today, who has not been back
 * (`lapsed` in the address, as before, with `&months=3|6` for less than the 12 it meant), and VIP (finance only).
 */
export const VALUE_VIEWS = ["inHouse", "arriving", "lapsed", "vip"] as const;
export type ValueView = (typeof VALUE_VIEWS)[number];
export const NOT_BACK = [3, 6, 12] as const;
/** `?months=` of the Not back in view; 12 is what a link without it means. */
export const parseMonths = (value: unknown): 3 | 6 | undefined => String(value) === "3" ? 3 : String(value) === "6" ? 6 : undefined;
export const notBackPath = (months: (typeof NOT_BACK)[number]): AppHref => months === 12 ? "/admin/customers?view=lapsed" : `/admin/customers?view=lapsed&months=${months}`;
/** All customers newest first (no sort), or by last stay or lifetime spend. */
export const DIRECTORY_SORTS = ["lastStay", "spend"] as const;
export type DirectorySort = (typeof DIRECTORY_SORTS)[number];
/** To chase. `dueNow`: balances, expiries and follow-ups due today or overdue, as Today's link counts them (never outreach). */
export const CHASE_FILTERS = ["all", "dueNow", "balances", "expiring", "followUps", "outreach"] as const;
export type ChaseFilter = (typeof CHASE_FILTERS)[number];

/** A directory view in the URL: `?view=inHouse`, or the All view with `?sort=spend`. */
export function viewPath(view: ValueView | "all", sort?: DirectorySort): AppHref {
  if (view !== "all") return `/admin/customers?view=${view}`;
  return sort ? `/admin/customers?sort=${sort}` : "/admin/customers";
}

/** Stays whose guest contact matched more than one customer (Customers › Needs review). */
export const REVIEW_PATH: AppHref = "/admin/customers?view=review";

/** The profile's tabs; `?tab=` keeps one in the URL (default Transactions). */
const PROFILE_TABS = ["transactions", "balances", "activity", "details"] as const;
export type ProfileTab = (typeof PROFILE_TABS)[number];
export const parseProfileTab = (value: unknown): ProfileTab | undefined => PROFILE_TABS.includes(value as ProfileTab) ? value as ProfileTab : undefined;

/** `?qv=`: the customer whose quick view is open, an opaque Convex id (anything else is dropped). */
export const parseQuickView = (value: unknown): string | undefined => typeof value === "string" && /^[a-z0-9]{8,64}$/.test(value) ? value : undefined;

/** Link-styled buttons and text links get the 44px target on touch screens; buttons already have it. */
export const TOUCH = "pointer-coarse:min-h-11";

/** One choice of a few (a radio or checkbox and its words): a flat row, 44 px high, whose mark and weight say what is chosen. */
export const CHOICE = "-mx-2 flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-2 text-sm hover:bg-muted has-[:checked]:font-semibold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring";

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
 * saved together. Keep searches and their cursors in tab memory because either can contain private
 * contact information. Unsearched cursors can survive a reload in session storage.
 */
export type DirectoryState = { owner: string; archived: boolean; search: string; cursors: (string | null)[]; view?: ValueView; months?: 3 | 6; sort?: DirectorySort; today?: string; filters?: string };

const KEY = "admin:customers:directory";
let searchState: DirectoryState | null = null;

export function readDirectoryState(owner: string, today: string): DirectoryState | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as (DirectoryState & { inMemory?: true }) | null;
    const value = saved?.inMemory ? searchState : saved;
    if (!value || value.owner !== owner || typeof value.search !== "string" || !Array.isArray(value.cursors)) return null;
    // Older unfiltered directory pages did not have a date.
    return value.today === today || value.today === undefined ? value : null;
  } catch {
    return null;
  }
}

export function saveDirectoryState(state: DirectoryState) {
  searchState = state.search ? state : null;
  try {
    sessionStorage.setItem(KEY, JSON.stringify(state.search ? { inMemory: true } : state));
  } catch {
    // Private windows and blocked storage: returning to page one is fine.
  }
}

/**
 * The list a profile (or a bill) was opened from: its URL, its name as staff read it, and the row
 * chosen, so the breadcrumb and browser Back return to the same queue, filter, page and row. For this
 * staff member on this resort business date only; another account or a new day starts afresh.
 */
export type ListOrigin = { owner: string; today: string; href: AppHref; label: string; row: string | null; index: number; target?: string };

const ORIGIN_KEY = "admin:customers:origin";

export function readOrigin(owner: string, today: string): ListOrigin | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(ORIGIN_KEY) ?? "null") as ListOrigin | null;
    if (!value || value.owner !== owner || value.today !== today || typeof value.href !== "string" || !/^\/admin\/customers(?:\?[\w=&,-]+)?$/.test(value.href)) return null;
    return value;
  } catch {
    return null;
  }
}

export function saveOrigin(origin: ListOrigin) {
  try {
    sessionStorage.setItem(ORIGIN_KEY, JSON.stringify(origin));
  } catch {
    // Blocked storage: the breadcrumb falls back to the directory.
  }
}

export function clearOrigin(origin: ListOrigin) {
  try {
    if (sessionStorage.getItem(ORIGIN_KEY) === JSON.stringify(origin)) sessionStorage.removeItem(ORIGIN_KEY);
  } catch {
    // Storage unavailable.
  }
}

/** A queue's page cursors, saved for one scope (staff member, business date, filter), never the URL. */
export function readCursors(key: string, scope: string): (string | null)[] {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "null") as { scope: string; cursors: (string | null)[] } | null;
    return saved?.scope === scope && Array.isArray(saved.cursors) && saved.cursors.length ? saved.cursors : [null];
  } catch {
    return [null];
  }
}

export function saveCursors(key: string, scope: string, cursors: (string | null)[]) {
  try { sessionStorage.setItem(key, JSON.stringify({ scope, cursors })); } catch { /* Page one next time. */ }
}

export function clearCursors(key: string) {
  try { sessionStorage.removeItem(key); } catch { /* Nothing kept. */ }
}
