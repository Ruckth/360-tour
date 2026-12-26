import { createFileRoute, notFound } from "@tanstack/react-router";
import VisitRoute from "@/components/admin/customer-visit/VisitRoute";
import { useStaffAccess } from "@/components/admin/staff-access";
import { parseVisitKey } from "convex/shared/visitKey";
import { StartAdminNotFound, StartAdminViewError } from "../admin/AdminBoundaries";

/** A visit without a linked customer. Not there while the visit page is off. */
export const Route = createFileRoute("/admin/customers/visit/$key")({
  beforeLoad: ({ params }) => {
    if (!parseVisitKey(params.key)) throw notFound();
  },
  component: StartAdminVisitRoute,
  errorComponent: StartAdminViewError,
});

function StartAdminVisitRoute() {
  const { key } = Route.useParams();
  const missing = <StartAdminNotFound />;
  if (!useStaffAccess().customerSwitches?.visit) return missing;
  return <VisitRoute customerId={null} visit={key}>{missing}</VisitRoute>;
}
