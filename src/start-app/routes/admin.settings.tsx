import { createFileRoute } from "@tanstack/react-router";
import { AdminSettingsView } from "@/components/admin/AdminSettingsView";
import { StartAdminViewError } from "../admin/AdminBoundaries";
import { createAdminRedirect, validateAdminSettingsSearch } from "../admin/admin-route";

export const Route = createFileRoute("/admin/settings")({
  validateSearch: validateAdminSettingsSearch,
  // Old ?tab=admins links open Team under its own address, before the page renders.
  beforeLoad: ({ search }) => {
    if (search.tab === "admins") throw createAdminRedirect({ to: "/admin/settings", search: { tab: "team" }, replace: true, statusCode: 307 });
  },
  component: StartAdminSettingsRoute,
  errorComponent: StartAdminViewError,
});

function StartAdminSettingsRoute() {
  return <AdminSettingsView />;
}
