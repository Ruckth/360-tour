import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { GuestResults } from "@/components/results/GuestResults";
import { loadHealthMessages, type HealthMessages } from "@/lib/health-messages";
import { guestLocaleContext } from "../guest/guest-route";

/**
 * The customer's own health results, a secret-link page made by staff (visits/health:share). The secret
 * is the last path segment. As /receipt/$token: private headers, no Clerk check, no tracking, a new
 * document for every way in or out (guest/secret-route.ts). The results are read over the Convex socket
 * only, never through a loader or server function; the page fetches its own words. The title is the
 * site's. Before HEALTH_RECORDS_ENABLED goes on, the host's request logs must drop /results/ paths.
 */
export const Route = createFileRoute("/{-$locale}/results/$token")({
  beforeLoad: ({ params, location }) => guestLocaleContext({ params, location }),
  component: StartGuestResults,
});

function StartGuestResults() {
  const { token } = Route.useParams();
  const { guestLocale } = Route.useRouteContext();
  const [messages, setMessages] = useState<HealthMessages | null>(null);
  useEffect(() => {
    let current = true;
    void loadHealthMessages(guestLocale).then((loaded) => { if (current) setMessages(loaded); });
    return () => { current = false; };
  }, [guestLocale]);
  return messages ? <GuestResults token={token} locale={guestLocale} messages={messages} /> : null;
}
