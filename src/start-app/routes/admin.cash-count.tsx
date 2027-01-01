import { createFileRoute } from "@tanstack/react-router";
import { CashCountView } from "@/components/admin/cash-count/CashCountView";
import { StartAdminViewError } from "../admin/AdminBoundaries";

// The end-of-day count: reached from the till's ⋯ menu and from Today, not from the menu (admin-routes.ts).
export const Route = createFileRoute("/admin/cash-count")({
  component: CashCountView,
  errorComponent: StartAdminViewError,
});
