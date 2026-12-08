import { createFileRoute } from "@tanstack/react-router";
import { TripPage } from "@/components/trip/TripPage";
import { guestHead, guestLocaleContext } from "../guest/guest-route";

/**
 * My trip (shop plan W2a-1): a secret-link page. The secret is the last path segment. The route policy
 * (guest/secret-route.ts) answers it with private headers, keeps Clerk's server check and all tracking
 * away from it, and makes every way in or out a new document. The page reads the stay over the Convex
 * socket only, never through a loader or server function, so the secret is in no request URL but the
 * page's own. The title is generic: link previews never show the stay.
 */
export const Route = createFileRoute("/{-$locale}/trip/$token")({
  beforeLoad: ({ params, location }) => guestLocaleContext({ params, location }),
  head: ({ matches }) => guestHead(matches, (messages) => ({ title: messages.Trip?.pageTitle })),
  component: StartTrip,
});

function StartTrip() {
  const { token } = Route.useParams();
  return <TripPage token={token} />;
}
