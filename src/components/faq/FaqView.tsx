"use client";

import { api } from "convex/_generated/api";
import { useQuery } from "convex/react";
import {
  directLateCheckout,
  FREE_ARRIVAL_PICKUP_MIN_NIGHTS,
  type GuestPolicy,
} from "convex/shared/guestPolicy";
import { ChevronDown, MessageCircle } from "lucide-react";
import { formatPayMethodList, orderedPublicPayMethods } from "@/components/policies/GoodToKnow";
import { ButtonLink } from "@/components/ui/button";
import { localizeHref, type Locale } from "@/i18n/routing";
import type { PublicPayMethod } from "@/lib/booking/guest-switches";
import { useLocale, useTranslations } from "@/platform/intl";
import Link from "@/platform/link";

/** Fixed allowlist of 12 approved guest FAQ topics (never chat-helper notes or unpublished facts). */
export const APPROVED_FAQ_IDS = [
  "checkInOut",
  "cancellation",
  "payment",
  "directBooking",
  "holdWindow",
  "airportPickup",
  "lateFlight",
  "spaServices",
  "villas360",
  "guestsCapacity",
  "location",
  "contactHelp",
] as const;

export type ApprovedFaqId = (typeof APPROVED_FAQ_IDS)[number];

export type ResolvedFaqItem = {
  id: ApprovedFaqId;
  question: string;
  paragraphs: readonly string[];
  /** Plain-text answer matching the rendered paragraphs, used for FAQPage JSON-LD. */
  plainText: string;
};

type FaqTranslator = (key: string, values?: Record<string, string | number>) => string;

/**
 * Resolves the 12 approved FAQ entries from live Settings facts (`GuestPolicy`, `allInRates`,
 * switched-on `paymentMethods`) and the active locale's `Faq` translator.
 */
export function buildApprovedFaqItems({
  t,
  locale,
  policy,
  allInRates,
  paymentMethods,
}: {
  t: FaqTranslator;
  locale: string;
  policy: GuestPolicy;
  allInRates: boolean;
  paymentMethods: readonly PublicPayMethod[];
}): ResolvedFaqItem[] {
  const lateCheckout = directLateCheckout(policy.checkOutLocal);
  const cancellationText = policy.cancellationText?.trim() || null;
  const enabledMethods = orderedPublicPayMethods(paymentMethods, locale);
  const formattedMethods = formatPayMethodList(
    enabledMethods.map((method) => t(`methods.${method}`)),
    locale,
  );

  const item = (id: ApprovedFaqId, paragraphs: readonly string[]): ResolvedFaqItem => {
    const clean = paragraphs.map((part) => part.trim()).filter(Boolean);
    return {
      id,
      question: t(`items.${id}.question`),
      paragraphs: clean,
      plainText: clean.join(" "),
    };
  };

  const directParts = [
    t("items.directBooking.answerBase", { nights: FREE_ARRIVAL_PICKUP_MIN_NIGHTS }),
    ...(lateCheckout ? [t("items.directBooking.answerLateCheckout", { time: lateCheckout })] : []),
    ...(allInRates ? [t("items.directBooking.answerAllIn")] : []),
  ];

  return [
    item("checkInOut", [
      t("items.checkInOut.answer", { checkIn: policy.checkInLocal, checkOut: policy.checkOutLocal }),
      ...(lateCheckout ? [t("items.checkInOut.lateCheckout", { time: lateCheckout })] : []),
    ]),
    item(
      "cancellation",
      cancellationText
        ? [cancellationText, t("items.cancellation.requestNote")]
        : [t("items.cancellation.answerNone"), t("items.cancellation.requestNote")],
    ),
    item("payment", [
      formattedMethods
        ? t("items.payment.answerMethods", { methods: formattedMethods })
        : t("items.payment.answerNone"),
    ]),
    item("directBooking", directParts),
    item("holdWindow", [t("items.holdWindow.answer", { minutes: policy.newStayHoldMinutes })]),
    item("airportPickup", [t("items.airportPickup.answer", { nights: FREE_ARRIVAL_PICKUP_MIN_NIGHTS })]),
    item("lateFlight", [t("items.lateFlight.answer")]),
    item("spaServices", [t("items.spaServices.answer")]),
    item("villas360", [t("items.villas360.answer")]),
    item("guestsCapacity", [t("items.guestsCapacity.answer")]),
    item("location", [t("items.location.answer")]),
    item("contactHelp", [t("items.contactHelp.answer")]),
  ];
}

