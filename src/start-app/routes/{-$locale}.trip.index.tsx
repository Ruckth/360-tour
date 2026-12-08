import { createFileRoute } from "@tanstack/react-router";
import { RouteMessages } from "@/components/global/RouteMessages";
import { FindMyTrip } from "@/components/trip/FindMyTrip";
import { guestHead, guestLocaleContext } from "../guest/guest-route";
import { loadRouteMessagesServerFn } from "../guest/route-messages";

/**
 * Find my trip (shop plan W2a-2): an ordinary public page, not a secret link. Typing the booking email
 * asks the server to email a fresh My trip link; the address travels in the request body only.
 */
export const Route = createFileRoute("/{-$locale}/trip/")({
  beforeLoad: guestLocaleContext,
  loader: ({ context }) =>
    loadRouteMessagesServerFn({ data: { locale: context.guestLocale, group: "findTrip" } }),
  head: ({ matches }) => guestHead(matches, (messages) => ({
    title: messages.FindTrip?.pageTitle,
    description: messages.FindTrip?.intro,
  })),
  component: StartFindTrip,
});

function StartFindTrip() {
  const { messages } = Route.useLoaderData();
  return (
    <RouteMessages messages={messages}>
      <FindMyTrip />
    </RouteMessages>
  );
}
