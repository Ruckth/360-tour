import { createFileRoute } from "@tanstack/react-router";
import { GuestReceipt } from "@/components/receipt/GuestReceipt";
import { guestHead, guestLocaleContext } from "../guest/guest-route";

/**
 * Receipt on phone: the guest's receipt from the QR on the customer display's Paid screen, a
 * secret-link page. The secret is the last path segment. The route policy (guest/secret-route.ts)
 * answers it with private headers (Cache-Control: private, no-store, Referrer-Policy: no-referrer,
 * X-Robots-Tag: noindex, nofollow), keeps Clerk's server check and all tracking away from it, and makes
 * every way in or out a new document. The receipt is read over the Convex socket only, never through a
 * loader or server function. The title is generic: link previews never show the receipt.
 */
export const Route = createFileRoute("/{-$locale}/receipt/$token")({
  beforeLoad: ({ params, location }) => guestLocaleContext({ params, location }),
  head: ({ matches }) => guestHead(matches, (messages) => ({ title: messages.GuestReceipt?.pageTitle })),
  component: StartGuestReceipt,
});

function StartGuestReceipt() {
  const { token } = Route.useParams();
  return <GuestReceipt token={token} />;
}
