import { createFileRoute } from "@tanstack/react-router";
import { BookingFunnel } from "@/components/booking/BookingFunnel";
import { RouteMessages } from "@/components/global/RouteMessages";
import { BookingLoading } from "@/components/loading/RouteLoading";
import { bookingFunnelProps } from "@/lib/booking/page-params";
import { guestHead, guestLocaleContext, guestSearch } from "../guest/guest-route";
import { loadRouteMessagesServerFn } from "../guest/route-messages";

export const Route = createFileRoute("/{-$locale}/booking/")({
  validateSearch: guestSearch,
  beforeLoad: guestLocaleContext,
  // The Good to know panel's text and the invite banner's; both depend on the locale alone, so they are fetched once per locale.
  loader: async ({ context }) => {
    const [goodToKnow, invite] = await Promise.all([
      loadRouteMessagesServerFn({ data: { locale: context.guestLocale, group: "goodToKnow" } }),
      loadRouteMessagesServerFn({ data: { locale: context.guestLocale, group: "invite" } }),
    ]);
    return { messages: { ...goodToKnow.messages, ...invite.messages } };
  },
  staleTime: Infinity,
  preloadStaleTime: Infinity,
  head: ({ matches }) => guestHead(matches, (messages) => ({ title: messages.SEO.bookingTitle })),
  pendingComponent: BookingLoading,
  component: StartBooking,
});

function StartBooking() {
  const { messages } = Route.useLoaderData();
  return (
    <RouteMessages messages={messages}>
      <BookingFunnel {...bookingFunnelProps(Route.useSearch())} />
    </RouteMessages>
  );
}
