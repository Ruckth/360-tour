import { useConvex } from "convex/react";
import { ConvexError } from "convex/values";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { DEFAULT_RANGE_CANCELLATION } from "convex/shared/rangedPrice";
import { CalendarDays, CheckCircle2, Clock, CreditCard, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import Link from "@/platform/link";
import { useLocale, useTranslations } from "use-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { localizeHref } from "@/i18n/routing";
import type { ServicePaymentReturn } from "@/lib/booking/page-params";
import { formatDateTime, formatMoney } from "@/shared/format";

type GuestAppointmentPay = NonNullable<FunctionReturnType<typeof api.services.payments.stripe.getForGuestPay>>;

export function ServicePayClient({
  appointmentId = "",
  accessToken = "",
  paymentReturn,
}: {
  appointmentId?: string;
  accessToken?: string;
  paymentReturn?: ServicePaymentReturn;
}) {
  const locale = useLocale();
  const t = useTranslations("ServicePayment");
  const bookingT = useTranslations("Booking");
  const serviceT = useTranslations("ServiceCatalog");
  const methodLabel = (method: string) =>
    t(["cash", "promptpay", "card", "transfer", "stripe", "other"].includes(method) ? method : "other");
  const convex = useConvex();
  const [checking, setChecking] = useState(Boolean(accessToken));
  const [loading, setLoading] = useState(false);
  const [appointment, setAppointment] = useState<GuestAppointmentPay | null>(null);
  const [agreedVersion, setAgreedVersion] = useState<string | null>(null);
  const [termsChanged, setTermsChanged] = useState(false);
  const [needsStatusCheck, setNeedsStatusCheck] = useState(false);
  const [checkRun, setCheckRun] = useState(0);
  const [error, setError] = useState(accessToken ? "" : t("missingLink"));

  const link = `${appointmentId}:${accessToken}`;
  const [shownLink, setShownLink] = useState(link);
  if (shownLink !== link) {
    setShownLink(link);
    setAgreedVersion(null);
    setTermsChanged(false);
    setAppointment(null);
    setChecking(Boolean(accessToken));
    setNeedsStatusCheck(false);
    setError(accessToken ? "" : t("missingLink"));
  }

  useEffect(() => {
    if (!accessToken) return;
    let active = true;
    async function load() {
      try {
        const result = await convex.query(api.services.payments.stripe.getForGuestPay, {
          appointmentId,
          accessToken,
        });
        if (!active) return;
        setAppointment(result);
        setNeedsStatusCheck(false);
        setError(result ? "" : t("notFound"));
      } catch (error) {
        if (!active) return;
        setAppointment(null);
        setNeedsStatusCheck(!(error instanceof ConvexError));
        setError(t("unavailable"));
      } finally {
        if (active) setChecking(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [accessToken, appointmentId, convex, checkRun, t]);

  const money = (amount: number, currency: string) => formatMoney(amount, currency, { locale });

  const formatSlot = (timestamp: number) => formatDateTime(timestamp, { locale });

  const depositPayable = appointment?.payState === "deposit_payable";
  const balancePayable = appointment?.payState === "balance_payable";
  const awaitingProvider = Boolean(
    (depositPayable && (paymentReturn === "deposit" || paymentReturn === "1")) ||
    (balancePayable && (paymentReturn === "balance" || (paymentReturn === "1" && appointment?.latestCheckoutKind !== "deposit"))),
  );
  // Card is the only way to pay online here: without it, the guest is asked to contact us.
  const noOnlinePay = (depositPayable || balancePayable) && appointment?.cardOffered === false && !awaitingProvider;
  const offer = appointment?.offer;
  const depositReady = !depositPayable || (Boolean(offer) && agreedVersion === offer!.version);

  async function startPayment() {
    if (!appointment || loading || checking || needsStatusCheck || awaitingProvider) return;
    if (!depositPayable && !balancePayable) return;
    if (depositPayable && (!offer || !depositReady)) return;
    setLoading(true);
    setError("");
    try {
      const result = await convex.action(api.services.payments.stripe.createCheckout, {
        appointmentId: appointment._id,
        accessToken,
        ...(depositPayable && offer ? { rangeReview: { version: offer.version, locale } } : {}),
        ...(balancePayable ? { expectedRevision: appointment.revision } : {}),
      });
      window.location.assign(result.url);
    } catch (err) {
      if (err instanceof ConvexError && err.data && typeof err.data === "object" && "code" in err.data) {
        const code = String(err.data.code);
        if (code === "service_range_changed") {
          setAgreedVersion(null);
          setTermsChanged(true);
          setChecking(true);
          setCheckRun((current) => current + 1);
          return;
        }
        if (code === "hold_expired") {
          setChecking(true);
          setCheckRun((current) => current + 1);
          setError(t("expiredTitle"));
          return;
        }
      }
      setNeedsStatusCheck(true);
      setError(t("statusRetry"));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-lg items-center px-5 py-24">
      <div className="w-full rounded-2xl border border-border bg-card p-6 shadow-xl">
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-gold/10">
          {appointment?.payState === "settled" ? (
            <CheckCircle2 className="h-6 w-6 text-gold" />
          ) : (
            <CreditCard className="h-6 w-6 text-gold" />
          )}
        </div>
        <h1 className="mt-5 font-serif text-3xl font-semibold text-foreground">
          {awaitingProvider ? bookingT("paymentPendingTitle") : appointment?.payState === "settled"
            ? t("receipt")
            : appointment?.payState === "awaiting_final_price"
              ? t("depositReceived")
              : balancePayable
                ? t("payBalanceTitle")
                : appointment?.payState === "expired"
                  ? t("expiredTitle")
                  : appointment && !depositPayable
                    ? t("receipt")
                    : t("payDepositTitle")}
        </h1>

        {appointment ? (
          <ul data-testid="service-pay-summary" className="mt-5 space-y-2 rounded-xl border border-border p-4 text-sm">
            <li className="font-semibold text-foreground">
              {appointment.serviceName} · {appointment.durationMin} {serviceT("minutes")}
            </li>
            <li className="flex items-start gap-2 text-muted-foreground">
              <CalendarDays className="mt-0.5 h-4 w-4 shrink-0 text-gold" aria-hidden="true" />
              <span>{formatSlot(appointment.start)} (ICT)</span>
            </li>
            <li className="flex items-start gap-2 text-muted-foreground">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-gold" aria-hidden="true" />
              <span>{bookingT("reference", { reference: appointment.confirmationCode })}{appointment.receiptNumber ? ` · ${t("receiptRef", { number: appointment.receiptNumber })}` : ""}</span>
            </li>
          </ul>
        ) : null}

        {offer ? (
          <div data-testid="service-range-disclosure" className="mt-4 space-y-3 rounded-xl border border-gold/30 bg-gold/5 p-4 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-muted-foreground">{t("estimatedTotal")}</span>
              <span className="font-semibold tabular-nums text-foreground">
                {money(offer.minimum, offer.currency)}–{money(offer.maximum, offer.currency)}
              </span>
            </div>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-muted-foreground">{t("deposit")}</span>
              <span data-testid="service-pay-deposit" className="font-semibold tabular-nums text-foreground">
                {money(offer.dueNow, offer.currency)}
              </span>
            </div>
            {depositPayable && appointment?.holdExpiresAt !== undefined ? (
              <p data-testid="service-pay-hold-deadline" className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {t("holdUntil", { time: `${formatSlot(appointment.holdExpiresAt)} (ICT)` })}
              </p>
            ) : null}
            <div className="border-t border-border/60 pt-2">
              <p className="font-medium text-foreground">{t("conditions")}</p>
              <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{offer.conditions}</p>
            </div>
            <div className="border-t border-border/60 pt-2">
              <p className="font-medium text-foreground">{bookingT("cancellationPolicy")}</p>
              <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{offer.cancellationPolicy === DEFAULT_RANGE_CANCELLATION ? t("defaultCancellation") : offer.cancellationPolicy}</p>
            </div>
          </div>
        ) : null}

        {appointment?.rangeFinal ? (
          <div data-testid="service-final-summary" className="mt-4 space-y-2 rounded-xl border border-border p-4 text-sm">
            <p className="font-semibold text-foreground">{t("finalCalculation")}</p>
            <p className="text-muted-foreground">{t("appliedCondition", { condition: appointment.rangeFinal.condition })}</p>
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t("agreedPrice")}</span>
              <span className="tabular-nums">{money(appointment.rangeFinal.price, appointment.currency)}</span>
            </div>
            {(appointment.rangeFinal.discount ?? 0) > 0 ? (
              <div className="flex justify-between">
                <span className="text-muted-foreground">{t("discount")}</span>
                <span className="tabular-nums">−{money(appointment.rangeFinal.discount!, appointment.currency)}</span>
              </div>
            ) : null}
            <div className="flex justify-between font-medium">
              <span>{bookingT("total")}</span>
              <span className="tabular-nums">{money(appointment.finalTotal ?? appointment.rangeFinal.price, appointment.currency)}</span>
            </div>
            <div className="flex justify-between text-muted-foreground">
              <span>{t("paidNet")}</span>
              <span className="tabular-nums">{money(appointment.money.net, appointment.currency)}</span>
            </div>
            {appointment.money.owed > 0 ? (
              <div className="flex justify-between border-t border-border pt-2 text-base font-semibold text-foreground">
                <span>{t("balanceDue")}</span>
                <span data-testid="service-pay-balance" className="tabular-nums">{money(appointment.money.owed, appointment.currency)}</span>
              </div>
            ) : null}
            {appointment.money.surplus > 0 ? (
              <p className="rounded-lg bg-muted px-3 py-2 text-xs text-foreground">
                {t("overpayment", { amount: money(appointment.money.surplus, appointment.currency) })}
              </p>
            ) : null}
          </div>
        ) : null}

        {appointment?.payments.length ? (
          <div className="mt-4 space-y-1.5 rounded-xl bg-muted/60 p-3 text-xs text-muted-foreground">
            <p className="font-medium text-foreground">{t("payments")}</p>
            {appointment.payments.map((payment, index) => (
              <p key={index} className="flex justify-between tabular-nums">
                <span>{t(payment.kind === "deposit" ? "deposit" : payment.kind === "balance" ? "finalBalance" : "payment")} ({methodLabel(payment.method)})</span>
                <span>{money(payment.amount, payment.currency)}</span>
              </p>
            ))}
          </div>
        ) : null}

        {appointment?.refunds.length ? (
          <div className="mt-3 space-y-1.5 rounded-xl bg-muted/60 p-3 text-xs text-muted-foreground">
            <p className="font-medium text-foreground">{t("refunds")}</p>
            {appointment.refunds.map((refund, index) => (
              <p key={index} className="flex justify-between tabular-nums">
                <span>{refund.reason} ({methodLabel(refund.method)}{refund.status === "pending" ? ` · ${t("pending")}` : ""})</span>
                <span>{money(refund.amount, refund.currency)}</span>
              </p>
            ))}
          </div>
        ) : null}

        {depositPayable && offer && !awaitingProvider && !noOnlinePay ? (
          <div className="mt-4 space-y-2">
            {(termsChanged || appointment?.offerChanged) ? (
              <Alert variant="warning">
                <AlertDescription>
                  {t("changed")}
                </AlertDescription>
              </Alert>
            ) : null}
            <label htmlFor="service-range-agree" className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border p-3 text-sm">
              <input
                id="service-range-agree"
                type="checkbox"
                className="mt-1 size-4 shrink-0 accent-foreground"
                checked={depositReady}
                disabled={loading || checking || needsStatusCheck}
                onChange={(event) => {
                  setAgreedVersion(event.target.checked ? offer.version : null);
                  setTermsChanged(false);
                }}
              />
              <span>
                {t("agreement", { deposit: money(offer.dueNow, offer.currency), minimum: money(offer.minimum, offer.currency), maximum: money(offer.maximum, offer.currency) })}
              </span>
            </label>
          </div>
        ) : null}

        {error ? (
          <Alert variant="destructive" className="mt-4">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        {noOnlinePay ? (
          <Alert role="status" data-testid="no-online-pay" className="mt-4"><AlertDescription>{bookingT("noOnlinePay")}</AlertDescription></Alert>
        ) : null}

        {awaitingProvider ? (
          <Alert role="status" data-testid="service-pay-state" data-state="processing" className="mt-4">
            <AlertDescription>{bookingT("paymentPendingCopy")}</AlertDescription>
          </Alert>
        ) : null}

        {appointment && !depositPayable && !balancePayable ? (
          <Alert data-testid="service-pay-state" data-state={appointment.payState} className="mt-4">
            <AlertDescription>
              {appointment.payState === "awaiting_final_price"
                ? t("secured", { amount: money(appointment.money.net, appointment.currency) })
                : appointment.payState === "settled"
                  ? t("settled")
                  : appointment.payState === "refunded"
                    ? t("refunded")
                    : appointment.payState === "expired"
                      ? t("expired")
                      : t("closed")}
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="mt-6 grid gap-3">
          {needsStatusCheck || awaitingProvider ? (
            <Button
              type="button"
              disabled={checking}
              onClick={() => {
                setChecking(true);
                setError("");
                setCheckRun((current) => current + 1);
              }}
            >
              {checking ? bookingT("verifying") : bookingT("checkAgain")}
            </Button>
          ) : noOnlinePay ? null : depositPayable && offer ? (
            <Button
              type="button"
              onClick={() => void startPayment()}
              disabled={loading || checking || !depositReady}
            >
              {loading ? bookingT("confirming") : bookingT("stayPayDeposit", { amount: money(offer.dueNow, offer.currency) })}
            </Button>
          ) : balancePayable && appointment ? (
            <Button
              type="button"
              onClick={() => void startPayment()}
              disabled={loading || checking}
            >
              {loading ? bookingT("confirming") : bookingT("stayPayBalance", { amount: money(appointment.money.owed, appointment.currency) })}
            </Button>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-x-3 text-sm font-medium text-muted-foreground">
            <Link href={localizeHref("/services", locale)} className="inline-flex min-h-11 items-center hover:text-foreground">
              {t("back")}
            </Link>
            <Link href={localizeHref("/chat", locale)} className="inline-flex min-h-11 items-center hover:text-foreground">
              {t("concierge")}
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