/** Serializes the rendered FAQ items as schema.org FAQPage JSON-LD with `<` escaped. */
export function buildFaqJsonLd(items: readonly ResolvedFaqItem[]): string {
  return JSON.stringify({
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((entry) => ({
      "@type": "Question",
      name: entry.question,
      acceptedAnswer: {
        "@type": "Answer",
        text: entry.plainText,
      },
    })),
  }).replace(/</g, "\\u003c");
}

export type FaqViewProps = {
  /** Initial policy read by the route loader for SSR HTML and structured data. */
  initialPolicy: GuestPolicy;
  initialAllInRates: boolean;
  initialPaymentMethods: readonly PublicPayMethod[];
};

/**
 * Approved guest FAQ page (W10a-1).
 *
 * Renders the 12 approved questions using live Settings policy times, verbatim cancellation text,
 * hold window, and switched-on payment methods. Uses native `<details>`/`<summary>` for zero-JS
 * keyboard and screen-reader accessibility, and emits matching `FAQPage` JSON-LD structured data.
 */
export function FaqView({
  initialPolicy,
  initialAllInRates,
  initialPaymentMethods,
}: FaqViewProps) {
  const t = useTranslations("Faq");
  const locale = useLocale() as Locale;
  const profile = useQuery(api.settings.settings.publicProfile, {});
  const switches = useQuery(api.settings.guestPayments.publicSwitches, {});

  // If the owner switches FAQ off live while this page is open, hide its content cleanly.
  if (profile && !profile.guestFaq) return null;

  const policy = profile?.guestPolicy ?? initialPolicy;
  const allInRates = profile?.allInRates ?? initialAllInRates;
  const paymentMethods = switches?.paymentMethods ?? initialPaymentMethods;

  const items = buildApprovedFaqItems({
    t: (key, values) => t(key as never, values as never),
    locale,
    policy,
    allInRates,
    paymentMethods,
  });
  const jsonLd = buildFaqJsonLd(items);
  const chatHref = localizeHref("/chat", locale);

  return (
    <div data-testid="faq-page" className="mx-auto w-full max-w-3xl px-4 pb-16 pt-24 sm:px-6 sm:pt-28">
      {/* nosemgrep: raw-html-sink -- JSON-LD FAQPage with "<" escaped, so it cannot close the script */}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />
      <header>
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-gold-text">{t("eyebrow")}</p>
        <h1 className="mt-2 font-serif text-3xl font-semibold text-foreground sm:text-4xl md:text-5xl">
          {t("title")}
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground sm:text-base">{t("intro")}</p>
      </header>

      <section aria-label={t("listLabel")} className="mt-8 divide-y divide-border rounded-2xl border border-border bg-card shadow-sm">
        {items.map((entry, index) => (
          <details
            key={entry.id}
            open={index === 0 || undefined}
            data-testid={`faq-item-${entry.id}`}
            className="group"
          >
            <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 text-left text-base font-medium text-foreground transition hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
              <span className="min-w-0">{entry.question}</span>
              <ChevronDown
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-180 motion-reduce:transition-none"
              />
            </summary>
            <div className="space-y-3 px-5 pb-5 text-sm leading-relaxed text-muted-foreground sm:text-base">
              {entry.paragraphs.map((paragraph, pIndex) => (
                <p
                  key={`${entry.id}-${pIndex}`}
                  className={entry.id === "cancellation" && pIndex === 0 ? "whitespace-pre-line text-foreground" : undefined}
                >
                  {paragraph}
                </p>
              ))}
              <p className="pt-1">
                <Link
                  href={chatHref}
                  className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  {t("stillUnsure")}
                </Link>
              </p>
            </div>
          </details>
        ))}
      </section>

      <section className="mt-8 rounded-2xl border border-border bg-muted/40 p-5 sm:p-6">
        <h2 className="font-serif text-xl font-semibold text-foreground sm:text-2xl">{t("helpTitle")}</h2>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{t("helpCopy")}</p>
        <div className="mt-4">
          <ButtonLink href={chatHref} variant="primary" className="min-h-11 w-full sm:w-auto">
            <MessageCircle className="size-4 shrink-0" aria-hidden="true" />
            {t("askUs")}
          </ButtonLink>
        </div>
      </section>
    </div>
  );
}
