import { createFileRoute, notFound } from "@tanstack/react-router";
import type { Id } from "convex/_generated/dataModel";
import { StaffPayGate } from "@/components/admin/staff-pay/StaffPayGate";
import { StaffProfile } from "@/components/admin/staff-pay/StaffProfile";
import { StartAdminNotFound, StartAdminViewError } from "../admin/AdminBoundaries";

export const Route = createFileRoute("/admin/staff/profile/$staffId")({
  // URL shape only; the profile's own query decides whether this person exists.
  beforeLoad: ({ params }) => {
    if (!/^[a-z0-9]{8,64}$/i.test(params.staffId)) throw notFound();
  },
  component: StartAdminStaffProfileRoute,
  errorComponent: StartAdminViewError,
  notFoundComponent: StartAdminNotFound,
});

function StartAdminStaffProfileRoute() {
  const { staffId } = Route.useParams();
  return (
    <StaffPayGate>
      <StaffProfile key={staffId} staffId={staffId as Id<"staff">} />
    </StaffPayGate>
  );
}
