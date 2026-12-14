import { createFileRoute, Outlet } from "@tanstack/react-router";
import { StartAdminNotFound, StartAdminViewError } from "../admin/AdminBoundaries";
import { StartAdminHotelLayoutRoute } from "../admin/StartAdminHotelRoute";

export const Route = createFileRoute("/admin/hotel")({
  component: AdminHotelLayout,
  errorComponent: StartAdminViewError,
  notFoundComponent: StartAdminNotFound,
});

function AdminHotelLayout() {
  return (
    <StartAdminHotelLayoutRoute>
      <Outlet />
    </StartAdminHotelLayoutRoute>
  );
}
