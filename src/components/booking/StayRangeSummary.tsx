import { useLocale, useTranslations } from "@/platform/intl";
import { currencyPrefix } from "@/lib/villas";
import { satangToBaht } from "convex/shared/money";

export function stayRangeMoney(currency: string, minimum: number, maximum: number, locale?: string) {
  const money = (amount: number) => `${currencyPrefix(currency)}${satangToBaht(amount).toLocaleString(locale)}`;
  return `${money(minimum)} – ${money(maximum)}`;
}

export function StayRangeSummary({ offer, className, showDeposit = true }: {
  offer: {
    currency: string;
    minimumTotal: number;
    maximumTotal: number;
    dueNow: number;
    conditions: string;
    cancellationPolicy?: string;
    couponCode?: string | null;
  };
  className?: string;
  showDeposit?: boolean;
}) {
  const locale = useLocale();
  const t = useTranslations("Booking");
  const deposit = `${currencyPrefix(offer.currency)}${satangToBaht(offer.dueNow).toLocaleString(locale)}`;
  return (
    <div className={className}>
      <p className="font-semibold">{t("stayPriceRange", { range: stayRangeMoney(offer.currency, offer.minimumTotal, offer.maximumTotal, locale) })}</p>
      {showDeposit && <p>{t("stayDeposit", { amount: deposit })}</p>}
      <p className="mt-2 whitespace-pre-wrap break-words">{offer.conditions}</p>
      {offer.couponCode && <p>{t("stayCouponLater", { code: offer.couponCode })}</p>}
      {offer.cancellationPolicy && <p className="mt-2 whitespace-pre-wrap break-words">{offer.cancellationPolicy}</p>}
    </div>
  );
}
