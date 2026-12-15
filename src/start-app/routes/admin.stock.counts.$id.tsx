import { createFileRoute } from "@tanstack/react-router";
import { CountSheet } from "@/components/stock/CountSheet";
import { StartAdminViewError } from "../admin/AdminBoundaries";

export const Route = createFileRoute("/admin/stock/counts/$id")({
  component: StartAdminStockCountRoute,
  errorComponent: StartAdminViewError,
});

function StartAdminStockCountRoute() {
  const { id } = Route.useParams();
  return <CountSheet sessionId={id} />;
}
