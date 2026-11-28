import { createFileRoute } from "@tanstack/react-router";
import { CustomersDirectory } from "@/components/admin/customers/CustomersDirectory";
import { StartAdminViewError } from "../admin/AdminBoundaries";

export const Route = createFileRoute("/admin/customers/")({
  // The saved view lives in the URL; search text stays in page state.
  validateSearch: (search: Record<string, unknown>): Record<string, unknown> & { view?: "archived" } =>
    ({ ...search, view: search.view === "archived" ? "archived" : undefined }),
  component: StartAdminCustomersRoute,
  errorComponent: StartAdminViewError,
});

function StartAdminCustomersRoute() {
  const { view } = Route.useSearch();
  return <CustomersDirectory archived={view === "archived"} />;
}
