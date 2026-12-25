import type { AppHref } from "@/platform/href";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { VISIT_TABS, type VisitSearch, type VisitTab } from "./visit-url";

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

/** One customer's page. Parameters in a fixed order; what isn't given is left out. */
export function customerVisitPath(customerId: string, { tab, visit, compare, doc }: VisitSearch = {}): AppHref {
  const params = new URLSearchParams(Object.entries({ tab, visit, compare, doc }).flatMap(([key, value]) => value ? [[key, value]] : []));
  return params.size ? `/admin/customers/${customerId}?${params}` : `/admin/customers/${customerId}`;
}

/** One visit: on its customer's page, or on its own for a visit without one. */
export const visitPath = (visit: string, customerId: string | null): AppHref => customerId ? customerVisitPath(customerId, { visit }) : `/admin/customers/visit/${visit}`;
