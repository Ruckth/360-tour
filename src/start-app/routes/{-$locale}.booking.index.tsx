import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { BookingFunnel } from "@/components/booking/BookingFunnel";
import { RouteMessages } from "@/components/global/RouteMessages";
import { BookingLoading } from "@/components/loading/RouteLoading";
import { bookingFunnelProps } from "@/lib/booking/page-params";
import { LINK_CARD, previewPicture } from "@/lib/link-preview";
import { firstParam } from "@/lib/page-search";
import { guestHead, guestLocaleContext, guestSearch, validateChatInput } from "../guest/guest-route";
import { loadRouteMessagesServerFn } from "../guest/route-messages";

/** The villa a booking link names, so its preview shows that villa. A villa that can't be read is left out. */
const loadStartBookingVillaServerFn = createServerFn({ method: "GET" })
  .validator(validateChatInput)
  .handler(async ({ data }) => {
    if (!data.property) return null;
    const { getStartVilla } = await import("../villas.server");
    const villa = await getStartVilla(data.property, data.locale).then((read) => read.page?.villa ?? null, () => null);
    return villa ? { name: villa.name, description: villa.description, image: previewPicture(villa.images) } : null;
  });

export const Route = createFileRoute("/{-$locale}/booking/")({
  validateSearch: guestSearch,
  beforeLoad: guestLocaleContext,
  loaderDeps: ({ search }) => ({ unit: firstParam(search, "unit") ?? firstParam(search, "property") }),
  // The Good to know panel's text and the invite banner's depend on the locale alone. The villa is read only
  // while the document is made on the server, for its link preview; moving around the site doesn't wait on it.
  loader: async ({ context, deps }) => {
    const [goodToKnow, invite, villa] = await Promise.all([
      loadRouteMessagesServerFn({ data: { locale: context.guestLocale, group: "goodToKnow" } }),
      loadRouteMessagesServerFn({ data: { locale: context.guestLocale, group: "invite" } }),
      deps.unit && typeof document === "undefined"
        ? loadStartBookingVillaServerFn({ data: { locale: context.guestLocale, property: deps.unit } })
        : null,
    ]);
    return { messages: { ...goodToKnow.messages, ...invite.messages }, villa };
  },
  staleTime: Infinity,
  preloadStaleTime: Infinity,
  head: ({ matches, loaderData }) => guestHead(matches, (messages) => {
    const villa = loaderData?.villa;
    const title = villa ? `${villa.name} — ${messages.SEO.bookingTitle}` : messages.SEO.bookingTitle;
    const description = villa?.description || messages.SEO.rootDescription;
    return { title, description, path: "/booking", social: { title, description, image: villa?.image ?? LINK_CARD } };
  }),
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
