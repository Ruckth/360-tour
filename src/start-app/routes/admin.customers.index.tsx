import { createFileRoute } from "@tanstack/react-router";
import { CustomersDirectory } from "@/components/admin/customers/CustomersDirectory";
import { DIRECTORY_SORTS, VALUE_VIEWS, type DirectorySort, type ValueView } from "@/components/admin/customers/customer-ui";
import { StartAdminViewError } from "../admin/AdminBoundaries";

export const Route = createFileRoute("/admin/customers/")({
  // The saved view and sort live in the URL; search text stays in page state.
  validateSearch: (search: Record<string, unknown>): Record<string, unknown> & { view?: "archived" | "review" | ValueView; sort?: DirectorySort } => ({
    ...search,
    view: search.view === "archived" || search.view === "review" || VALUE_VIEWS.includes(search.view as ValueView) ? search.view as "archived" | "review" | ValueView : undefined,
    sort: DIRECTORY_SORTS.includes(search.sort as DirectorySort) ? search.sort as DirectorySort : undefined,
  }),
  component: StartAdminCustomersRoute,
  errorComponent: StartAdminViewError,
});

function StartAdminCustomersRoute() {
  const { view, sort } = Route.useSearch();
  const valueView = view === "archived" || view === "review" ? undefined : view;
  return <CustomersDirectory archived={view === "archived"} review={view === "review"} view={valueView} sort={view ? undefined : sort} />;
}
