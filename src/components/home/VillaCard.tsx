import { calculateStayRange } from "convex/shared/stayRange";
import { calculateDirectQuote } from 'convex/shared/pricing';

import { ClientOnly, useHydrated } from "@tanstack/react-router";
import Link from "@/platform/link";
import { ChevronLeft, ChevronRight, Globe2, Users } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { lazy, Suspense, useState, type ComponentProps } from "react";
import { useTourOpener } from "@/lib/interaction/use-modal-focus";
import { PropertyImage } from "@/components/property/PropertyImage";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { nightsBetweenIso } from "@/lib/booking/dates";
import { useStayDates, villaBookingPath } from "@/lib/booking/stay-dates";
import { defaultLocale, isLocale, localizeHref } from "@/i18n/routing";
import { type PublicVilla } from "@/lib/villas";
import { formatMoney, formatMoneyRange } from "@/shared/format";
import { clampIndex, isHorizontalSwipe, swipeDirection, type SwipePoint } from "@/lib/interaction/swipe";
import { loadTourViewer, preloadTourViewer } from "@/lib/tour/preload";
import { cn } from "@/lib/utils";
import { useTourOpenTiming } from "@/lib/tour/use-tour-open-timing";

const LazyTourViewer = lazy(() => loadTourViewer().then((component) => ({ default: component })));

function TourViewer(props: ComponentProps<typeof LazyTourViewer>) {
  return (
    <ClientOnly fallback={null}>
      <Suspense fallback={null}>
        <LazyTourViewer {...props} />
      </Suspense>
    </ClientOnly>
  );
}

function shouldRenderGalleryImage(imageIndex: number, activeIndex: number, total: number) {
  return Math.abs(imageIndex - activeIndex) <= 1 || total <= 2;
}

