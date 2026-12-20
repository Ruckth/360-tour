import { createFileRoute } from "@tanstack/react-router";
import { CustomersDirectory } from "@/components/admin/customers/CustomersDirectory";
import { DIRECTORY_SORTS, parseQuickView, VALUE_VIEWS, type DirectorySort, type ValueView } from "@/components/admin/customers/customer-ui";
import { CHASE_FILTERS, type ChaseFilter } from "@/components/admin/customers/customer-chase";
import { filterSearch, hasUrlFilters, parseUrlFilters, type UrlFilters } from "@/components/admin/customers/customer-filters";
import { StartAdminViewError } from "../admin/AdminBoundaries";

type DirectorySearch = { view?: "archived" | "review" | "chase" | ValueView; sort?: DirectorySort; filter?: ChaseFilter; tags?: string; match?: "all"; tier?: string; unpaid?: "1"; birthday?: "1"; consent?: string; qv?: string };

export const Route = createFileRoute("/admin/customers/")({
  // The saved view, sort and filters live in the URL, so Back, refresh and a shared link reopen the same
  // list; unknown values are dropped. Search text stays in page state (it can be a phone or email).
  validateSearch: (search: Record<string, unknown>): Record<string, unknown> & DirectorySearch => {
    const filters = Object.fromEntries(new URLSearchParams(filterSearch(parseUrlFilters(search)))) as Pick<DirectorySearch, "tags" | "match" | "tier" | "unpaid" | "birthday" | "consent">;
    return {
      ...search,
      view: search.view === "archived" || search.view === "review" || search.view === "chase" || VALUE_VIEWS.includes(search.view as ValueView) ? search.view as "archived" | "review" | "chase" | ValueView : undefined,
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
  return <CustomersDirectory archived={view === "archived"} review={view === "review"} chase={view === "chase" ? filter ?? "all" : undefined} view={valueView} sort={view ? undefined : sort} filters={listFilters} qv={qv} />;
}
