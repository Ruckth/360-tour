import { createFileRoute } from "@tanstack/react-router";
import { PortalSettings } from "@/components/partners/PortalSettings";

export const Route = createFileRoute("/partners/settings")({
  component: PortalSettings,
});
