import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { AdminPropertyEditor } from "@/components/admin/AdminPropertyEditor";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { useRouter } from "@/platform/navigation";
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
  const router = useRouter();
  const [dirty, setDirty] = useState(false);
  // The editor keeps its changes across its ?tab= switches, so only leaving the villa asks.
  useUnsavedGuard(dirty, { search: false });
  // Deleted: its edits go with it, but a delete that finishes after staff left doesn't move them.
  return <AdminPropertyEditor key={id} propertyId={id} tab={tab} onDirtyChange={setDirty} onDeleted={() => {
    router.push("/admin/properties", { ignoreBlocker: true, onlyWhileOn: `/admin/properties/${id}` });
  }} />;
}
