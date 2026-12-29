import { readRefusalMessage } from '@/shared/format/errors';

import { useCouponCopy } from "./coupon-copy";
import { BookingTermsAgreement } from "./BookingTermsAgreement";
import { WhatsappUpdatesChoice } from "./WhatsappUpdatesChoice";
import { captureForBooking } from "@/lib/marketing/capture";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import Link from "@/platform/link";
import { useLocale, useTranslations } from "use-intl";
import { useEffect, useRef, useState } from "react";
import { CreditCard } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, ButtonLink } from "@/components/ui/button";
import { localizeHref } from "@/i18n/routing";
import { formatPickerDate, viewerTimeZone } from "@/shared/format/dates";
import { formatDateTime, formatMoney } from "@/shared/format";
import { useConvex } from 'convex/react';

type Summary = NonNullable<
  FunctionReturnType<typeof api.bookings.bookings.getConfirmProposal>
>;
/** Why there is no summary; only a verified link earns anything more specific than `unavailable`. */
type Closed = FunctionReturnType<typeof api.bookings.bookings.getConfirmProposalStatus>;

export function ProposalPayClient({ token }: { token: string }) {
  const convex = useConvex();
  const locale = useLocale();
  const t = useTranslations("Booking");
  const couponT = useTranslations("Coupon");
  const chatT = useTranslations("Chat");
  const [activeToken, setActiveToken] = useState(token);
  const submitting = useRef(false);
  const [whatsappUpdates, setWhatsappUpdates] = useState(false);
  const [summary, setSummary] = useState<Summary | null>(null);
  const couponCopy = useCouponCopy(summary?.currency ?? "THB");
  const [checking, setChecking] = useState(true);
  const [loading, setLoading] = useState(false);
  const [closed, setClosed] = useState<Closed | null>(null);
  const [error, setError] = useState("");
  const [agreedVersion, setAgreedVersion] = useState<string | null>(null);
  const termsAgreed = Boolean(summary && (summary.termsAlreadyAccepted || agreedVersion === summary.termsVersion));

  // A different proposal link starts over from its own summary.
  const [loadedToken, setLoadedToken] = useState(token);
  if (loadedToken !== token) {
    setLoadedToken(token);
    setAgreedVersion(null);
    setActiveToken(token);
    setChecking(true);
    setSummary(null);
    setClosed(null);
    setError("");
  }

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        // Read only: unfurlers, reloads and opening the page never create a booking.
        const result = await convex.query(api.bookings.bookings.getConfirmProposal, {
          token,
        });
        const reason = result ? null : await convex.query(api.bookings.bookings.getConfirmProposalStatus, { token });
        if (!active) return;
        setSummary(result);
        setClosed(reason);
      } catch {
        if (active) setError(t("liveVerificationUnavailable"));
      } finally {
        if (active) setChecking(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [convex, token, t]);

  async function explainRefusal(summaryToken = activeToken) {
    try {
      const reason = await convex.query(api.bookings.bookings.getConfirmProposalStatus, { token: summaryToken });
      setSummary(null);
      setClosed(reason);
    } catch {
      setError(t("liveVerificationUnavailable"));
    }
  }

  /** The policy changed after this page loaded: show the new one and ask again. */
  async function reloadTerms(summaryToken = activeToken) {
    setAgreedVersion(null);
    setError(t("termsChanged"));
    try {
      const result = await convex.query(api.bookings.bookings.getConfirmProposal, { token: summaryToken });
      if (result) setSummary(result);
      else await explainRefusal(summaryToken);
    } catch {
      setError(t("liveVerificationUnavailable"));
    }
  }

  async function confirmAndPay() {
    let payHref = "";
    if (submitting.current || !summary || !termsAgreed) return;
    submitting.current = true;
    setLoading(true);
    setError("");
    try {
      const booking = await convex.mutation(api.bookings.bookings.confirmProposal, {
        token: activeToken,
        marketing: captureForBooking() ?? {},
        ...(summary.termsAlreadyAccepted ? {} : { acceptedTerms: { version: summary.termsVersion, locale } }),
        guestTimeZone: viewerTimeZone(),
        ...(whatsappUpdates ? { whatsappUpdates } : {}),
      });
      if (booking.needsReview) {
        const { confirmToken, cancellationPolicy, ...quote } = booking.quote;
        setActiveToken(confirmToken);
        const url = new URL(window.location.href);
        url.searchParams.set("proposal", confirmToken);
        if (quote.coupon) url.searchParams.set("coupon", quote.coupon.code);
        window.history.replaceState(null, "", url);
        // New booking terms (W11): read the new summary with its terms and ask for agreement again.
        if (booking.policyChanged) return await reloadTerms(confirmToken);
        setSummary(previous => previous ? { ...previous, ...quote, cancellationPolicy: cancellationPolicy ?? "", holdExpiresAt: null } : null);
        setError(t("summaryPriceChanged"));
        return;
      }
      payHref = localizeHref(`/booking/pay?bookingId=${encodeURIComponent(booking.bookingId)}&token=${encodeURIComponent(booking.accessToken)}`, locale);
      const checkout = await convex.action(api.bookings.payments.stripe.createCheckout, {
        bookingId: booking.bookingId,
        accessToken: booking.accessToken,
      });
      window.location.assign(checkout.url);
    } catch (err) {
      const message = readRefusalMessage(err) ?? (err instanceof Error ? err.message : "");
      // The mutation refuses every unusable link alike; ask why before naming expiry.
      if (err instanceof ConvexError && err.data?.code === "PROPOSAL_UNAVAILABLE") await explainRefusal();
      // The stay is booked but card is not offered: its pay page shows the other ways, or whom to ask.
      else if (payHref && err instanceof ConvexError && err.data?.code === "card_unavailable") window.location.assign(payHref);
      else if (err instanceof ConvexError && err.data?.code === "terms_changed") await reloadTerms();
      else
        setError(
          t(
            message.includes("price changed")
              ? "summaryPriceChanged"
              : "paymentCouldNotConfirm",
          ),
        );
    } finally {
      submitting.current = false;
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-lg items-center px-5 py-24">
      <div className="w-full rounded-2xl border border-border bg-card p-6 shadow-xl">
        <CreditCard className="h-8 w-8 text-gold" />
        <h1 className="mt-5 font-serif text-3xl font-semibold">
          {t("confirmAndPay")}
        </h1>
        {checking ? (
          <p className="mt-4" role="status">
            {t("verifying")}
          </p>
        ) : closed ? (
          <div data-testid="proposal-closed" data-reason={closed} className="mt-4 space-y-4">
            <p role="status">
              {t(closed === "summary_expired" ? "summaryExpired"
                : closed === "hold_expired" ? "proposalHoldExpired"
                  : closed === "settled" ? "proposalSettled" : "proposalUnavailable")}
            </p>
            {/* Only a verified expiry hands off to chat, by its plain URL: no proposal token or booking id travels there. */}
            {closed === "summary_expired" || closed === "hold_expired" ? (
              <ButtonLink href={localizeHref("/chat", locale)} className="w-full">
                {chatT("open")}
              </ButtonLink>
            ) : null}
          </div>
        ) : summary ? (
          <div className="mt-5 space-y-4">
            <h2 className="text-xl font-semibold">{summary.property}</h2>
            <dl className="grid grid-cols-2 gap-2 text-sm">
              <dt>{t("checkIn")}</dt>
              <dd>{formatPickerDate(summary.checkIn, locale)}</dd>
              <dt>{t("checkOut")}</dt>
              <dd>{formatPickerDate(summary.checkOut, locale)}</dd>
              <dt>{t("guests")}</dt>
              <dd>{summary.guests}</dd>
              <dt>{t("total")}</dt>
              <dd>
                {formatMoney(summary.total, summary.currency, { locale })}
              </dd>
            </dl>
            {summary.coupon ? (
              <p className="rounded-lg border border-gold/30 bg-gold/5 p-3 text-sm" role="status">
                {summary.coupon.status === "applied"
                  ? couponT("appliedTitle", { code: summary.coupon.code, amount: couponCopy.format.money(summary.coupon.discount) })
                  : summary.coupon.status === "coupon_worse"
                    ? couponT("summaryWorse", { code: summary.coupon.code })
                    : `${summary.coupon.code}: ${summary.coupon.problem ? couponCopy.problemText(summary.coupon.problem) : couponT("notUsed")}`}
              </p>
            ) : null}
            {summary.coupon?.status === "applied" && summary.total <= 0 ? <p role="alert" className="text-sm text-destructive">{couponT("coversWholeStay")}</p> : null}
            {summary.termsAlreadyAccepted ? (
              <div className="text-sm">
                <h3 className="font-semibold">{t("cancellationPolicy")}</h3>
                <p className="whitespace-pre-line">{summary.cancellationPolicy}</p>
              </div>
            ) : <BookingTermsAgreement
              id="proposal-terms-agree"
              cancellationPolicy={summary.cancellationPolicy}
              checked={termsAgreed}
              onChange={(agreed) => setAgreedVersion(agreed ? summary.termsVersion : null)}
              disabled={loading}
            />}
            <WhatsappUpdatesChoice label={(resort) => t("whatsappUpdates", { resort })} checked={whatsappUpdates} onChange={setWhatsappUpdates} disabled={loading} />
            <p className="text-sm text-muted-foreground">
              {summary.holdExpiresAt
                ? t("holdUntil", { time: formatDateTime(summary.holdExpiresAt, { locale }) })
                : t("holdAfterConfirm", { minutes: summary.unpaidHoldMinutes })}
            </p>
            <Button
              className="w-full"
              disabled={loading || !termsAgreed || (summary.coupon?.status === "applied" && summary.total <= 0)}
              onClick={confirmAndPay}
            >
              {t(loading ? "confirming" : "confirmAndPay")}
            </Button>
          </div>
        ) : null}
        {error ? (
          <Alert variant="destructive" className="mt-4">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <Link
          className="mt-5 block text-center text-sm text-muted-foreground"
          href={localizeHref("/booking", locale)}
        >
          {t("backToBooking")}
        </Link>
      </div>
    </div>
  );
}
