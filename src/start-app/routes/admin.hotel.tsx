import { createFileRoute, Outlet } from "@tanstack/react-router";
import { canOpenResortDesk } from "@/components/admin/admin-access";
import { HotelSectionShell } from "@/components/admin/HotelSectionShell";
import { useStaffAccess } from "@/components/admin/staff-access";
import { StartAdminNotFound, StartAdminViewError } from "../admin/AdminBoundaries";

export const Route = createFileRoute("/admin/hotel")({
  component: StartAdminHotelLayoutRoute,
  errorComponent: StartAdminViewError,
  notFoundComponent: StartAdminNotFound,
});

function StartAdminHotelLayoutRoute() {
  const access = useStaffAccess();
  if (!canOpenResortDesk(access, "bookings")) {
    return <p role="status" className="p-6 text-sm text-muted-foreground">You don’t have access to this resort desk.</p>;
  }
  return (
    <HotelSectionShell>
      <Outlet />
    </HotelSectionShell>
  );
}
