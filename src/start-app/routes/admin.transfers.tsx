import { createFileRoute } from "@tanstack/react-router";
import { TransferChecksView } from "@/components/admin/TransferChecksView";
import { StartAdminViewError } from "../admin/AdminBoundaries";

// W1a guest bank transfers. Its own route chunk; the sidebar link is added with WIRE-1.
export const Route = createFileRoute("/admin/transfers")({
  component: StartAdminTransfersRoute,
  errorComponent: StartAdminViewError,
});

function StartAdminTransfersRoute() {
  return <TransferChecksView />;
}
