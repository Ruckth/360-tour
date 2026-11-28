import { createFileRoute } from "@tanstack/react-router";
import { CustomerProfile } from "@/components/admin/customers/CustomerProfile";
import { StartAdminViewError } from "../admin/AdminBoundaries";

export const Route = createFileRoute("/admin/customers/$id")({
  component: StartAdminCustomerRoute,
  errorComponent: StartAdminViewError,
});

function StartAdminCustomerRoute() {
  const { id } = Route.useParams();
  return <CustomerProfile key={id} customerId={id} />;
}
