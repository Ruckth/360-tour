import { createFileRoute } from "@tanstack/react-router";
import { GuestPayPage } from "@/components/pay/GuestPayPage";
import { guestHead, guestLocaleContext } from "../guest/guest-route";

/**
 * Private guest bill payment page (shop plan W1b-3): a secret-link page. The secret is the last
 * path segment. The route policy (guest/secret-route.ts) answers it with private headers
 * (Cache-Control: private, no-store, Referrer-Policy: no-referrer, X-Robots-Tag: noindex, nofollow),
 * keeps Clerk's server check and all tracking away from it, and makes every way in or out a new
 * document. Reads go over the Convex socket only, never through a route loader or server function.
 * The title is generic: link previews never reveal bill or guest details.
 */
export const Route = createFileRoute("/{-$locale}/pay/$token")({
  beforeLoad: ({ params, location }) => guestLocaleContext({ params, location }),
  head: ({ matches }) => guestHead(matches, (messages) => ({ title: messages.GuestPay?.pageTitle })),
  component: StartGuestPay,
});

function StartGuestPay() {
  const { token } = Route.useParams();
  return <GuestPayPage token={token} />;
}
