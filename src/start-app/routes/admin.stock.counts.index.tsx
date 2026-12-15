import { createFileRoute } from "@tanstack/react-router";
import { StockCountsView } from "@/components/stock/StockCountsView";
import { StartAdminViewError } from "../admin/AdminBoundaries";

export const Route = createFileRoute("/admin/stock/counts/")({
  component: StockCountsView,
  errorComponent: StartAdminViewError,
});
