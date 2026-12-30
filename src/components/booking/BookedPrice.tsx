import { Sparkles } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { PriceLines } from "@/components/booking/BookingPriceSummary";
import { useCouponCopy } from "@/components/booking/coupon-copy";
import { bookedPriceView } from "@/lib/booking/coupon";
import type { PublicBooking } from "@/lib/booking/backend-types";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";

/**
 * A booked stay's price on the pay and success pages, from the booking record itself: the stay
 * price, the coupon line when it was priced with one (otherwise the direct discount) and the total.
 * A custom price shows only the stay price and the agreed price.
 */
export function BookedPrice({ booking, showSaving = false, className }: { booking: PublicBooking; showSaving?: boolean; className?: string }) {
  const locale = useLocale();
  const t = useTranslations("Coupon");
  const copy = useCouponCopy(booking.currency);
  if (booking.subtotal === undefined) return null;
  const view = bookedPriceView(booking);
  // A price-range stay whose code took nothing off its final price: the guest reads why, as staff do.
  const { couponCode: code, couponNotUsed: notUsed } = booking.rangeFinal ?? {};
  const note = !code || !notUsed ? null
    : notUsed.code === "direct_better" ? t("summaryWorse", { code }) : t("summaryNotUsed", { code, reason: copy.problemText(notUsed) });
  const money = (amount: number) => formatMoney(amount, booking.currency, { locale });
  return (
    <div className={cn("grid gap-3", className)}>
      <div data-testid="booked-price" className="rounded-xl border border-border p-4 text-left text-sm text-muted-foreground">
        <PriceLines
          currency={booking.currency}
          priceLabel={t("stayPrice")}
          subtotal={booking.subtotal}
          lines={view.lines}
          note={note}
          total={booking.total}
          totalLabel={view.totalLabel === "agreedPrice" ? t("agreedPrice") : undefined}
        />
      </div>
      {showSaving && view.saving ? (
        <p className="flex items-center gap-2 rounded-xl bg-gold/10 px-3 py-2.5 text-left text-sm font-semibold text-foreground">
          <Sparkles aria-hidden className="size-4 shrink-0 text-gold-text" />
          {t("youSaved", { amount: money(view.saving.amount), code: view.saving.code })}
        </p>
      ) : null}
    </div>
  );
}
