"use client";

import { AlertCircle, CheckCircle2, Clock, ExternalLink, HelpCircle, Mail, MessageCircle, Phone, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { localizeHref } from "@/i18n/routing";
import { buildLineHref, normalizeWhatsAppNumber } from "@/lib/contact-links";
import { resort } from "@/lib/data/resort-config";
import { useLocale, useTranslations } from "@/platform/intl";
import type { PaySheetChoice } from "./PaySheet";
import { formatMinorMoney } from "./PriceLines";

export type PayResultPhase = "processing" | "paid" | "closed_unpaid" | "refund_pending" | "refunded" | "needs_help";

const external = { target: "_blank", rel: "noopener noreferrer" } as const;

const CLOSED_REASON_KEYS = new Set([
  "payment_failed",
  "hold_ended",
  "provider_closed",
  "provider_refused",
  "transfer_not_found",
  "transfer_deadline",
  "transfer_not_sent",
  "staff_closed",
  "closed",
]);

/** Plain contact links for any blocked, unknown or failed payment (no referrer, new document). */
export function PayHelpLinks({ className }: { className?: string }) {
  const t = useTranslations("GuestPay");
  const locale = useLocale();
  const phone = resort.contactPhone.replace(/[^\d+]/g, "");
  return (
    <section aria-labelledby="guest-pay-help" data-testid="pay-help-links" className={className ?? "mt-6 rounded-2xl border border-border bg-card p-5"}>
      <h2 id="guest-pay-help" className="text-base font-semibold text-foreground">{t("helpTitle")}</h2>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Button asChild variant="outline" className="min-h-11">
          <a href={localizeHref("/chat", locale)}><MessageCircle aria-hidden className="size-4" />{t("chat")}</a>
        </Button>
        <Button asChild variant="outline" className="min-h-11">
          <a href={`https://wa.me/${normalizeWhatsAppNumber(resort.whatsapp)}`} {...external}>{t("whatsapp")}</a>
        </Button>
        <Button asChild variant="outline" className="min-h-11">
          <a href={buildLineHref({ lineUrl: resort.lineUrl })} {...external}>{t("line")}</a>
        </Button>
        <Button asChild variant="outline" className="min-h-11">
          <a href={`mailto:${resort.contactEmail}`}><Mail aria-hidden className="size-4" />{t("email")}</a>
        </Button>
      </div>
      <a href={`tel:${phone}`} className="mt-3 inline-flex min-h-11 items-center gap-2 text-sm font-medium text-primary hover:underline">
        <Phone aria-hidden className="size-4" />{t("call", { phone: resort.contactPhone })}
      </a>
    </section>
  );
}

/**
 * Shared safe payment outcome / waiting card (W1b-3). Handles `paid`, `processing` (including
 * webhook-before-create-reply recovery and hosted redirect resumption), `closed_unpaid` (including
 * embedded Thai QR `payment_failed`), `refund_pending`, `refunded`, and `needs_help`.
 */
export function PayResult({
  phase,
  amountMinor,
  currency,
  receiptNumber = null,
  closedReason = null,
  recoveringPresentation = false,
  redirectHref = null,
  deskCollecting = false,
  readOnlyReturn = false,
  fallbackChoices = [],
  switching = false,
  switchError = false,
  onSwitchMethod,
}: {
  phase: PayResultPhase;
  amountMinor: number;
  currency: string;
  receiptNumber?: string | null;
  closedReason?: string | null;
  recoveringPresentation?: boolean;
  redirectHref?: string | null;
  deskCollecting?: boolean;
  readOnlyReturn?: boolean;
  fallbackChoices?: readonly PaySheetChoice[];
  switching?: boolean;
  switchError?: boolean;
  onSwitchMethod?: (choice: PaySheetChoice) => void;
}) {
  const t = useTranslations("GuestPay");
  const locale = useLocale();
  const formatted = formatMinorMoney(amountMinor, currency, locale);

  if (phase === "paid") {
    return (
      <section
        data-testid="pay-result-paid"
        className="rounded-2xl border border-border bg-card p-6 text-center shadow-sm"
      >
        <span className="mx-auto flex size-14 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="size-7" aria-hidden="true" />
        </span>
        <h2 className="mt-4 font-serif text-2xl font-semibold text-foreground">{t("paidTitle")}</h2>
        <p className="mt-1 text-2xl font-semibold text-foreground tabular-nums">{formatted}</p>
        <p className="mt-2 text-sm text-muted-foreground">{t("paidCopy")}</p>
        {receiptNumber ? (
          <p data-testid="pay-receipt-number" className="mt-3 inline-flex rounded-full bg-muted px-3 py-1 text-xs font-semibold text-foreground tabular-nums">
            {t("receiptNumber", { number: receiptNumber })}
          </p>
        ) : null}
      </section>
    );
  }

  if (phase === "processing") {
    const hostedOpen = Boolean(redirectHref) && !readOnlyReturn;
    const cardChoice = fallbackChoices.find((choice) => choice.method === "card");
    const promptPayChoice = fallbackChoices.find((choice) => choice.method === "promptpay");
    const transferChoice = fallbackChoices.find((choice) => choice.method === "transfer");
    return (
      <section
        data-testid="pay-result-processing"
        className="rounded-2xl border border-border bg-card p-6 text-center shadow-sm"
      >
        <span className="mx-auto flex size-12 items-center justify-center rounded-full bg-gold/15 text-gold-text">
          <Clock className="size-6" aria-hidden="true" />
        </span>
        <h2 className="mt-4 font-serif text-2xl font-semibold text-foreground">
          {hostedOpen ? t("hostedOpenTitle") : t("processingTitle")}
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          {recoveringPresentation
            ? t("recoveringCopy")
            : hostedOpen
              ? t("hostedOpenCopy")
              : t("processingCopy")}
        </p>
        {redirectHref && !readOnlyReturn ? (
          <div className="mt-5">
            <Button asChild className="min-h-11 w-full sm:w-auto">
              <a href={redirectHref} rel="noopener noreferrer">
                {t("continueToPayment")}
                <ExternalLink className="size-4" aria-hidden="true" />
              </a>
            </Button>
          </div>
        ) : null}
        {hostedOpen && !readOnlyReturn && onSwitchMethod && (promptPayChoice || cardChoice || transferChoice) ? (
          <div data-testid="hosted-fallback-links" className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-sm">
            {promptPayChoice ? (
              <button
                type="button"
                disabled={switching}
                onClick={() => onSwitchMethod(promptPayChoice)}
                className="min-h-11 px-1 font-medium text-primary underline-offset-4 hover:underline disabled:opacity-60"
              >
                {switching ? t("switching") : t("payByPromptPayInstead")}
              </button>
            ) : null}
            {cardChoice ? (
              <button
                type="button"
                disabled={switching}
                onClick={() => onSwitchMethod(cardChoice)}
                className="min-h-11 px-1 font-medium text-primary underline-offset-4 hover:underline disabled:opacity-60"
              >
                {switching ? t("switching") : t("payByCardInstead")}
              </button>
            ) : null}
            {transferChoice ? (
              <button
                type="button"
                disabled={switching}
                onClick={() => onSwitchMethod(transferChoice)}
                className="min-h-11 px-1 font-medium text-primary underline-offset-4 hover:underline disabled:opacity-60"
              >
                {switching ? t("switching") : t("payByTransferInstead")}
              </button>
            ) : null}
          </div>
        ) : null}
        {switchError ? (
          <p role="alert" className="mt-2 text-xs text-destructive">{t("switchError")}</p>
        ) : null}
      </section>
    );
  }

  if (phase === "closed_unpaid") {
    const reasonKey = closedReason && CLOSED_REASON_KEYS.has(closedReason) ? closedReason : "closed";
    return (
      <section
        data-testid="pay-result-closed"
        className="rounded-2xl border border-border bg-card p-5 shadow-sm"
      >
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300">
            <AlertCircle className="size-5" aria-hidden="true" />
          </span>
          <div className="min-w-0 space-y-1">
            <h2 className="text-base font-semibold text-foreground">{t("closedTitle")}</h2>
            <p className="text-sm leading-relaxed text-muted-foreground">{t(`closedReasons.${reasonKey}`)}</p>
            {readOnlyReturn ? (
              <p className="pt-1 text-xs text-muted-foreground">{t("returnReadOnlyNote")}</p>
            ) : null}
          </div>
        </div>
      </section>
    );
  }

  if (phase === "refund_pending" || phase === "refunded") {
    const isPending = phase === "refund_pending";
    return (
      <section
        data-testid={`pay-result-${phase}`}
        className="rounded-2xl border border-border bg-card p-6 text-center shadow-sm"
      >
        <span className="mx-auto flex size-12 items-center justify-center rounded-full bg-muted text-foreground">
          <RotateCcw className="size-6" aria-hidden="true" />
        </span>
        <h2 className="mt-4 font-serif text-2xl font-semibold text-foreground">
          {isPending ? t("refundPendingTitle") : t("refundedTitle")}
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          {isPending ? t("refundPendingCopy", { amount: formatted }) : t("refundedCopy", { amount: formatted })}
        </p>
      </section>
    );
  }

  return (
    <section
      data-testid="pay-result-needs-help"
      className="rounded-2xl border border-border bg-card p-6 text-center shadow-sm"
    >
      <span className="mx-auto flex size-12 items-center justify-center rounded-full bg-gold/15 text-gold-text">
        <HelpCircle className="size-6" aria-hidden="true" />
      </span>
      <h2 className="mt-4 font-serif text-2xl font-semibold text-foreground">
        {deskCollecting ? t("deskCollectingTitle") : t("needsHelpTitle")}
      </h2>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
        {deskCollecting ? t("deskCollectingCopy") : t("needsHelpCopy")}
      </p>
    </section>
  );
}
