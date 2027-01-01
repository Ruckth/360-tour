import { api } from 'convex/_generated/api';
import { ConvexError } from 'convex/values';

import Link from "@/platform/link";
import { CircleAlert, Clock, RotateCw } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { useEffect, useState } from "react";
import { StayRangeSummary } from "@/components/booking/StayRangeSummary";
import { BookedPrice } from "@/components/booking/BookedPrice";
import { StayPass } from "@/components/booking/StayPass";
import { NextVillaOffer } from "@/components/booking/NextVillaOffer";
import { LineUpdates } from "@/components/booking/LineUpdates";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { localizeHref } from "@/i18n/routing";
import { accountHref } from "@/lib/account/account-links";
import { type PublicBooking } from '@/lib/booking/backend-types';
import { useResortContact } from "@/components/global/ResortContact";
import { formatPickerDate } from "@/shared/format/dates";
import { formatMoney } from "@/shared/format";

import { useConvex, useQuery } from 'convex/react';

/** How long one verification run polls before handing control back to the guest. */
export const SUCCESS_POLL_ATTEMPTS = 10;
export const SUCCESS_POLL_INTERVAL_MS = 2000;

/**
 * verifying: polling for the Stripe webhook. confirmed/cancelled: terminal booking states.
 * pending: polling ran out while payment is still unconfirmed, so the guest may Check again.
 * invalid: the link cannot be verified at all (missing/wrong token, unknown booking).
 */
type Phase = "verifying" | "confirmed" | "cancelled" | "pending" | "invalid";

/** `getById` refuses a wrong token with this ConvexError; older backends sent a plain Error. */
function accessDenied(err: unknown) {
  if (err instanceof ConvexError) return err.data === "Booking access denied";
  return err instanceof Error && /access denied/i.test(err.message);
}

/**
 * Stripe can take a while to confirm a Thai QR payment (W1a-2). Once polling runs out, watch the stay
 * live and verify it again when Stripe has decided, so "this page updates" stays true.
 */
function ProcessingWatch({ bookingId, accessToken, onDone }: { bookingId: string; accessToken: string; onDone: () => void }) {
  const stay = useQuery(api.bookings.bookings.getById, { id: bookingId, accessToken });
  const done = Boolean(stay && !stay.paymentProcessing);
  useEffect(() => {
    if (done) onDone();
  }, [done, onDone]);
  return null;
}

