import { api } from "convex/_generated/api";
import { useQuery } from "convex/react";
import Link from "@/platform/link";
import { useLocale, useTranslations } from "use-intl";
import { localizeHref } from "@/i18n/routing";
import { usePathname } from "@/platform/navigation";
import type { AppHref } from "@/platform/href";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { useInitialContactFacts, useResortContact } from "@/components/global/ResortContact";
import { GoogleReviewLink, useGoogleReviewLinks } from "@/components/social/GoogleReviewLink";
import { buildEmailHref, buildLineHref, buildWhatsAppHref } from "@/lib/contact-links";
import { getLocalizedResort } from "@/lib/i18n/public-content";
import { usePublicMessages } from "@/lib/i18n/use-public-messages";

/** "My trip" opens Find my trip only while it can email a link (`guestTripRecovery`, which needs `guestTripView`). */
function MyTripLink({ href, label }: { href: AppHref; label: string }) {
  const findTrip = useQuery(api.bookings.tripRecovery.status, {});
  return findTrip?.available === true ? <Link className="transition hover:text-foreground" href={href}>{label}</Link> : null;
}

/** "FAQ" only while the owner's `guestFaq` switch is on: /faq answers 404 otherwise. */
function FaqLink({ href, label }: { href: AppHref; label: string }) {
  const profile = useQuery(api.settings.settings.publicProfile, {});
  return profile?.guestFaq === true ? <Link className="transition hover:text-foreground" href={href}>{label}</Link> : null;
}

/** "Read our reviews on Google" only while the owner's `googleReviewLink` switch is on. */
function ReviewsLink() {
  const reviews = useGoogleReviewLinks();
  return <GoogleReviewLink href={reviews?.readUrl} variant="text" className="md:justify-end" />;
}

/** WhatsApp, LINE and phone, only those the owner filled in Settings: never the stand-ins from the code. */
function ContactLinks({ message, lineLabel, whatsAppLabel }: { message: string; lineLabel: string; whatsAppLabel: string }) {
  const initial = useInitialContactFacts();
  const settings = useQuery(api.settings.settings.publicProfile, {}) ?? initial;
  const whatsapp = settings?.whatsapp?.trim();
  const phone = settings?.contactPhone?.trim();
  const lineId = settings?.lineId?.trim();
  const line = settings?.lineUrl?.trim() || (lineId ? buildLineHref({ lineId }) : "");
  return <>
    {whatsapp ? <a className={contactClass} href={buildWhatsAppHref(whatsapp, message)} target="_blank" rel="noopener noreferrer">{whatsAppLabel}</a> : null}
    {line ? <a className={contactClass} href={line} target="_blank" rel="noopener noreferrer">{lineLabel}</a> : null}
    {phone ? <a className={contactClass} href={`tel:${phone.replace(/[^\d+]/g, "")}`}>{phone}</a> : null}
  </>;
}

/** A contact is tapped from a phone: 44px tall there. */
const contactClass = "inline-flex min-h-11 items-center [overflow-wrap:anywhere] transition hover:text-foreground md:min-h-0 md:justify-end";

/**
 * On every guest page, in the guest shell chunk (admin pages never load it); keep its imports small anyway.
 * The switch-gated links stay hidden until their live setting answers, and a failed read just
 * leaves that link out: an optional link never takes a guest page down. The footer stays mounted
 * across client navigation, so each new page lets a failed link try again.
 */
export function SiteFooter() {
  const nav = useTranslations("Nav");
  const footer = useTranslations("Footer");
  const legal = useTranslations("Legal");
  const locale = useLocale();
  const pathname = usePathname();
  const resort = getLocalizedResort(usePublicMessages());
  const contact = useResortContact();
  const enquirySubject = footer("enquirySubject", { resortName: resort.name });
  const enquiryBody = footer("enquiryBody", { resortName: resort.name });

  return (
    <footer className="border-t border-border bg-card">
      <div className="mx-auto grid max-w-7xl gap-8 px-5 py-10 md:grid-cols-[1fr_auto] md:px-8">
        <div>
          <p className="font-serif text-2xl font-semibold text-foreground">
            {resort.name}
          </p>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">
            {resort.tagline}. {resort.location}
          </p>
          <p className="mt-4 text-xs text-muted-foreground">{contact.address}</p>
        </div>
        <div className="flex flex-col gap-2 text-sm text-muted-foreground md:text-right">
          <Link
            className="transition hover:text-foreground"
            href={localizeHref("/#villas", locale)}
          >
            {nav("villas")}
          </Link>
          <Link
            className="transition hover:text-foreground"
            href={localizeHref("/experiences", locale)}
          >
            {nav("experiences")}
          </Link>
          <Link
            className="transition hover:text-foreground"
            href={localizeHref("/services", locale)}
          >
            {nav("services")}
          </Link>
          <Link
            className="transition hover:text-foreground"
            href={localizeHref("/booking", locale)}
          >
            {footer("bookDirect")}
          </Link>
          <InlineErrorBoundary message="" resetKey={pathname} renderFallback={() => null}>
            <MyTripLink href={localizeHref("/trip", locale)} label={footer("myTrip")} />
          </InlineErrorBoundary>
          <Link className="transition hover:text-foreground" href={localizeHref("/privacy", locale)}>
            {legal("privacy.title")}
          </Link>
          <Link className="transition hover:text-foreground" href={localizeHref("/terms", locale)}>
            {legal("terms.title")}
          </Link>
          <InlineErrorBoundary message="" resetKey={pathname} renderFallback={() => null}>
            <FaqLink href={localizeHref("/faq", locale)} label={footer("faq")} />
          </InlineErrorBoundary>
          <InlineErrorBoundary message="" resetKey={pathname} renderFallback={() => null}>
            <ReviewsLink />
          </InlineErrorBoundary>
          <InlineErrorBoundary message="" resetKey={pathname} renderFallback={() => null}>
            <ContactLinks message={enquiryBody} lineLabel="LINE" whatsAppLabel="WhatsApp" />
          </InlineErrorBoundary>
          <a
            className={contactClass}
            href={buildEmailHref(contact.email, enquiryBody, enquirySubject)}
          >
            {contact.email}
          </a>
        </div>
      </div>
    </footer>
  );
}
