import { parseVisitKey } from "convex/shared/visitKey";

/**
 * Reading the addresses of the visit page: `/admin/customers/$id?tab=&visit=&compare=&doc=` and `/admin/customers/visit/$key`.
 * The route checks them, so this is in the script every page loads: what only the visit page needs is in ./visit-links.
 */

export const VISIT_TABS = [
  { id: "visit", label: "Visit" }, { id: "files", label: "Files" }, { id: "money", label: "Money" }, { id: "profile", label: "Profile" },
] as const;
export type VisitTab = (typeof VISIT_TABS)[number]["id"];
export type VisitSearch = { tab?: VisitTab; visit?: string; compare?: string; doc?: string };

/** Links from before the visit page open the tab that holds the same thing now. */
const OLD_TABS: Record<string, VisitTab> = { transactions: "money", balances: "money", activity: "profile", details: "profile" };

export function parseVisitTab(value: unknown): VisitTab | undefined {
  if (typeof value !== "string") return undefined;
  return VISIT_TABS.find((tab) => tab.id === value)?.id ?? (Object.hasOwn(OLD_TABS, value) ? OLD_TABS[value] : undefined);
}

const word = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : undefined;

/** The page's own parameters, only those that are there and valid. `tab` is read with parseVisitTab. */
export function parseVisitParams(search: Record<string, unknown>): Pick<VisitSearch, "visit" | "compare" | "doc"> {
  const visit = parseVisitKey(search.visit) ? search.visit as string : undefined;
  const compare = word(search.compare);
  const doc = word(search.doc);
  return { ...(visit ? { visit } : {}), ...(compare ? { compare } : {}), ...(doc ? { doc } : {}) };
}
