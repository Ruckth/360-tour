import { useStayDates, villaBookingPath } from "@/lib/booking/stay-dates";
import { calculateStayRange } from "convex/shared/stayRange";
import type { MouseEventHandler, ReactNode } from "react";

import Link from "@/platform/link";
import { useHydrated } from "@tanstack/react-router";
import { Check, Globe2, ShieldCheck } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { BookFacts } from "@/components/booking/BookFacts";
import { OtaRateComparison, useOtaComparison } from "@/components/pricing/OtaRateComparison";
import { Button } from "@/components/ui/button";
import { localizeHref } from "@/i18n/routing";
import { shownPrice } from "convex/shared/pricing";
import { getLocalizedDirectBenefits } from "@/lib/i18n/direct-benefits";
import { usePublicMessages } from "@/lib/i18n/use-public-messages";
import { useGuestFacts } from "@/lib/booking/use-guest-facts";
import { type PublicVilla } from "@/lib/villas";
import { formatMoney, formatMoneyRange } from "@/shared/format";

export function PriceComparison({
  property,
  onOpen360,
  onPreload360,
  stay,
}: {
  property: Pick<PublicVilla, "id" | "pricePerNight" | "rangedPrice" | "directDiscountPercent" | "currency">;
  onOpen360?: MouseEventHandler<HTMLButtonElement>;
  onPreload360?: () => void;
  /** The villa's free nights, under the nightly price. */
  stay?: ReactNode;
}) {
  const hydrated = useHydrated();
  const locale = useLocale();
  const t = useTranslations("Villa");
  const pricingT = useTranslations("Pricing");
  const propertyId = property.id;
  const comparison = useOtaComparison(propertyId);
  const dates = useStayDates();
  // The same perk rules as everywhere (W11): late check-out and the all-in claim need the live facts.
  const facts = useGuestFacts();
  const benefits = getLocalizedDirectBenefits(usePublicMessages(), { checkOutLocal: facts?.policy.checkOutLocal, allInRates: facts?.allInRates });
  // Server-rendered villa pricing, refreshed by the live Convex query (what checkout charges).
  const pricePerNight = comparison?.pricePerNight ?? property.pricePerNight;
  const discountPercent = comparison?.directDiscountPercent ?? property.directDiscountPercent;
  const currency = comparison?.currency ?? property.currency;
  const rangedPrice = comparison ? comparison.rangedPrice : property.rangedPrice;
  const range = rangedPrice && calculateStayRange(rangedPrice, { currency, directDiscountPercent: discountPercent }, 1);
  const { price: directRate, fullPrice } = shownPrice({ pricePerNight, directDiscountPercent: discountPercent, currency });

  return (
    <aside className="rounded-2xl border border-border bg-card p-5 shadow-lg">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-gold-text">
            {t("directRate")}
          </p>
          <p className="mt-1 flex flex-wrap items-baseline gap-x-2">
            <span className="text-3xl font-bold text-foreground">
              {range ? formatMoneyRange(range.minimumTotal, range.maximumTotal, currency, { locale }) : formatMoney(directRate, currency, { locale })}
            </span>
            {!range && fullPrice ? (
              <s className="text-sm text-muted-foreground">
                <span className="sr-only">{pricingT("standardRate")} </span>
                {formatMoney(fullPrice, currency, { locale })}
              </s>
            ) : null}
          </p>
          <p className="text-sm text-muted-foreground">{t("perNightWords")}</p>
        </div>
        {discountPercent > 0 ? (
          <div className="shrink-0 rounded-full bg-gold/10 px-3 py-1 text-xs font-semibold text-gold-text">
            {pricingT("directDiscount", { percent: discountPercent / 100 })}
          </div>
        ) : null}
      </div>
      {comparison && !range ? (
        <OtaRateComparison
          className="mt-5"
          rates={comparison.rates}
          currency={comparison.currency}
          directTotal={directRate}
          showLinks
        />
      ) : null}
      {stay}
      <div className="mt-5 space-y-2">
        {benefits.slice(0, 5).map((benefit) => (
          <div key={benefit.benefit} className="flex items-center gap-2 text-sm text-muted-foreground">
            {benefit.directOnly ? (
              <ShieldCheck className="h-4 w-4 text-gold" />
            ) : (
              <Check className="h-4 w-4 text-gold" />
            )}
            {benefit.benefit}
          </div>
        ))}
      </div>
      <div className="mt-5 grid gap-2">
        <Link
          href={localizeHref(villaBookingPath(propertyId, dates), locale)}
          className="inline-flex items-center justify-center rounded-lg bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground transition hover:bg-primary/90"
        >
          {t("bookDirect")}
        </Link>
        {onOpen360 ? (
          <Button
            variant="outline"
            size="lg"
            disabled={!hydrated}
            aria-haspopup="dialog"
            onClick={onOpen360}
            onFocus={onPreload360}
            onPointerEnter={onPreload360}
            onTouchStart={onPreload360}
            className="w-full bg-card"
          >
            <Globe2 className="h-4 w-4" />
            {t("explore360First")}
          </Button>
        ) : null}
      </div>
      <BookFacts className="mt-2" />
    </aside>
  );
}
