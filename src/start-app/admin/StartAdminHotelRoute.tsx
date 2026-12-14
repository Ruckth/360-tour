import type { ReactNode } from "react";
import { canOpenResortDesk } from "@/components/admin/admin-access";
import { AdminBookingsView } from "@/components/admin/AdminBookingsView";
import { HotelSectionShell } from "@/components/admin/HotelSectionShell";
import { StayAddOnsCatalogueView } from "@/components/admin/StayAddOnsCatalogueView";
import { useStaffAccess } from "@/components/admin/staff-access";

export function StartAdminHotelLayoutRoute({ children }: { children: ReactNode }) {
  const access = useStaffAccess();
  if (!canOpenResortDesk(access, "bookings")) {
    return <p role="status" className="p-6 text-sm text-muted-foreground">You don’t have access to this resort desk.</p>;
  }
  return <HotelSectionShell>{children}</HotelSectionShell>;
}

export function StartAdminHotelRoute() {
  return <AdminBookingsView />;
}

export function StartAdminHotelStayAddOnsRoute() {
  return <StayAddOnsCatalogueView />;
}
