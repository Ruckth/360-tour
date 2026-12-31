import { api } from "convex/_generated/api";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { nightsBetween } from "convex/shared/dates";
import { resortTodayIso } from "convex/shared/time";
import { Link2Off, Mail, MessageCircle } from "lucide-react";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { LineUpdates } from "@/components/booking/LineUpdates";
import { GoodToKnow } from "@/components/policies/GoodToKnow";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { localizeHref } from "@/i18n/routing";
import { useResortContact } from "@/components/global/ResortContact";
import { formatDate } from "@/shared/format";
import { useLocale, useTranslations } from "use-intl";
import { stageAt, useMinute } from "./trip-stage";
import { TripAddOns } from "./TripAddOns";
import { TripHelp } from "./TripHelp";
import { TripReceipts } from "./TripReceipts";
import { TripStayCard } from "./TripStayCard";

type TripView = FunctionReturnType<typeof api.bookings.trip.view>;
export type TripStay = Extract<TripView, { state: "trip" }>;
export type TripRecords = TripStay["receipts"];

/**
 * My trip (shop plan W2a-1): the guest's own page from a secret link, with no login and nothing to type.
 * View only. The stay, what is owed, the receipts and help; receipts alone once the trip view has closed;
 * one answer for every link that does not work. Reads go over the Convex socket, never in a URL.
 */
export function TripPage({ token }: { token: string }) {
  const view = useQuery(api.bookings.trip.view, { token });
  return (
    // The site shell already holds the page's one <main>.
    <div data-testid="trip-page" data-state={view?.state ?? "loading"} className="mx-auto w-full max-w-2xl px-4 pb-16 pt-24 sm:px-6 sm:pt-28">
      {view === undefined ? <TripLoading />
        : view.state === "unavailable" ? <TripUnavailable />
          : view.state === "receipts" ? <TripReceiptsOnly view={view} />
            : <TripOverview view={view} token={token} />}
    </div>
  );
}

function TripHeading({ title, copy }: { title: string; copy: string }) {
  const t = useTranslations("Trip");
  return (
    <header>
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-gold-text">{t("eyebrow")}</p>
      <h1 className="mt-2 font-serif text-3xl font-semibold text-foreground sm:text-4xl">{title}</h1>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{copy}</p>
    </header>
  );
}

function TripOverview({ view: answer, token }: { view: TripStay; token: string }) {
  const t = useTranslations("Trip");
  const now = useMinute();
  const view = { ...answer, stage: stageAt(answer, now) };
  const days = Math.max(0, nightsBetween(resortTodayIso(now), view.checkIn));
  const title = view.stage === "before" ? t("stageBefore", { days })
    : view.stage === "during" ? t("stageDuring")
      : view.stage === "after" ? t("stageAfter")
        : t("stageCancelled");
  const copy = view.stage === "before" ? t("stageBeforeCopy")
    : view.stage === "during" ? t("stageDuringCopy")
      : view.stage === "after" ? t("stageAfterCopy")
        : t("stageCancelledCopy");
  return (
    <>
      <TripHeading title={title} copy={copy} />
      <TripStayCard view={view} />
      {view.stage === "before" || view.stage === "during" ? <InlineErrorBoundary message="" renderFallback={() => null}><TripAddOns /></InlineErrorBoundary> : null}
      <TripReceipts receipts={view.receipts} />
      {view.stage === "cancelled" ? null : <LineUpdates page={{ token }} className="mt-6" />}
      {/* Times and the FAQ link only: TripHelp prints the stay's own terms, and the stay is already being paid. */}
      <GoodToKnow cancellationTerms={{ saved: false }} paymentMethods={[]} plainLinks className="mt-6" />
      <TripHelp terms={view.terms} reference={view.reference} stage={view.stage} />
    </>
  );
}

function TripReceiptsOnly({ view }: { view: Extract<TripView, { state: "receipts" }> }) {
  const t = useTranslations("Trip");
  const stayT = useTranslations("Stay");
  const locale = useLocale();
  return (
    <>
      <TripHeading
        title={t("receiptsTitle")}
        copy={t(view.reason === "ended" ? "receiptsOnlyCopy" : "receiptLinkCopy", { date: formatDate(view.receiptsUntil, { locale }) })}
      />
      <section className="mt-6 rounded-2xl border border-border bg-card p-5 text-sm">
        <h2 className="font-serif text-xl font-semibold text-foreground">{view.propertyName}</h2>
        <p className="mt-1 text-muted-foreground">{t("stayDates", { checkIn: formatDate(view.checkIn, { locale, style: "long" }), checkOut: formatDate(view.checkOut, { locale, style: "long" }) })}</p>
        {view.reference ? <p className="mt-1 text-xs text-muted-foreground">{stayT("reference", { reference: view.reference })}</p> : null}
      </section>
      <TripReceipts receipts={view.receipts} />
      <TripHelp reference={view.reference} />
    </>
  );
}

function TripLoading() {
  const t = useTranslations("Trip");
  return (
    <div role="status" aria-live="polite">
      <span className="sr-only">{t("loading")}</span>
      <Skeleton className="h-3 w-20" />
      <Skeleton className="mt-3 h-9 w-3/4" />
      <Skeleton className="mt-6 h-56 w-full rounded-2xl" />
      <Skeleton className="mt-6 h-32 w-full rounded-2xl" />
    </div>
  );
}

/**
 * Wrong, changed, expired and replaced links all land here, with the same words. While Find my trip can
 * email a link, asking for a fresh one goes there first, with mail as the second choice; otherwise it is
 * an email to us. Leaving this secret page loads a new document (plain links).
 */
function TripUnavailable() {
  const t = useTranslations("Trip");
  const locale = useLocale();
  const findTrip = useQuery(api.bookings.tripRecovery.status, {});
  const { email } = useResortContact();
  const mail = `mailto:${email}?subject=${encodeURIComponent(t("freshLinkSubject"))}`;
  return (
    <section data-testid="trip-unavailable" className="mx-auto max-w-md rounded-2xl border border-border bg-card p-6 text-center shadow-sm">
      <span className="mx-auto flex size-14 items-center justify-center rounded-full bg-gold/10">
        <Link2Off aria-hidden className="size-7 text-gold" />
      </span>
      <h1 className="mt-5 font-serif text-2xl font-semibold text-foreground">{t("unavailableTitle")}</h1>
      <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{t("unavailableCopy")}</p>
      <div className="mt-6 grid gap-3">
        {findTrip?.available === true ? <>
          <Button asChild className="min-h-11"><a href={localizeHref("/trip", locale)}>{t("askFreshLink")}</a></Button>
          <Button asChild variant="outline" className="min-h-11"><a href={mail}><Mail aria-hidden className="size-4" />{t("email")}</a></Button>
        </> : <Button asChild className="min-h-11"><a href={mail}>{t("askFreshLink")}</a></Button>}
        <Button asChild variant="outline" className="min-h-11">
          <a href={localizeHref("/chat", locale)}><MessageCircle aria-hidden className="size-4" />{t("chat")}</a>
        </Button>
      </div>
    </section>
  );
}