export function VillaCard({
  property,
  storyTagline,
  booked = false,
}: {
  property: PublicVilla;
  storyTagline?: string;
  /** Taken on at least one of the guest's chosen nights. */
  booked?: boolean;
}) {
  const hydrated = useHydrated();
  const t = useTranslations("Villa");
  const pricingT = useTranslations("Pricing");
  const a11y = useTranslations("A11y");
  const activeLocale = useLocale();
  const locale = isLocale(activeLocale) ? activeLocale : defaultLocale;
  const [index, setIndex] = useState(0);
  const [dragStart, setDragStart] = useState<SwipePoint | null>(null);
  const [showTour, setShowTour] = useState(false);
  const rememberTourOpener = useTourOpener(showTour);
  const { begin, cancel, finish } = useTourOpenTiming(false);
  // No photo shows the plain placeholder, never a stock picture of somewhere else.
  const images = property.images.length ? property.images : [""];
  const hasMultiple = images.length > 1;
  const bookingT = useTranslations("Booking");
  const dates = useStayDates();
  // With both dates picked the card shows the whole stay; otherwise one night.
  const nights = dates.checkOut ? nightsBetweenIso(dates.checkIn, dates.checkOut) : 0;
  const range = property.rangedPrice && calculateStayRange(property.rangedPrice, property, nights || 1);
  const directQuote = calculateDirectQuote(
    {
      pricePerNight: property.pricePerNight,
      directDiscountPercent: property.directDiscountPercent,
      currency: property.currency,
    },
    nights || 1,
  );
  const hasDirectDiscount =
    !range && property.directDiscountPercent > 0 && directQuote.directTotal < directQuote.subtotal;

  function goTo(next: number) {
    setIndex(clampIndex(next, images.length));
  }

  function completeSwipe(clientX: number, clientY: number) {
    if (!dragStart || !hasMultiple) return;
    const end = { x: clientX, y: clientY };
    if (isHorizontalSwipe(dragStart, end, 36)) {
      goTo(index + swipeDirection(dragStart, end));
    }
    setDragStart(null);
  }

  return (
    <article className="group overflow-hidden rounded-2xl border border-border bg-card shadow-sm transition-all duration-500 hover:-translate-y-1 hover:shadow-xl">
      <div className="relative aspect-[4/3] overflow-hidden bg-muted">
        <div
          className="flex h-full select-none transition-transform duration-500 ease-out"
          style={{ transform: `translateX(-${index * 100}%)`, touchAction: "pan-y" }}
          onPointerDown={(event) => setDragStart({ x: event.clientX, y: event.clientY })}
          onPointerUp={(event) => completeSwipe(event.clientX, event.clientY)}
          onPointerCancel={() => setDragStart(null)}
        >
          {images.map((src, imageIndex) => (
            <div key={src} className="relative h-full w-full flex-shrink-0">
              {shouldRenderGalleryImage(imageIndex, index, images.length) ? (
                <PropertyImage
                  src={src}
                  fallbackImages={images}
                  alt={src ? `${property.name} photo ${imageIndex + 1}` : property.name}
                  name={property.name}
                  imgClassName="transition-transform duration-700 group-hover:scale-105"
                  sizes="(min-width: 1280px) 33vw, (min-width: 768px) 50vw, 100vw"
                />
              ) : null}
            </div>
          ))}
        </div>
        <div className="absolute inset-x-0 bottom-0 h-24 bg-gradient-to-t from-black/55 via-black/15 to-transparent" />
        <div
          data-testid="villa-card-rate"
          className="absolute inset-x-3 bottom-3 ml-auto flex w-fit max-w-[calc(100%-1.5rem)] flex-wrap items-baseline justify-end gap-x-2 gap-y-0.5 rounded-lg bg-navy/90 px-3 py-1 text-xs font-semibold text-white backdrop-blur-sm md:text-sm"
        >
          {booked ? <span>{bookingT("legendBooked")}</span> : <>
          {hasDirectDiscount ? (
            <span className="flex flex-wrap gap-x-1 text-[10px] font-normal text-white/75 md:text-xs">
              <span>{pricingT("standardRate")}</span>
              <s>{formatMoney(directQuote.subtotal, property.currency, { locale })}</s>
            </span>
          ) : null}
          <span className="flex flex-wrap items-baseline gap-x-1">
            {hasDirectDiscount ? (
              <span className="text-[10px] font-medium text-gold-light">{t("directRate")}</span>
            ) : null}
            {range ? formatMoneyRange(range.minimumTotal, range.maximumTotal, property.currency, { locale }) : formatMoney(directQuote.directTotal, property.currency, { locale })}
            <span className="text-[10px] font-normal text-white/75 md:text-xs">{nights ? pricingT("forNights", { count: nights }) : t("perNight")}</span>
          </span>
          </>}
        </div>

        {hasMultiple ? (
          <>
            <div className="absolute bottom-3 left-3 z-10 flex gap-1.5">
              {images.map((src, dotIndex) => (
                <button
                  key={`${src}-${dotIndex}`}
                  type="button"
                  onClick={() => goTo(dotIndex)}
                  aria-current={index === dotIndex ? "true" : undefined}
                  className={cn(
                    "h-2 rounded-full transition-all",
                    index === dotIndex ? "w-6 bg-white" : "w-2 bg-white/45 hover:bg-white/70",
                  )}
                  aria-label={a11y("showPhoto", { index: dotIndex + 1 })}
                />
              ))}
            </div>
            <button
              type="button"
              onClick={() => goTo(index - 1)}
              aria-label={a11y("previousPhoto")}
              className="absolute left-3 top-1/2 z-10 hidden h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-background/90 text-foreground opacity-0 shadow-lg transition hover:bg-background focus-visible:opacity-100 group-hover:opacity-100 md:flex"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={() => goTo(index + 1)}
              aria-label={a11y("nextPhoto")}
              className="absolute right-3 top-1/2 z-10 hidden h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-background/90 text-foreground opacity-0 shadow-lg transition hover:bg-background focus-visible:opacity-100 group-hover:opacity-100 md:flex"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          </>
        ) : null}
      </div>

      <div className="p-5 md:p-7">
        <h3 className="font-serif text-xl font-semibold text-card-foreground md:text-2xl">
          {/* No preload: the room page loads from the server per villa, and a pointer crossing the list would load each. */}
          <Link
            href={localizeHref(`/rooms/${property.id}`, locale)}
            preload={false}
            className="inline-flex min-h-11 items-center gap-1 rounded-sm underline decoration-border underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-ring"
          >
            {property.name}
            <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
          </Link>
        </h3>
        <p className="mt-2 text-sm text-muted-foreground">{property.tagline}</p>
        {storyTagline ? (
          <p className="mt-2 font-serif text-sm italic text-muted-foreground/70">
            {storyTagline}
          </p>
        ) : null}

        <div className="mt-4 flex flex-wrap gap-2">
          <Badge variant="gold">
            <Users className="h-4 w-4" />
            {t("guests", { count: property.maxGuests })}
          </Badge>
          <Badge variant="gold">
            {t("bedroomsShort", { count: property.bedrooms })}
          </Badge>
          <Badge variant="gold">
            {t("bathroomsShort", { count: property.bathrooms })}
          </Badge>
          <Badge variant="gold">
            {property.area} m²
          </Badge>
        </div>

        <div className="mt-5 flex flex-wrap gap-2">
          <ButtonLink
            href={localizeHref(villaBookingPath(property.id, dates), locale)}
            className="min-h-11 flex-1"
          >
            {t("bookDirect")}
          </ButtonLink>
          <Button
            type="button"
            disabled={!hydrated}
            aria-haspopup="dialog"
            onClick={(event) => {
              rememberTourOpener(event.currentTarget);
              begin();
              setShowTour(true);
            }}
            onFocus={preloadTourViewer}
            onPointerEnter={preloadTourViewer}
            onTouchStart={preloadTourViewer}
            variant="outline"
            className="min-h-11 flex-1"
          >
            <Globe2 className="h-4 w-4" />
            {t("explore360")}
          </Button>
        </div>
      </div>
      {showTour ? <TourViewer property={property} onReady={finish} onClose={() => { cancel(); setShowTour(false); }} /> : null}
    </article>
  );
}
