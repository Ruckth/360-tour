import { useLocale, useTranslations } from "use-intl";
import { formatMoney, formatMoneyRange } from "@/shared/format";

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
  const deposit = formatMoney(offer.dueNow, offer.currency, { locale });
  return (
    <div className={className}>
      <p className="font-semibold">{t("stayPriceRange", { range: formatMoneyRange(offer.minimumTotal, offer.maximumTotal, offer.currency, { locale }) })}</p>
      {showDeposit && <p>{t("stayDeposit", { amount: deposit })}</p>}
      <p className="mt-2 whitespace-pre-wrap break-words">{offer.conditions}</p>
      {offer.couponCode && <p>{t("stayCouponLater", { code: offer.couponCode })}</p>}
      {offer.cancellationPolicy && <p className="mt-2 whitespace-pre-wrap break-words">{offer.cancellationPolicy}</p>}
    </div>
  );
}
