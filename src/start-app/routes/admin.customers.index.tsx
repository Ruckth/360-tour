import { createFileRoute } from "@tanstack/react-router";
import { CustomersDirectory } from "@/components/admin/customers/CustomersDirectory";
import { DIRECTORY_SORTS, VALUE_VIEWS, type DirectorySort, type ValueView } from "@/components/admin/customers/customer-ui";
import { CHASE_FILTERS, type ChaseFilter } from "@/components/admin/customers/customer-chase";
import { StartAdminViewError } from "../admin/AdminBoundaries";

export const Route = createFileRoute("/admin/customers/")({
  // The saved view and sort live in the URL; search text stays in page state.
  validateSearch: (search: Record<string, unknown>): Record<string, unknown> & { view?: "archived" | "review" | "chase" | ValueView; sort?: DirectorySort; filter?: ChaseFilter } => ({
    ...search,
    view: search.view === "archived" || search.view === "review" || search.view === "chase" || VALUE_VIEWS.includes(search.view as ValueView) ? search.view as "archived" | "review" | "chase" | ValueView : undefined,
    sort: DIRECTORY_SORTS.includes(search.sort as DirectorySort) ? search.sort as DirectorySort : undefined,
    filter: CHASE_FILTERS.includes(search.filter as ChaseFilter) ? search.filter as ChaseFilter : undefined,
  }),
  component: StartAdminCustomersRoute,
  errorComponent: StartAdminViewError,
});

function StartAdminCustomersRoute() {
  const { view, sort, filter } = Route.useSearch();
  const valueView = view === "archived" || view === "review" || view === "chase" ? undefined : view;
  return <CustomersDirectory archived={view === "archived"} review={view === "review"} chase={view === "chase" ? filter ?? "all" : undefined} view={valueView} sort={view ? undefined : sort} />;
}