export function BookingSuccessClient({
  bookingId,
  accessToken,
}: {
  bookingId: string;
  accessToken: string;
}) {
  const locale = useLocale();
  const { email: contactEmail } = useResortContact();
  const t = useTranslations("Booking");
  const hostedT = useTranslations("HostedPay");
  const navT = useTranslations("Nav");
  const convex = useConvex();
  const [booking, setBooking] = useState<PublicBooking | null>(null);
  const [phase, setPhase] = useState<Phase>(accessToken ? "verifying" : "invalid");
  const [error, setError] = useState(accessToken ? "" : t("missingConfirmationToken"));
  // Each Check again starts one new polling run; the previous run is cancelled by its cleanup.
  const [run, setRun] = useState(0);
  // Checks done in the current run, shown on the stay pass ("3 of 10"). Display only.
  const [checks, setChecks] = useState(0);
  // The pass slides in the first time only, not again after Check again.
  const [passShown, setPassShown] = useState(false);
  // A different confirmation link starts over from its own verification.
  const link = `${bookingId}:${accessToken}`;
  const [shownLink, setShownLink] = useState(link);
  if (shownLink !== link) {
    setShownLink(link);
    setBooking(null);
    setChecks(0);
    setPassShown(false);
    setPhase(accessToken ? "verifying" : "invalid");
    setError(accessToken ? "" : t("missingConfirmationToken"));
  }

  useEffect(() => {
    if (!accessToken) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = () => new Promise<void>((resolve) => { timer = setTimeout(resolve, SUCCESS_POLL_INTERVAL_MS); });
    async function verifyBooking() {
      try {
        // Stripe can redirect before its webhook reaches Convex. Read only: never starts a payment.
        for (let attempt = 0; attempt < SUCCESS_POLL_ATTEMPTS; attempt++) {
          const result = await convex.query(api.bookings.bookings.getById, { id: bookingId, accessToken });
          if (!active) return;
          setChecks(attempt + 1);
          if (!result) {
            setError(t("bookingNotFound"));
            setPhase("invalid");
            return;
          }
          setBooking(result);
          setError("");
          if (result.status === "cancelled" || result.paymentStatus === "failed" || result.paymentStatus === "refunded") return setPhase("cancelled");
          if (result.status === "confirmed" && (result.paymentStatus === "paid" || (result.rangeOffer && (result.netPaid ?? 0) > 0))) return setPhase("confirmed");
          if (attempt < SUCCESS_POLL_ATTEMPTS - 1) await wait();
          if (!active) return;
        }
        setPhase("pending");
      } catch (err) {
        if (!active) return;
        const denied = accessDenied(err);
        setError(t("unableToVerify"));
        // A refused token is final; a network or server failure can be retried.
        setPhase(denied ? "invalid" : "pending");
      }
    }
    // The effect owns cancellation; failures are handled inside the operation.
    void verifyBooking();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [accessToken, bookingId, convex, t, run]);

  function checkAgain() {
    if (phase !== "pending") return;
    // The previous run's transient failure does not stay on screen while verifying again.
    setError("");
    setChecks(0);
    setPhase("verifying");
    setRun((current) => current + 1);
  }

  const confirmed = phase === "confirmed";
  const verifying = phase === "verifying";
  // Stripe has the payment but is still confirming it (Thai QR).
  const processing = (verifying || phase === "pending") && Boolean(booking?.paymentProcessing);
  const currentRange = booking?.rangeOffer;
  const showCurrentRange = currentRange && !booking?.rangeFinal &&
    !booking?.rangeDeposits?.some(payment => payment.offer?.version === currentRange.version);
  const title = verifying
    ? t("verifyingBooking")
    : confirmed
      ? t("bookingConfirmed")
      : phase === "pending"
        ? t("paymentPendingTitle")
        : t("bookingNotConfirmed");
  const copy = processing
    ? hostedT("processing")
    : verifying
      ? t("verifyingCopy")
      : confirmed
        ? t(booking?.rangeOffer && !booking.rangeFinal ? "stayDepositHeld" : "confirmedCopy")
        : phase === "pending"
          ? t("paymentPendingCopy")
          : t("notConfirmedCopy");

  return (
    <div className="mx-auto flex min-h-screen max-w-lg items-center px-5 py-24">
      <div data-testid="booking-success" data-phase={phase} className="w-full rounded-2xl border border-border bg-card p-6 text-center shadow-xl">
        {/* The confirmed pass carries its own state, so the big icon is left out there. */}
        {confirmed ? null : <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-gold/10">
          {verifying ? (
            <Spinner className="size-7 text-gold" aria-hidden />
          ) : phase === "pending" ? (
            <Clock className="h-7 w-7 text-gold" aria-hidden="true" />
          ) : (
            <CircleAlert className="h-7 w-7 text-gold" aria-hidden="true" />
          )}
        </div>}
        <div role="status" aria-live="polite">
          <h1 className={`${confirmed ? "" : "mt-5 "}font-serif text-3xl font-semibold text-foreground`}>{title}</h1>
          {confirmed && booking?.promotion?.invitedBy ? <InvitedBy name={booking.promotion.invitedBy} /> : null}
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{copy}</p>
        </div>
        {verifying || confirmed ? (
          <StayPass
            booking={confirmed ? booking ?? undefined : undefined}
            checks={{ done: checks, total: SUCCESS_POLL_ATTEMPTS }}
            slideIn={!passShown}
            onSlideIn={() => setPassShown(true)}
          />
        ) : null}
        {confirmed && showCurrentRange ? <StayRangeSummary offer={currentRange} className="mt-4" /> : null}
        {booking && !verifying && !confirmed ? (
          <div className="mt-4 space-y-1 rounded-xl bg-muted px-3 py-2 text-sm text-muted-foreground">
            <p>{t("reference", { reference: booking.confirmationCode ?? bookingId })}</p>
            {booking.propertyName ? <p className="font-semibold text-foreground">{booking.propertyName}</p> : null}
            <p>{formatPickerDate(booking.checkIn, locale)} – {formatPickerDate(booking.checkOut, locale)}</p>
            {showCurrentRange && <StayRangeSummary offer={currentRange} className="mt-2" />}
          </div>
        ) : null}
        {booking && !verifying && (!booking.rangeOffer || booking.rangeFinal)
          ? <BookedPrice booking={booking} showSaving={confirmed} className="mt-4" /> : null}
        {!verifying && booking?.rangeDeposits?.map(({ id, amount, currency, offer }) => (
          <div key={id} className="mt-4 rounded-xl bg-muted px-3 py-2 text-sm">
            <p className="font-semibold">{t("stayDepositPaid", {
              amount: formatMoney(amount, currency, { locale }),
            })}</p>
            {offer ? (
              <>
                <p>{formatPickerDate(offer.checkIn, locale)} – {formatPickerDate(offer.checkOut, locale)}</p>
                <StayRangeSummary offer={booking.rangeFinal ? { ...offer, couponCode: undefined } : offer} showDeposit={false} className="mt-2" />
              </>
            ) : <p>{t("stayDepositTermsUnavailable")}</p>}
          </div>
        ))}
        {!verifying && booking?.rangeDepositsTruncated && <p className="mt-4 text-sm">{t("stayDepositHistoryTruncated")}</p>}
        {processing && phase === "pending" ? (
          <InlineErrorBoundary message="" renderFallback={() => null}>
            <ProcessingWatch bookingId={bookingId} accessToken={accessToken} onDone={checkAgain} />
          </InlineErrorBoundary>
        ) : null}
        {booking && confirmed ? <LineUpdates page={{ bookingId, accessToken }} className="mt-4" /> : null}
        {error ? (
          <Alert variant="destructive" className="mt-4 text-left">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <div className="mt-6 grid gap-3">
          {phase === "pending" ? (
            <Button type="button" onClick={checkAgain}>
              <RotateCw className="h-4 w-4" aria-hidden="true" />
              {t("checkAgain")}
            </Button>
          ) : null}
          <Button asChild variant={phase === "pending" ? "outline" : undefined}>
            <Link href={localizeHref("/", locale)}>{t("returnHome")}</Link>
          </Button>
          {booking && !verifying ? (
            <Link
              href={accountHref("bookings", locale, "/")}
              data-testid="success-account-link"
              className="inline-flex min-h-11 items-center justify-center text-sm font-semibold text-primary hover:underline"
            >
              {t("viewInAccount")}
            </Link>
          ) : null}
          {booking && !verifying && !confirmed ? (
            <Button asChild variant="ghost" className="min-h-11">
              <a href={`mailto:${contactEmail}`}>{navT("contact")}</a>
            </Button>
          ) : null}
          {confirmed ? <InlineErrorBoundary message="" renderFallback={() => null}><NextVillaOffer bookingId={bookingId} /></InlineErrorBoundary> : null}
          <Link
            href={localizeHref("/#villas", locale)}
            className="text-sm font-medium text-muted-foreground transition hover:text-foreground"
          >
            {t("exploreMoreVillas")}
          </Link>
        </div>
      </div>
    </div>
  );
}

/** The inviter's first name, nothing else about them. */
function InvitedBy({ name }: { name: string }) {
  const t = useTranslations("Invite");
  return <StatusBadge tone="neutral" label={t("invitedBy", { name })} className="mt-2" data-testid="invited-by" />;
}
