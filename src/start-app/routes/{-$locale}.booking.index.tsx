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
  // Only the Good to know panel's text; it depends on the locale alone, so it is fetched once per locale.
  loader: ({ context }) =>
    loadRouteMessagesServerFn({ data: { locale: context.guestLocale, group: "goodToKnow" } }),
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
