import { useTranslations } from "@/platform/intl";
import { Anchor, Bell, Car, Check, Heart, Sparkles, Sun, Utensils, Waves } from "lucide-react";
import { HomeHero } from "@/components/home/HomeHero";
import { HomeQuickBooking } from "@/components/home/HomeQuickBooking";
import { LocationMapPreview } from "@/components/home/LocationMapPreview";
import { VillaCard } from "@/components/home/VillaCard";
import { ReviewCarousel } from "@/components/social/ReviewCarousel";
import { ButtonLink } from "@/components/ui/button";
import { localizeHref, type Locale } from "@/i18n/routing";
import { buildEmailHref } from "@/lib/contact-links";
import type { Review } from "@/lib/data/reviews";
import {
  getLocalizedPropertyTagline,
  getLocalizedResort,
  getLocationBullets,
  getLocationImageAlt,
  type PublicMessages,
} from "@/lib/i18n/public-content";
import type { PublicVilla } from "@/lib/villas";
import { FREE_ARRIVAL_PICKUP_MIN_NIGHTS, maxDirectDiscount } from "convex/shared/guestPolicy";

const amenityIcons = {
  waves: Waves,
  sparkles: Sparkles,
  utensils: Utensils,
  car: Car,
  bell: Bell,
  sun: Sun,
  heart: Heart,
  anchor: Anchor,
};

/** Stats computed from live villas and real reviews; rating stats are hidden until reviews exist. */
export function resortHighlights(
  villas: PublicVilla[],
  labels: { villaTypes: string; guestRating: string; reviews: string; directSavings: string },
) {
  const reviewCount = villas.reduce((sum, villa) => sum + (villa.rating?.count ?? 0), 0);
  const ratingTotal = villas.reduce((sum, villa) => sum + (villa.rating ? villa.rating.average * villa.rating.count : 0), 0);
  const maxDiscount = maxDirectDiscount(villas);
  return [
    { stat: String(villas.length), label: labels.villaTypes },
    reviewCount ? { stat: (ratingTotal / reviewCount).toFixed(1), label: labels.guestRating } : null,
    reviewCount ? { stat: String(reviewCount), label: labels.reviews } : null,
    maxDiscount ? { stat: `${maxDiscount / 100}%`, label: labels.directSavings } : null,
  ].filter((item): item is { stat: string; label: string } => item !== null);
}

/**
 * The booking call to action (W11): a saving only off our own standard rate, from the live villas'
 * largest direct discount (OTA comparisons need checked OTA rates and stay on the villa pages), and
 * the airport pickup rule.
 */
export function DirectPitch({ villas }: { villas: readonly Pick<PublicVilla, "directDiscountPercent">[] }) {
  const policy = useTranslations("GuestPolicy");
  const maxDiscount = maxDirectDiscount(villas);
  return <>
    {maxDiscount ? policy("homePitch.save", { percent: maxDiscount / 100 }) : policy("homePitch.noSave")}{" "}
    {policy("homePitch.pickup", { nights: FREE_ARRIVAL_PICKUP_MIN_NIGHTS })}
  </>;
}

/**
 * Home page contents shared by the Next page and the Start route. Synchronous and hook-light
 * (only `useTranslations`), so it still renders as a Next server component. Callers pass the
 * active locale's messages and the live catalog villas/featured reviews.
 */
