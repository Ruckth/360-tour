import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { BookingFunnel } from "@/components/booking/BookingFunnel";
import { RouteMessages } from "@/components/global/RouteMessages";
import { BookingLoading } from "@/components/loading/RouteLoading";
import type { BookingProperty } from "@/lib/booking/booking";
import { bookingFunnelProps } from "@/lib/booking/page-params";
import { LINK_CARD, previewPicture } from "@/lib/link-preview";
import { firstParam } from "@/lib/page-search";
import { guestHead, guestLocaleContext, guestSearch, validateChatInput, validateGuestLocaleInput } from "../guest/guest-route";
import { loadRouteMessagesServerFn } from "../guest/route-messages";

/** The villa a booking link names, so its preview shows that villa. A villa that can't be read is left out. */
const loadStartBookingVillaServerFn = createServerFn({ method: "GET" })
  .validator(validateChatInput)
  .handler(async ({ data }) => {
    if (!data.property) return null;
    const { getStartVilla } = await import("../villas.server");
    const villa = await getStartVilla(data.property, data.locale).then((read) => read.page?.villa ?? null, () => null);
    return villa ? { slug: data.property, name: villa.name, description: villa.description, image: previewPicture(villa.images) } : null;
  });

/** The villas to draw while the live list is on its way: only what a card shows. None when they can't be read. */
const loadStartBookingVillasServerFn = createServerFn({ method: "GET" })
  .validator(validateGuestLocaleInput)
  .handler(async ({ data }): Promise<BookingProperty[] | null> => {
    const { getStartVillaCatalog } = await import("../villas.server");
    const catalog = await getStartVillaCatalog(data.locale).catch(() => null);
    return catalog && catalog.villas.map((villa) => ({
      ...villa, slug: villa.slug ?? villa.id, images: villa.images?.slice(0, 1), tagline: "", description: "", amenities: [], tourRoomIds: [],
      translations: undefined, source: "live" as const,
    }));
  });

export const Route = createFileRoute("/{-$locale}/booking/")({
  validateSearch: guestSearch,
  beforeLoad: guestLocaleContext,
  // The Good to know panel's text and the invite banner's depend on the locale alone. The villas are read only
  // while the document is made on the server, for its link preview and first picture; moving around the site
  // doesn't wait on them. The villa is read from the address, not `loaderDeps`: the page rewrites it as the
  // guest chooses, and that must not load the page again.
  loader: async ({ context, location }) => {
    const making = typeof document === "undefined";
    const unit = firstParam(location.search, "unit") ?? firstParam(location.search, "property");
    const [goodToKnow, invite, villa, villas] = await Promise.all([
      loadRouteMessagesServerFn({ data: { locale: context.guestLocale, group: "goodToKnow" } }),
      loadRouteMessagesServerFn({ data: { locale: context.guestLocale, group: "invite" } }),
      unit && making
        ? loadStartBookingVillaServerFn({ data: { locale: context.guestLocale, property: unit } })
        : null,
      making ? loadStartBookingVillasServerFn({ data: { locale: context.guestLocale } }) : null,
    ]);
    return { messages: { ...goodToKnow.messages, ...invite.messages }, villa, villas };
  },
  staleTime: Infinity,
  preloadStaleTime: Infinity,
  head: ({ match, matches, loaderData }) => guestHead(matches, (messages) => {
    const unit = firstParam(match.search, "unit") ?? firstParam(match.search, "property");
    const villa = loaderData?.villa?.slug === unit ? loaderData?.villa : undefined;
    const title = villa ? `${villa.name} — ${messages.SEO.bookingTitle}` : messages.SEO.bookingTitle;
    const description = villa?.description || messages.SEO.rootDescription;
    return { title, description, path: "/booking", social: { title, description, image: villa?.image ?? LINK_CARD } };
  }),
  pendingComponent: BookingLoading,
  component: StartBooking,
});

function StartBooking() {
  const { messages, villas } = Route.useLoaderData();
  return (
    <RouteMessages messages={messages}>
      <BookingFunnel {...bookingFunnelProps(Route.useSearch())} villas={villas} />
    </RouteMessages>
  );
}
