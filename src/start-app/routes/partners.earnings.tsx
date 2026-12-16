import { createFileRoute } from "@tanstack/react-router";
import { PortalEarnings } from "@/components/partners/PortalEarnings";

export const Route = createFileRoute("/partners/earnings")({
  component: PortalEarnings,
});
