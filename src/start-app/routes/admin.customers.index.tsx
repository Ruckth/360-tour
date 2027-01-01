import { createFileRoute } from "@tanstack/react-router";
import { Suspense } from "react";
import LoadFailed, { lazyPart } from "@/components/admin/customer-visit/load/lazy-part";
import { CustomersDirectory } from "@/components/admin/customers/CustomersDirectory";
import { CHASE_FILTERS, DIRECTORY_SORTS, parseMonths, parseQuickView, VALUE_VIEWS, type ChaseFilter, type DirectorySort, type ValueView } from "@/components/admin/customers/customer-ui";
import { listScope } from "@/components/admin/customer-visit/list/parts/scope";
import { useStaffAccess } from "@/components/admin/staff-access";
import { UnfinishedErasures } from "@/components/admin/customers/EraseCustomer";
import { filterSearch, hasUrlFilters, parseUrlFilters, type UrlFilters } from "@/components/admin/customers/customer-filters";
import { StartAdminViewError } from "../admin/AdminBoundaries";

const VisitList = lazyPart(() => import("@/components/admin/customer-visit/list/VisitList"), "default", {
  failed: ({ children }, failure) => <><div className="px-4 py-2 sm:px-6"><LoadFailed {...failure} /></div>{children}</>,
});

type DirectorySearch = { view?: "archived" | "review" | "chase" | ValueView; months?: 3 | 6; sort?: DirectorySort; filter?: ChaseFilter; tags?: string; match?: "all"; tier?: string; unpaid?: "1"; birthday?: "1" | "next"; consent?: string; qv?: string };

export const Route = createFileRoute("/admin/customers/")({
  // The saved view, sort and filters live in the URL, so Back, refresh and a shared link reopen the same
  // list; unknown values are dropped. Search text stays in page state (it can be a phone or email).
  validateSearch: (search: Record<string, unknown>): Record<string, unknown> & DirectorySearch => {
    const filters = Object.fromEntries(new URLSearchParams(filterSearch(parseUrlFilters(search)))) as Pick<DirectorySearch, "tags" | "match" | "tier" | "unpaid" | "birthday" | "consent">;
    return {
      ...search,
      view: search.view === "archived" || search.view === "review" || search.view === "chase" || VALUE_VIEWS.includes(search.view as ValueView) ? search.view as "archived" | "review" | "chase" | ValueView : undefined,
      months: parseMonths(search.months),
      sort: DIRECTORY_SORTS.includes(search.sort as DirectorySort) ? search.sort as DirectorySort : undefined,
      filter: CHASE_FILTERS.includes(search.filter as ChaseFilter) ? search.filter as ChaseFilter : undefined,
      // The customer whose quick view is open: an opaque id, so refresh and a shared link reopen it.
      qv: parseQuickView(search.qv),
      tags: filters.tags, match: filters.match, tier: filters.tier, unpaid: filters.unpaid, birthday: filters.birthday, consent: filters.consent,
    };
  },
  component: StartAdminCustomersRoute,
  errorComponent: StartAdminViewError,
});

function StartAdminCustomersRoute() {
  const search = Route.useSearch();
  const { view, sort, filter, qv } = search;
  const valueView = view === "archived" || view === "review" || view === "chase" ? undefined : view;
  const filters: UrlFilters = parseUrlFilters(search);
  // To chase and Needs review are their own queues: the directory filters don't apply there.
  const listFilters = view === "chase" || view === "review" || !hasUrlFilters(filters) ? undefined : filters;
  const visitPage = useStaffAccess().customerSwitches?.visit === true;
  const directory = <CustomersDirectory archived={view === "archived"} review={view === "review"} chase={view === "chase" ? filter ?? "all" : undefined} view={valueView} months={view === "lapsed" ? search.months : undefined} sort={view ? undefined : sort} filters={listFilters} qv={qv} />;
  // Today's list for people who have it; everyone else gets the directory (VisitList decides).
  return <><UnfinishedErasures />{visitPage ? <Suspense><VisitList scope={listScope(search)}>{directory}</VisitList></Suspense> : directory}</>;
}
