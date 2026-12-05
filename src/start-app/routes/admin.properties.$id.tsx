import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { AdminPropertyEditor } from "@/components/admin/AdminPropertyEditor";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { StartAdminViewError } from "../admin/AdminBoundaries";
import { validateAdminPropertySearch } from "../admin/admin-route";

export const Route = createFileRoute("/admin/properties/$id")({
  validateSearch: validateAdminPropertySearch,
  component: StartAdminPropertyRoute,
  errorComponent: StartAdminViewError,
});

function StartAdminPropertyRoute() {
  const { id } = Route.useParams();
  const { tab } = Route.useSearch();
  const navigate = Route.useNavigate();
  const [dirty, setDirty] = useState(false);
  // The editor keeps its changes across its ?tab= switches, so only leaving the villa asks.
  useUnsavedGuard(dirty, { search: false });
  return <AdminPropertyEditor key={id} propertyId={id} tab={tab} onDirtyChange={setDirty} onDeleted={() => {
    void navigate({ to: "/admin/properties", ignoreBlocker: true });
  }} />;
}
