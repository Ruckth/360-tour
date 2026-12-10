import type { CouponProblem } from "convex/shared/offers";
import { useLocale, useTranslations } from "use-intl";
import { useMemo } from "react";
import { couponProblemMessage, type CouponFormatters, type CouponMessage } from "@/lib/booking/coupon";
import { formatDate, formatDateRange, formatMoney } from "@/shared/format";

/** Guest coupon copy in the active locale: money, dates and the translated problem sentences. */
export function useCouponCopy(currency: string) {
  const locale = useLocale();
  const t = useTranslations("Coupon");
  return useMemo(() => {
    const format: CouponFormatters = {
      money: (amount) => formatMoney(amount, currency, { locale }),
      date: (iso) => formatDate(iso, { locale }),
      range: (from, to) => formatDateRange(from, to, { locale }),
    };
    const text = (message: CouponMessage) => t(message.key, message.values);
    return {
      format,
      text,
      problemText: (problem: CouponProblem) => text(couponProblemMessage(problem, format)),
    };
  }, [currency, locale, t]);
}
