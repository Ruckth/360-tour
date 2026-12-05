"use client";

import { stayRangeMoney } from "@/components/booking/StayRangeSummary";
import { calculateStayRange } from "convex/shared/stayRange";
import { satangToBaht } from 'convex/shared/money';
import { calculateDirectQuote } from 'convex/shared/pricing';

import dynamic from "@/platform/dynamic";
import Link from "@/platform/link";
import { useHydrated } from "@/platform/hydration";
import { ChevronLeft, ChevronRight, Globe2, Users } from "lucide-react";
import { useLocale, useTranslations } from "@/platform/intl";
import { useState } from "react";
import { useTourOpener } from "@/lib/interaction/use-modal-focus";
import { PropertyImage } from "@/components/property/PropertyImage";
import { StarRating } from "@/components/social/StarRating";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { resort } from "@/lib/data/resort-config";
import { defaultLocale, isLocale, localizeHref } from "@/i18n/routing";
import { currencyPrefix, type PublicVilla } from "@/lib/villas";
import { clampIndex, isHorizontalSwipe, swipeDirection, type SwipePoint } from "@/lib/interaction/swipe";
import { loadTourViewer, preloadTourViewer } from "@/lib/tour/preload";
import { cn } from "@/lib/utils";
import { useTourOpenTiming } from "@/lib/tour/use-tour-open-timing";

const TourViewer = dynamic(
  loadTourViewer,
  { ssr: false },
);

function shouldRenderGalleryImage(imageIndex: number, activeIndex: number, total: number) {
  return Math.abs(imageIndex - activeIndex) <= 1 || total <= 2;
}

export function VillaCard({
  property,
  storyTagline,
}: {
  property: PublicVilla;
  storyTagline?: string;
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
  const images = property.images.length ? property.images : [resort.heroImage];
  const hasMultiple = images.length > 1;
  const range = property.rangedPrice && calculateStayRange(property.rangedPrice, property, 1);
  const directQuote = calculateDirectQuote(
    {
      pricePerNight: property.pricePerNight,
      directDiscountPercent: property.directDiscountPercent,
      currency: property.currency,
    },
    1,
  );
  const hasDirectDiscount =
    !range && property.directDiscountPercent > 0 && directQuote.directTotal < property.pricePerNight;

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
                  alt={`${property.name} photo ${imageIndex + 1}`}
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
          {hasDirectDiscount ? (
            <span className="flex flex-wrap gap-x-1 text-[10px] font-normal text-white/75 md:text-xs">
              <span>{pricingT("standardRate")}</span>
              <s>{currencyPrefix(property.currency)}{satangToBaht(property.pricePerNight).toLocaleString(locale)}</s>
            </span>
          ) : null}
          <span className="flex flex-wrap items-baseline gap-x-1">
            {hasDirectDiscount ? (
              <span className="text-[10px] font-medium text-gold-light">{t("directRate")}</span>
            ) : null}
            {range ? stayRangeMoney(property.currency, range.minimumTotal, range.maximumTotal, locale) : `${currencyPrefix(property.currency)}${satangToBaht(directQuote.directTotal).toLocaleString(locale)}`}
            <span className="text-[10px] font-normal text-white/75 md:text-xs">{t("perNight")}</span>
          </span>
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
        {property.rating ? (
          <div className="mt-1.5">
            <StarRating
              rating={property.rating.average}
              size="sm"
              showValue
              reviewCount={property.rating.count}
            />
          </div>
        ) : null}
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
            href={localizeHref(`/booking?unit=${encodeURIComponent(property.id)}`, locale)}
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
