import { createFileRoute } from "@tanstack/react-router";
import { StockValuationView } from "@/components/stock/StockValuationView";
import { StartAdminViewError } from "../admin/AdminBoundaries";

export const Route = createFileRoute("/admin/stock/valuation")({
  component: StockValuationView,
  errorComponent: StartAdminViewError,
});
