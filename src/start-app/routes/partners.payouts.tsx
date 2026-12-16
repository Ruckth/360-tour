import { createFileRoute } from "@tanstack/react-router";
import { PortalPayouts } from "@/components/partners/PortalPayouts";

export const Route = createFileRoute("/partners/payouts")({
  component: PortalPayouts,
});
