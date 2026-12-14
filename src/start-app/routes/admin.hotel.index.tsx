import { createFileRoute } from "@tanstack/react-router";
import { StartAdminViewError } from "../admin/AdminBoundaries";
import { StartAdminHotelRoute } from "../admin/StartAdminHotelRoute";

export const Route = createFileRoute("/admin/hotel/")({
  component: StartAdminHotelRoute,
  errorComponent: StartAdminViewError,
});
