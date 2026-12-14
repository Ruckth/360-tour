import { createFileRoute } from "@tanstack/react-router";
import { StayAddOnsCatalogueView } from "@/components/admin/StayAddOnsCatalogueView";
import { StartAdminViewError } from "../admin/AdminBoundaries";

export const Route = createFileRoute("/admin/hotel/stay-addons")({
  component: StayAddOnsCatalogueView,
  errorComponent: StartAdminViewError,
});
