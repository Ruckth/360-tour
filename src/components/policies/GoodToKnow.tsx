"use client";

import { api } from "convex/_generated/api";
import { useQuery } from "convex/react";
import type { GuestPolicy, StayTerms } from "convex/shared/guestPolicy";
import { CalendarX2, ChevronRight, Clock, CreditCard, Users } from "lucide-react";
import { localizeHref, type Locale } from "@/i18n/routing";
import type { PublicPayMethod } from "@/lib/booking/guest-switches";
import { cn } from "@/lib/utils";
import { useLocale, useTranslations } from "@/platform/intl";
import Link from "@/platform/link";

const DEFAULT_METHOD_ORDER: readonly PublicPayMethod[] = ["card", "promptpay", "transfer"];
const THAI_METHOD_ORDER: readonly PublicPayMethod[] = ["promptpay", "transfer", "card"];

/** Ordered, deduplicated list of currently enabled public payment methods for a guest locale. */
export function orderedPublicPayMethods(
  methods: readonly PublicPayMethod[],
  locale: string,
): PublicPayMethod[] {
  const order = locale === "th" ? THAI_METHOD_ORDER : DEFAULT_METHOD_ORDER;
  return order.filter((method) => methods.includes(method));
}

/** Formats localized payment method labels ("card or Thai QR (PromptPay)") using Intl.ListFormat. */
export function formatPayMethodList(
  labels: readonly string[],
  locale: string,
): string {
  if (labels.length === 0) return "";
  if (labels.length === 1) return labels[0];
  try {
    if (typeof Intl.ListFormat === "function") {
      return new Intl.ListFormat(locale, { style: "long", type: "disjunction" }).format(labels);
    }
  } catch {
    // Fall back to a plain separator when a runtime lacks ListFormat for the locale.
  }
  return labels.join(" / ");
}

export type GoodToKnowProps = {
  /** Optional policy from SSR or caller; falls back to live Settings (`publicProfile`). */
  policy?: GuestPolicy | null;
  /**
   * Optional frozen stay terms (for My trip). When provided, its saved cancellation wording is used
   * instead of today's Settings text; an unsaved or blank term hides the cancellation line cleanly.
   */
  cancellationTerms?: StayTerms;
  /** Optional explicit enabled payment methods; falls back to live `publicSwitches.paymentMethods`. */
  paymentMethods?: readonly PublicPayMethod[];
  /** Optional villa guest capacity line ("Up to N guests"). */
  maxGuests?: number;
  /** Optional override for the `guestPolicyPanels` switch; defaults to live Settings. */
  enabled?: boolean;
  /** Optional override for the FAQ link; defaults to live `guestFaq` switch in Settings. */
  showFaqLink?: boolean;
  /** Use plain `<a href>` instead of router `<Link>` (required on secret-link pages like My trip). */
  plainLinks?: boolean;
  className?: string;
};

/**
 * "Good to know" guest policy panel (W10a-1), shared by villa detail, booking, and My trip (WIRE-2).
 *
 * Reads live check-in/check-out times, verbatim cancellation policy, and switches from Settings so
 * updates apply without a release. Stays hidden while `guestPolicyPanels` is off, hides any absent
 * policy line cleanly (no empty headings), names only switched-on payment methods, and links to
 * `/faq` only while `guestFaq` is on.
 */
export function GoodToKnow({
  policy: policyProp,
  cancellationTerms,
  paymentMethods: paymentMethodsProp,
  maxGuests,
  enabled: enabledProp,
  showFaqLink: showFaqLinkProp,
  plainLinks = false,
  className,
}: GoodToKnowProps) {
  const t = useTranslations("GoodToKnow");
  const locale = useLocale() as Locale;
  const needProfile = policyProp === undefined || enabledProp === undefined || showFaqLinkProp === undefined;
  const profile = useQuery(api.settings.settings.publicProfile, needProfile ? {} : "skip");
  const switches = useQuery(
    api.settings.guestPayments.publicSwitches,
    paymentMethodsProp !== undefined ? "skip" : {},
  );

  const enabled = enabledProp ?? (profile?.guestPolicyPanels === true);
  if (!enabled) return null;

  const activePolicy = policyProp !== undefined ? policyProp : profile?.guestPolicy ?? null;
  const checkIn = activePolicy?.checkInLocal?.trim() || null;
  const checkOut = activePolicy?.checkOutLocal?.trim() || null;
  const hasTimes = Boolean(checkIn && checkOut);

  const cancellationText =
    cancellationTerms !== undefined
      ? (cancellationTerms.saved ? cancellationTerms.cancellationText?.trim() || null : null)
      : activePolicy?.cancellationText?.trim() || null;

  const rawMethods = paymentMethodsProp ?? switches?.paymentMethods ?? [];
  const enabledMethods = orderedPublicPayMethods(rawMethods, locale);
  const methodsText = formatPayMethodList(
    enabledMethods.map((method) => t(`methods.${method}`)),
    locale,
  );

  const guestLimit = typeof maxGuests === "number" && Number.isInteger(maxGuests) && maxGuests > 0
    ? maxGuests
    : null;

  if (!hasTimes && !cancellationText && !methodsText && guestLimit === null) {
    return null;
  }

  const showFaq = showFaqLinkProp ?? (profile?.guestFaq === true);
  const faqHref = localizeHref("/faq", locale);
  const faqLinkClass =
    "mt-4 inline-flex min-h-11 items-center gap-1 text-sm font-medium text-primary underline-offset-4 transition hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

  return (
    <section
      aria-labelledby="good-to-know-heading"
      data-testid="good-to-know"
      className={cn("rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-sm md:p-6", className)}
    >
      <h2 id="good-to-know-heading" className="font-serif text-xl font-semibold text-foreground md:text-2xl">
        {t("title")}
      </h2>
      <ul className="mt-4 space-y-3 text-sm leading-relaxed text-muted-foreground">
        {hasTimes && checkIn && checkOut ? (
          <li data-testid="good-to-know-times" className="flex items-start gap-3">
            <Clock className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden="true" />
            <span>{t("checkInOut", { checkIn, checkOut })}</span>
          </li>
        ) : null}
        {cancellationText ? (
          <li data-testid="good-to-know-cancellation" className="flex items-start gap-3">
            <CalendarX2 className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden="true" />
            <span className="whitespace-pre-line">{cancellationText}</span>
          </li>
        ) : null}
        {methodsText ? (
          <li data-testid="good-to-know-payments" className="flex items-start gap-3">
            <CreditCard className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden="true" />
            <span>{t("payBy", { methods: methodsText })}</span>
          </li>
        ) : null}
        {guestLimit !== null ? (
          <li data-testid="good-to-know-guests" className="flex items-start gap-3">
            <Users className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden="true" />
            <span>{t("maxGuests", { count: guestLimit })}</span>
          </li>
        ) : null}
      </ul>
      {showFaq ? (
        plainLinks ? (
          <a href={faqHref} data-testid="good-to-know-faq-link" className={faqLinkClass}>
            {t("readAllFaqs")}
            <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
          </a>
        ) : (
          <Link href={faqHref} data-testid="good-to-know-faq-link" className={faqLinkClass}>
            {t("readAllFaqs")}
            <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
          </Link>
        )
      ) : null}
    </section>
  );
}
