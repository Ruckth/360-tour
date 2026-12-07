import { createFileRoute } from "@tanstack/react-router";
import { FindMyTrip } from "@/components/trip/FindMyTrip";
import { guestHead, guestLocaleContext } from "../guest/guest-route";

/**
 * Find my trip (shop plan W2a-2): an ordinary public page, not a secret link. Typing the booking email
 * asks the server to email a fresh My trip link; the address travels in the request body only.
 */
export const Route = createFileRoute("/{-$locale}/trip/")({
  beforeLoad: guestLocaleContext,
  head: ({ matches }) => guestHead(matches, (messages) => ({ title: messages.FindTrip.pageTitle, description: messages.FindTrip.intro })),
  component: FindMyTrip,
});