export function HomeView({
  locale,
  messages,
  villas,
  reviews,
}: {
  locale: Locale;
  messages: PublicMessages;
  villas: PublicVilla[];
  reviews: Review[];
}) {
  const t = useTranslations("Home");
  const nav = useTranslations("Nav");
  const footer = useTranslations("Footer");
  const resort = getLocalizedResort(messages);
  const enquirySubject = footer("enquirySubject", { resortName: resort.name });
  const enquiryBody = footer("enquiryBody", { resortName: resort.name });
  const villaItems = villas.map((property) => ({
    property,
    // Decorative bundled line; dropped once an admin rewrites the villa copy.
    storyTagline: property.contentEditedAt ? undefined : getLocalizedPropertyTagline(property.id, messages),
  }));
  const highlights = resortHighlights(villas, messages.Resort.highlights);
  const locationBullets = getLocationBullets(messages);

  return (
    <>
      <HomeHero />
      <HomeQuickBooking />

      <section id="about" className="pb-20 pt-8 md:pb-28 md:pt-12">
        <div className="mx-auto max-w-7xl px-5 md:px-8">
          <div className="mx-auto max-w-3xl text-center">
            <p className="text-xs font-semibold uppercase tracking-[0.25em] text-gold md:text-sm">
              {t("welcome")}
            </p>
            <h1 className="mt-3 font-serif text-3xl font-semibold text-foreground md:text-4xl lg:text-5xl">
              {t("sanctuaryTitle")}
            </h1>
            <p className="mx-auto mt-5 max-w-2xl text-sm leading-relaxed text-muted-foreground md:mt-6 md:text-base">
              {resort.description}
            </p>
          </div>
          <div className="mt-14 grid grid-cols-2 gap-6 md:grid-cols-4 md:gap-8">
            {highlights.map((highlight) => (
              <div key={highlight.label} className="text-center">
                <p className="font-serif text-3xl font-semibold text-foreground md:text-4xl">
                  {highlight.stat}
                </p>
                <p className="mt-1 text-xs font-medium uppercase tracking-wider text-muted-foreground md:text-sm">
                  {highlight.label}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section id="villas" className="bg-muted/40 py-20 md:py-28">
        <div className="mx-auto max-w-7xl px-5 md:px-8">
          <div className="mb-12 text-center md:mb-16">
            <p className="text-xs font-semibold uppercase tracking-[0.25em] text-gold md:text-sm">
              {t("accommodations")}
            </p>
            <h2 className="mt-3 font-serif text-3xl font-semibold text-foreground md:text-4xl lg:text-5xl">
              {t("ourVillas")}
            </h2>
            <p className="mx-auto mt-4 max-w-lg text-sm text-muted-foreground md:text-base">
              {t("villasIntro")}
            </p>
          </div>
          <div className="grid gap-6 md:grid-cols-2 md:gap-8 lg:gap-10 2xl:grid-cols-3">
            {villaItems.map(({ property, storyTagline }) => (
              <VillaCard key={property.id} property={property} storyTagline={storyTagline} />
            ))}
          </div>
        </div>
      </section>

      <section id="amenities" className="py-20 md:py-28">
        <div className="mx-auto max-w-7xl px-5 md:px-8">
          <div className="mx-auto mb-12 max-w-3xl text-center md:mb-16">
            <p className="text-xs font-semibold uppercase tracking-[0.25em] text-gold md:text-sm">
              {t("experience")}
            </p>
            <h2 className="mt-3 font-serif text-3xl font-semibold text-foreground md:text-4xl lg:text-5xl">
              {t("amenitiesTitle")}
            </h2>
            <p className="mx-auto mt-4 max-w-lg text-sm text-muted-foreground md:text-base">
              {t("amenitiesIntro")}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4 md:gap-6">
            {resort.amenities.map((amenity) => {
              const Icon = amenityIcons[amenity.icon as keyof typeof amenityIcons] ?? Sparkles;
              return (
                <div
                  key={amenity.name}
                  className="rounded-xl border border-border bg-card p-5 text-center transition hover:shadow-md md:p-6"
                >
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-gold/10">
                    <Icon className="h-5 w-5 text-gold" />
                  </div>
                  <p className="mt-3 text-sm font-medium text-foreground">
                    {amenity.name}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {reviews.length > 0 ? (
        <section id="reviews" className="bg-muted/40 py-20 md:py-28">
          <div className="mx-auto max-w-7xl px-5 md:px-8">
            <div className="mx-auto mb-12 max-w-3xl text-center md:mb-16">
              <p className="text-xs font-semibold uppercase tracking-[0.25em] text-gold md:text-sm">
                {t("testimonials")}
              </p>
              <h2 className="mt-3 font-serif text-3xl font-semibold text-foreground md:text-4xl lg:text-5xl">
                {t("reviewsTitle")}
              </h2>
              <p className="mx-auto mt-4 max-w-lg text-sm text-muted-foreground md:text-base">
                {t("reviewsIntro", { resortName: resort.name })}
              </p>
            </div>
            <ReviewCarousel reviews={reviews} />
          </div>
        </section>
      ) : null}

      <section className="py-20 md:py-28">
        <div className="mx-auto max-w-7xl px-5 md:px-8">
          <div className="grid items-center gap-10 md:grid-cols-2 md:gap-16">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.25em] text-gold md:text-sm">
                {t("location")}
              </p>
              <h2 className="mt-3 font-serif text-3xl font-semibold text-foreground md:text-4xl">
                {resort.location}
              </h2>
              <p className="mt-4 text-sm leading-relaxed text-muted-foreground md:text-base">
                {t("locationCopy", { resortName: resort.name })}
              </p>
              <ul className="mt-6 space-y-3">
                {locationBullets.map((item) => (
                  <li key={item} className="flex items-center gap-3 text-sm text-foreground">
                    <Check className="h-4 w-4 flex-shrink-0 text-gold" />
                    {item}
                  </li>
                ))}
              </ul>
            </div>
            <LocationMapPreview
              resortName={resort.name}
              location={resort.location}
              address={resort.address}
              imageAlt={getLocationImageAlt(messages)}
              openInMapsLabel={t("openInMaps")}
              showInteractiveMapLabel={t("showInteractiveMap")}
            />
          </div>
        </div>
      </section>

      <section id="contact" className="bg-navy py-20 text-white dark:bg-card md:py-28">
        <div className="mx-auto max-w-3xl px-5 text-center md:px-6">
          <p className="text-xs font-semibold uppercase tracking-[0.25em] text-white/50">
            {t("beginStay")}
          </p>
          <h2 className="mt-3 font-serif text-3xl font-semibold text-white md:text-4xl lg:text-5xl">
            {t("readyTitle", { resortName: resort.name })}
          </h2>
          <p className="mt-4 text-sm text-white/70 md:text-lg">
            <DirectPitch villas={villas} />
          </p>
          <div className="mt-8 flex flex-col items-center gap-3 sm:flex-row sm:justify-center md:mt-10 md:gap-4">
            <ButtonLink href={localizeHref("/booking", locale)} variant="gold" className="w-full sm:w-auto">
              {nav("book")}
            </ButtonLink>
            <a
              href={buildEmailHref(resort.contactEmail, enquiryBody, enquirySubject)}
              className="inline-flex w-full items-center justify-center rounded-lg border border-white/25 px-8 py-3.5 text-sm font-semibold text-white transition hover:bg-white/10 sm:w-auto"
            >
              {t("contactUs")}
            </a>
          </div>
        </div>
      </section>
    </>
  );
}
