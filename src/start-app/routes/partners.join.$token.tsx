import { createFileRoute } from "@tanstack/react-router";
import { PartnerJoin } from "@/components/partners/PartnerJoin";

/**
 * A partner's invite link, a secret-link page. The route policy (guest/secret-route.ts)
 * answers it with private, noindex, no-referrer headers and keeps Clerk's server check away from it.
 */
export const Route = createFileRoute("/partners/join/$token")({
  component: StartPartnerJoin,
});

function StartPartnerJoin() {
  const { token } = Route.useParams();
  return <PartnerJoin token={token} />;
}
