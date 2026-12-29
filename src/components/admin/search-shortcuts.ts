import type { AppHref } from "@/platform/href";
import { canOpenCustomers } from "./admin-access";
import { useAdminNav, useStaffAccess } from "./staff-access";

/** The things admin search can start. Each opens its page with the form already open. */
const ACTIONS: readonly { label: string; href: AppHref; page: string; words: readonly string[] }[] = [
  { label: "New booking", href: "/admin/hotel?new=1", page: "/admin/hotel", words: ["new", "add", "create", "make", "booking", "stay", "reservation"] },
  { label: "New appointment", href: "/admin/staff/calendar?new=1", page: "/admin/staff/calendar", words: ["new", "add", "create", "make", "book", "appointment", "spa", "massage"] },
  { label: "New customer", href: "/admin/customers?new=1", page: "/admin/customers", words: ["new", "add", "create", "make", "customer", "guest", "profile"] },
  { label: "Find receipt", href: "/admin/checkout?find=receipt", page: "/admin/checkout", words: ["find", "receipt", "order", "bill", "number", "lookup"] },
];

/**
 * The actions this person may take: those whose page their menu has, and "New customer" only for
 * someone who may add one.
 */
export function searchActions(pages: readonly { href: string }[], addCustomer: boolean) {
  const open = new Set(pages.map((page) => page.href));
  return ACTIONS.filter((action) => open.has(action.page) && (addCustomer || action.page !== "/admin/customers"));
}

/** This person's search actions: what their menu opens and, for customers, what they may add. */
export function useSearchActions() {
  const access = useStaffAccess();
  const nav = useAdminNav();
  // Company-wide staff; someone with their own list adds customers from the Customers page.
  return searchActions(nav, canOpenCustomers(access));
}

/**
 * Those whose words start with every typed word ("new book", "receipt"). Words under three letters
 * don't count, so typing a guest's name doesn't bring up actions.
 */
export function matchingActions(query: string, actions: ReturnType<typeof searchActions>) {
  const typed = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!typed.length || typed.some((word) => word.length < 3)) return [];
  return actions.filter((action) => typed.every((word) => action.words.some((candidate) => candidate.startsWith(word))));
}

export type RecentRecord = { kind: "customer" | "stay" | "chat" | "appointment"; href: AppHref; label: string };

const RECENT = 5;
const recentKey = (owner: string) => `admin.search.recent:${owner}`;

/**
 * The last records this person opened from search on this device, today only: a guest's name never
 * stays in the browser past the resort day, and nobody else's account lists it.
 */
export function readRecent(owner: string, today: string): RecentRecord[] {
  try {
    const saved = JSON.parse(localStorage.getItem(recentKey(owner)) ?? "null") as { day?: string; records?: RecentRecord[] } | null;
    if (saved && saved.day !== today) localStorage.removeItem(recentKey(owner));
    return saved?.day === today && Array.isArray(saved.records) ? saved.records.slice(0, RECENT) : [];
  } catch {
    return [];
  }
}

export function rememberRecord(owner: string, today: string, record: RecentRecord) {
  const records = [record, ...readRecent(owner, today).filter((item) => item.href !== record.href)].slice(0, RECENT);
  try {
    localStorage.setItem(recentKey(owner), JSON.stringify({ day: today, records }));
  } catch {
    // Private windows and blocked storage: there is just no list of recent records.
  }
}
