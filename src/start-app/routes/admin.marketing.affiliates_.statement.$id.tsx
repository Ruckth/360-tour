import { createFileRoute } from "@tanstack/react-router";
import { StatementPrintPage } from "@/components/admin/marketing/affiliates/StatementPrintPage";
import { usePageSearchParams } from "@/platform/navigation";
import { StartAdminViewError } from "../admin/AdminBoundaries";

/**
 * The finance print view of a partner statement and its 50 ทวิ (`all?period=` prints a
 * whole run). Not nested in the Affiliates page, so it renders alone inside the Marketing layout.
 */
export const Route = createFileRoute("/admin/marketing/affiliates_/statement/$id")({
  component: StartAdminAffiliateStatementRoute,
  errorComponent: StartAdminViewError,
});

function StartAdminAffiliateStatementRoute() {
  const { id } = Route.useParams();
  const period = usePageSearchParams().get("period");
  return <StatementPrintPage id={id} period={period} />;
}
