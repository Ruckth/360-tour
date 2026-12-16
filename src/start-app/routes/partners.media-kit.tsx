import { createFileRoute } from "@tanstack/react-router";
import { PortalMediaKit } from "@/components/partners/PortalMediaKit";

export const Route = createFileRoute("/partners/media-kit")({
  component: PortalMediaKit,
});
