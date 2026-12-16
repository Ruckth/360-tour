import { createFileRoute } from "@tanstack/react-router";
import { PortalCustomers } from "@/components/partners/PortalCustomers";

export const Route = createFileRoute("/partners/customers")({
  component: PortalCustomers,
});
