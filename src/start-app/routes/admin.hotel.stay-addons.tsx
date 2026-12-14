import { createFileRoute } from "@tanstack/react-router";
import { StartAdminViewError } from "../admin/AdminBoundaries";
import { StartAdminHotelStayAddOnsRoute } from "../admin/StartAdminHotelRoute";

export const Route = createFileRoute("/admin/hotel/stay-addons")({
  component: StartAdminHotelStayAddOnsRoute,
  errorComponent: StartAdminViewError,
});
