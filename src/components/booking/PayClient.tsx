import { api } from 'convex/_generated/api';
import type { Id } from 'convex/_generated/dataModel';

import Link from "@/platform/link";
import { CalendarDays, CreditCard, Home, ShieldCheck, Users } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { useEffect, useState } from "react";
import { BookingTermsAgreement } from "./BookingTermsAgreement";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { StayPayMethods } from "@/components/pay/StayPayMethods";
import { ReleasedTransferOnClosedStay } from "@/components/pay/ReleasedTransfer";
import { ConvexError } from "convex/values";
import { StayRangeSummary } from "@/components/booking/StayRangeSummary";
import { BookedPrice } from "@/components/booking/BookedPrice";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { localizeHref } from "@/i18n/routing";
import { formatPickerDate } from "@/shared/format/dates";
import { type PublicBooking } from '@/lib/booking/backend-types';

import { useConvex } from 'convex/react';
import { formatDateTime, formatMoney } from "@/shared/format";

export function PayClient({
  bookingId = "",
  accessToken = "",
  quotedTotal = null,
}: {
  bookingId?: string;
  accessToken?: string;
  /** The total the funnel showed before creating the booking (`?quoted=`). */
  quotedTotal?: number | null;
}) {
  const locale = useLocale();
  const t = useTranslations("Booking");
  const couponT = useTranslations("Coupon");
  const chatT = useTranslations("Chat");
  const villaT = useTranslations("Villa");
  const policyT = useTranslations("GuestPolicy");
  const navT = useTranslations("Nav");
  const hostedT = useTranslations("HostedPay");
  const payT = useTranslations("Pay");
  const convex = useConvex();
  const successHref = localizeHref(
    `/booking/success?bookingId=${encodeURIComponent(bookingId)}${accessToken ? `&token=${encodeURIComponent(accessToken)}` : ""}`,
    locale,
  );
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(Boolean(accessToken));
  const [booking, setBooking] = useState<PublicBooking | null>(null);
  const [agreedVersion, setAgreedVersion] = useState<string | null>(null);
  const [termsChanged, setTermsChanged] = useState(false);
  const [needsStatusCheck, setNeedsStatusCheck] = useState(false);
  const [checkRun, setCheckRun] = useState(0);
  // The server refused card because a sent transfer is being checked.
  const [transferWaiting, setTransferWaiting] = useState(false);
  const [error, setError] = useState(accessToken ? "" : t("missingToken"));
  // A different payment link never shows the previous stay while its own access is checked.
  const link = `${bookingId}:${accessToken}`;
  const [shownLink, setShownLink] = useState(link);
  if (shownLink !== link) {
    setShownLink(link);
    setAgreedVersion(null);
    setTermsChanged(false);
    setBooking(null);
    setChecking(Boolean(accessToken));
    setNeedsStatusCheck(false);
    setTransferWaiting(false);
    setError(accessToken ? "" : t("missingToken"));
  }

  useEffect(() => {
    if (!accessToken) return;
    let active = true;
    // The ways to pay are asked for with the stay, so they are there when it is (StayPayMethods reads them).
    convex.prewarmQuery({ query: api.bookings.transferChecks.stayPayOptions, args: { bookingId: bookingId as Id<"bookings">, accessToken } });
    async function loadBooking() {
      try {
        const result = await convex.query(api.bookings.bookings.getById, { id: bookingId, accessToken });
        if (!active) return;
        setBooking(result);
        setNeedsStatusCheck(false);
        setError(result ? "" : t("bookingNotFound"));
      } catch (error) {
        if (!active) return;
        // A refused token or an outage: either way nothing about the stay is shown.
        setBooking(null);
        setNeedsStatusCheck(!(error instanceof ConvexError));
        setError(t("unableToVerify"));
      } finally {
        if (active) setChecking(false);
      }
    }
    // The effect owns cancellation; failures are handled inside the operation.
    void loadBooking();
    return () => {
      active = false;
    };
  }, [accessToken, bookingId, convex, t, checkRun]);

  const payable = booking?.payState === "payable";
  const pendingTerms = booking?.pendingTerms;
  const depositOffer = booking?.rangeOffer && !booking.rangeFinal ? booking.rangeOffer : undefined;
  const amount = (value: number) => formatMoney(value, booking?.currency ?? "THB", { locale });
  const agreementReady = !pendingTerms || agreedVersion === pendingTerms.version;
  const payStateNotice = booking && !payable
    ? depositOffer && booking.status === "confirmed" ? t("stayDepositHeld") : t(booking.payState === "settled" ? "paySettled" : booking.payState === "expired" ? "payHoldExpired" : "payClosed")
    : "";

  // Read the stay again (and let the ways to pay load again) before offering Pay.
  function rereadStay() {
    setChecking(true);
    setCheckRun((current) => current + 1);
  }

  function handleTermsChanged() {
    setAgreedVersion(null);
    setTermsChanged(true);
    setError("");
    rereadStay();
  }

  async function confirmPayment() {
    // Checkout starts only for a verified stay with a balance still due online.
    if (!payable || !agreementReady || loading || checking || needsStatusCheck) return;
    setLoading(true);
    setError("");
    try {
      const checkout = await convex.action(api.bookings.payments.stripe.createCheckout, { bookingId: booking._id, accessToken, method: "card", locale, ...(pendingTerms ? { acceptedTerms: { version: pendingTerms.version, locale } } : {}), ...(depositOffer ? { rangeReview: { version: depositOffer.version, locale } } : {}), ...(booking.rangeRevision === undefined ? {} : { rangeRevision: booking.rangeRevision }) });
      window.location.assign(checkout.url);
    } catch (err) {
      if (err instanceof ConvexError && (err.data?.code === "terms_changed" || err.data?.code === "stay_range_changed")) {
        handleTermsChanged();
        return;
      }
      // A sent bank transfer holds the stay: show its check again, not "could not confirm" and Pay.
      if (err instanceof ConvexError && err.data?.code === "transfer_waiting") {
        setTransferWaiting(true);
        rereadStay();
        return;
      }
      if (err instanceof ConvexError && err.data?.code === "stay_range_provider_amount") {
        setError(String(err.data.message));
        return;
      }
      // Card was switched off after this page opened: the ways to pay say what is left.
      if (err instanceof ConvexError && err.data?.code === "card_unavailable") {
        setError(payT("error"));
        rereadStay();
        return;
      }
      // The response can be lost after checkout starts. Read the booking before offering Pay again.
      setNeedsStatusCheck(true);
      setError(t("paymentCouldNotConfirm"));
    } finally {
      setLoading(false);
    }
  }

  // `waiting`: the ways to pay are still loading, so nothing starts yet.
  const payButton = (waiting: boolean) => (
    <Button
      onClick={confirmPayment}
      disabled={waiting || loading || checking || !payable || !agreementReady}
    >
      {checking || waiting
        ? t("verifying")
        : loading
          ? t("confirming")
          : depositOffer && booking?.amountDue === 0 ? t("stayAcceptUpdatedOffer") : booking?.rangeOffer ? t(depositOffer ? "stayPayDeposit" : "stayPayBalance", { amount: amount(booking.amountDue) }) : t("pay")}
    </Button>
  );

  return (
    <div className="mx-auto flex min-h-screen max-w-lg items-center px-5 py-24">
      <div className="w-full rounded-2xl border border-border bg-card p-6 shadow-xl">
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-gold/10">
          <CreditCard className="h-6 w-6 text-gold" />
        </div>
        <h1 className="mt-5 font-serif text-3xl font-semibold text-foreground">
          {t("confirmPayment")}
        </h1>
        {payable ? (
          <div className="mt-4 rounded-xl border border-gold/30 bg-gold/5 px-3 py-2 text-sm">
            <p data-testid="pay-amount-due" className="font-semibold text-foreground">
              {depositOffer && booking.amountDue === 0 ? t("stayDepositCredit", { amount: amount(booking.netPaid ?? 0) }) : t("amountDueNow", { amount: formatMoney(booking.amountDue, booking.currency, { locale }) })}
            </p>
            {depositOffer && booking.amountDue > 0 && (booking.netPaid ?? 0) > 0 ? <p className="mt-1 text-muted-foreground">{t("stayDepositCredit", { amount: amount(booking.netPaid ?? 0) })}</p> : null}
            {booking.holdExpiresAt !== undefined ? (
              <p className="mt-1 text-muted-foreground" data-testid="pay-hold-deadline">
                {t("holdUntil", { time: formatDateTime(booking.holdExpiresAt, { locale, year: false, timeZoneName: "short" }) })}
              </p>
            ) : null}
          </div>
        ) : null}
        {booking ? (
          // Shown only after the access token is verified; the summary never carries guest identifiers.
          <ul data-testid="pay-stay-summary" aria-label={t("staySummary")} className="mt-5 space-y-2 rounded-xl border border-border p-4 text-sm">
            <li data-testid="pay-stay-villa" className="flex items-start gap-3 font-semibold text-foreground">
              <Home className="mt-0.5 h-4 w-4 shrink-0 text-gold" aria-hidden="true" />
              <span className="min-w-0 break-words">{booking.propertyName ?? t("villaFallback")}</span>
            </li>
            <li data-testid="pay-stay-dates" className="flex items-start gap-3 text-muted-foreground">
              <CalendarDays className="mt-0.5 h-4 w-4 shrink-0 text-gold" aria-hidden="true" />
              <span>
                {formatPickerDate(booking.checkIn, locale)} – {formatPickerDate(booking.checkOut, locale)} · {chatT("bookingCardNights", { count: booking.nights })}
              </span>
            </li>
            <li data-testid="pay-stay-guests" className="flex items-start gap-3 text-muted-foreground">
              <Users className="mt-0.5 h-4 w-4 shrink-0 text-gold" aria-hidden="true" />
              <span>{villaT("guests", { count: booking.guests })}</span>
            </li>
          </ul>
        ) : null}
        {booking?.confirmationCode ? (
          <div className="mt-3 flex items-center gap-2 rounded-xl bg-muted p-3 text-xs text-muted-foreground">
            <ShieldCheck className="h-4 w-4 shrink-0 text-gold" aria-hidden="true" />
            {t("reference", { reference: booking.confirmationCode })}
          </div>
        ) : null}
        {depositOffer ? (
          <div className="mt-3 space-y-1 rounded-xl bg-muted p-3 text-sm">
            {payable && depositOffer.nights > 1 ? (
              <p>{t("stayDeposit", { amount: `${amount(depositOffer.deposit)} × ${depositOffer.nights} = ${amount(depositOffer.dueNow)}` })}</p>
            ) : null}
            <StayRangeSummary offer={depositOffer} showDeposit={payable && depositOffer.nights <= 1} />
            {!payable && (booking?.netPaid ?? 0) > 0 ? <p>{t("stayDepositPaid", { amount: amount(booking?.netPaid ?? 0) })}</p> : null}
          </div>
        ) : booking?.subtotal !== undefined ? <BookedPrice booking={booking} className="mt-3" /> : booking ? (
          <p className="mt-3 flex flex-wrap justify-between gap-1 rounded-xl bg-muted px-3 py-2 text-sm text-muted-foreground">
            <span>{t("total")}</span>
            <span>{formatMoney(booking.total, booking.currency, { locale })}</span>
          </p>
        ) : null}
        {booking?.rangeFinal ? <div className="mt-3 text-sm"><p>{booking.rangeFinal.condition}</p>{payable && (booking.netPaid ?? 0) > 0 ? <p>{t("stayDepositCredit", { amount: amount(booking.netPaid ?? 0) })}</p> : null}</div> : null}
        {booking && !(payable && pendingTerms) ? (
          // The cancellation terms this stay keeps (W11): the ones agreed to, else the ones it was booked under; never today's.
          // While an agreement is due, the agreement below shows the text instead.
          <div data-testid="pay-cancellation-terms" className="mt-3 rounded-xl border border-border p-3 text-sm">
            <h2 className="font-semibold text-foreground">{policyT("pay.title")}</h2>
            <p className="mt-1 whitespace-pre-line text-muted-foreground">
              {booking.terms.saved ? (booking.terms.cancellationText ?? policyT("pay.none")) : policyT("pay.unavailable")}
            </p>
          </div>
        ) : null}
        {payable && !booking.rangeOffer && quotedTotal !== null && booking.total !== quotedTotal ? (
          <Alert variant="warning" className="mt-3">
            <AlertDescription>
              {couponT("totalChanged", { total: formatMoney(booking.total, booking.currency, { locale }) })}
            </AlertDescription>
          </Alert>
        ) : null}
        {payable && pendingTerms && (
          <div className="mt-4">
            {termsChanged && <p role="alert" className="mb-2 text-sm">{t("termsChanged")}</p>}
            <BookingTermsAgreement id="payment-terms-agree" cancellationPolicy={pendingTerms.cancellationPolicy} noPolicyText={policyT("pay.noPolicySet")}
              checked={agreementReady} disabled={loading || checking || needsStatusCheck}
              onChange={(agreed) => { setAgreedVersion(agreed ? pendingTerms.version : null); setTermsChanged(false); }} />
          </div>
        )}
        {error ? (
          <Alert variant="destructive" className="mt-4">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        {(booking?.payState === "expired" || booking?.payState === "closed") && !booking.rangeOffer ? (
          // A sent transfer closed without the money usually ends the stay too: say why before the hold.
          <InlineErrorBoundary message="" resetKey={`${link}:${checkRun}`} renderFallback={() => null}>
            <ReleasedTransferOnClosedStay bookingId={booking._id} accessToken={accessToken} amountDue={booking.amountDue} className="mt-4" />
          </InlineErrorBoundary>
        ) : null}
        {payStateNotice ? (
          <Alert data-testid="pay-state" data-state={booking?.payState} className="mt-4">
            <AlertDescription>{payStateNotice}</AlertDescription>
          </Alert>
        ) : null}
        <div className="mt-6 grid gap-3">
          {booking?.payState === "settled" ? (
            <Button asChild>
              <Link href={successHref}>{t("viewConfirmation")}</Link>
            </Button>
          ) : needsStatusCheck ? (
            <Button
              type="button"
              disabled={checking}
              onClick={() => {
                setChecking(true);
                setError("");
                setCheckRun((current) => current + 1);
              }}
            >
              {checking ? t("verifying") : t("checkAgain")}
            </Button>
          ) : booking && !payable ? null : payable && booking.amountDue > 0 ? (
            // Ranged stays are only ever offered card: transfer and Thai QR refuse them. If the ways to
            // pay cannot load, the page falls back to that button, as before they existed, unless the
            // server has said a sent transfer is being checked: then it says so, with no card button.
            // A reload retries the ways to pay with a fresh subscription; re-reading the stay can't.
            <InlineErrorBoundary message="" resetKey={`${link}:${checkRun}`} renderFallback={() => transferWaiting ? (
              <>
                <Alert role="status"><AlertDescription>{hostedT("processing")}</AlertDescription></Alert>
                <Button type="button" variant="outline" onClick={() => window.location.reload()}>{payT("reload")}</Button>
              </>
            ) : payButton(false)}>
              <StayPayMethods bookingId={booking._id} accessToken={accessToken} locale={locale} amountDue={booking.amountDue}
                acceptedTerms={pendingTerms && agreementReady ? { version: pendingTerms.version, locale } : undefined}
                onPayByCard={confirmPayment} cardBusy={loading || checking || !agreementReady} payButton={payButton}
                onStayChanged={rereadStay} onTermsChanged={handleTermsChanged} />
            </InlineErrorBoundary>
          ) : payButton(false)}
          <div className="flex flex-wrap items-center justify-between gap-x-3 text-sm font-medium text-muted-foreground">
            <Link href={localizeHref("/booking", locale)} className="inline-flex min-h-11 items-center hover:text-foreground">
              {t("backToBooking")}
            </Link>
            <Link href={localizeHref("/chat", locale)} className="inline-flex min-h-11 items-center hover:text-foreground">
              {navT("contact")}
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
