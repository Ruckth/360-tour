import { createFileRoute } from "@tanstack/react-router";
import { PortalHome } from "@/components/partners/PortalHome";

export const Route = createFileRoute("/partners/")({
  component: PortalHome,
});
