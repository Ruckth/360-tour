import { createFileRoute } from "@tanstack/react-router";
import type { Id } from "convex/_generated/dataModel";
import { PortalStatementDocument } from "@/components/partners/PortalPayouts";
import { usePageSearchParams } from "@/platform/navigation";

/** A partner's own statement (ใบแจ้งยอด) or, with `?doc=50`, their 50 ทวิ, as print views. */
export const Route = createFileRoute("/partners/statement/$id")({
  component: StartPartnerStatement,
});

function StartPartnerStatement() {
  const { id } = Route.useParams();
  const certificate = usePageSearchParams().get("doc") === "50";
  return <PortalStatementDocument statementId={id as Id<"affiliateStatements">} certificate={certificate} />;
}
