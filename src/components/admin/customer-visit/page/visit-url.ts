import type { AppHref } from "@/platform/href";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { parseVisitKey } from "convex/shared/visitKey";

/** The addresses of the visit page: `/admin/customers/$id?tab=&visit=&compare=&doc=` and `/admin/customers/visit/$key`. */

const VISIT_TABS = [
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

/** Links to a section of the profile page (`/admin/customers/$id#chase`): the tab whose card holds it now. */
const OLD_SECTIONS: Record<string, VisitTab> = {
  "#packages": "money", "#chase": "profile", "#activity": "profile", "#consent": "profile", "#stays": "profile", "#value": "profile",
};
export const oldSectionTab = (hash: string): VisitTab | undefined => Object.hasOwn(OLD_SECTIONS, hash) ? OLD_SECTIONS[hash] : undefined;

/** The tab a link means: the one it names, else the one with the paper it asks for (`?doc=`) or the section it names. */
export const linkedTab = (tab: VisitTab | undefined, doc: string | undefined, hash: string): VisitTab | undefined =>
  tab ?? (doc ? "money" : oldSectionTab(hash));

/** An old link to Balances or `#packages`: the Money tab scrolls to the packages card. */
export const wantsPackages = (tab: string | null, hash: string) => tab === "balances" || hash === "#packages";

/** A tab the person can open nothing in is not there. The profile's Details open for everyone on the page, as its query does. */
const OPENS: Partial<Record<VisitTab, readonly CustomerPermission[]>> = {
  files: ["photoSee", "photoAdd", "healthSee", "healthAdd", "forms", "del"],
  money: ["money"],
};
export const visitTabsFor = (permissions: readonly CustomerPermission[]) =>
  VISIT_TABS.filter((tab) => OPENS[tab.id]?.some((permission) => permissions.includes(permission)) ?? true);

const word = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : undefined;

/** The page's own parameters, only those that are there and valid. `tab` is read with parseVisitTab. */
export function parseVisitParams(search: Record<string, unknown>): Pick<VisitSearch, "visit" | "compare" | "doc"> {
  const visit = parseVisitKey(search.visit) ? search.visit as string : undefined;
  const compare = word(search.compare);
  const doc = word(search.doc);
  return { ...(visit ? { visit } : {}), ...(compare ? { compare } : {}), ...(doc ? { doc } : {}) };
}

/** One customer's page. Parameters in a fixed order; what isn't given is left out. */
export function customerVisitPath(customerId: string, { tab, visit, compare, doc }: VisitSearch = {}): AppHref {
  const params = new URLSearchParams(Object.entries({ tab, visit, compare, doc }).flatMap(([key, value]) => value ? [[key, value]] : []));
  return params.size ? `/admin/customers/${customerId}?${params}` : `/admin/customers/${customerId}`;
}

/** One visit: on its customer's page, or on its own for a visit without one. */
export const visitPath = (visit: string, customerId: string | null): AppHref => customerId ? customerVisitPath(customerId, { visit }) : `/admin/customers/visit/${visit}`;
