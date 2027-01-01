import { api } from "convex/_generated/api";
import { calendarMonths, monthOf, stayMonths } from "convex/shared/calendar";
import { MAX_STAY_NIGHTS } from "convex/shared/dates";
import { calculateDirectQuote } from "convex/shared/pricing";
import { BOOKING_RULE_DEFAULTS } from "convex/shared/siteSettings";
import { calculateStayRange } from "convex/shared/stayRange";
import { resortTodayIso } from "convex/shared/time";
import { useConvex, useQuery } from "convex/react";
import { useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { BookingRangePicker, type BookingRangePickerHandle } from "@/components/booking/BookingDatePicker";
import { PriceLines } from "@/components/booking/BookingPriceSummary";
import { StayRangeSummary } from "@/components/booking/StayRangeSummary";
import { useBookingCouponState } from "@/components/booking/useBookingCouponState";
import { useOtaComparison } from "@/components/pricing/OtaRateComparison";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { addDaysIso, dateToIso, isDateInIsoList, nightsBetweenIso, rangeIntersectsDates } from "@/lib/booking/dates";
import { saveLastStay } from "@/lib/booking/last-stay";
import { saveStayDates, useStayDates } from "@/lib/booking/stay-dates";
import { useGuestFacts } from "@/lib/booking/use-guest-facts";
import { useVillaBlockedMonths } from "@/lib/booking/use-blocked-dates";
import type { PublicVilla } from "@/lib/villas";

const nothing = () => {};

/**
 * Pick nights on the villa page: taken nights are greyed, and the total below comes from the same price
 * rule and server answers as the booking page. Book, beside it, carries the dates.
 */
export function VillaStay({ property, open }: { property: PublicVilla; open: boolean }) {
  const t = useTranslations("Booking");
  const villaT = useTranslations("Villa");
  const client = useConvex();
  const picker = useRef<BookingRangePickerHandle>(null);
  const opened = useRef(false);
  const dates = useStayDates();
  const rules = useQuery(api.settings.settings.publicProfile, {})?.bookingRules ?? BOOKING_RULE_DEFAULTS;
  const taxIncluded = useGuestFacts()?.allInRates;
  // The live price, which checkout charges; the server-rendered one until it answers.
  const live = useOtaComparison(property.id) ?? property;
  const todayIso = resortTodayIso();
  const maxCheckIn = addDaysIso(todayIso, rules.maxAdvanceDays);
  // The same rules as the booking page applies to dates it is handed.
  const checkIn = dates.checkIn >= todayIso && dates.checkIn <= maxCheckIn ? dates.checkIn : "";
  const kept = nightsBetweenIso(checkIn, dates.checkOut);
  const checkOut = kept >= rules.minNights && kept <= MAX_STAY_NIGHTS ? dates.checkOut : "";
  const nights = nightsBetweenIso(checkIn, checkOut);
  const [visibleMonth, setVisibleMonth] = useState(() => monthOf(checkOut || checkIn || todayIso));
  const { blockedDates, pendingMonths, failedMonths, retry } = useVillaBlockedMonths(
    client, property._id, calendarMonths({ visibleMonth, checkIn, checkOut, today: todayIso }),
  );
  const unknown = new Set([...pendingMonths, ...failedMonths]);
  const blocked = new Set(blockedDates);
  const stayKnown = !stayMonths(checkIn, checkOut).some((month) => unknown.has(month));
  const taken = rangeIntersectsDates(blockedDates, checkIn, checkOut);
  const price = { pricePerNight: live.pricePerNight, directDiscountPercent: live.directDiscountPercent, currency: live.currency };
  const range = live.rangedPrice && { ...calculateStayRange(live.rangedPrice, price, nights), currency: price.currency, conditions: live.rangedPrice.conditions };
  const coupon = useBookingCouponState({
    initialCoupon: "",
    liveClient: client,
    property: { slug: property.id, source: "live", currency: price.currency },
    checkIn,
    checkOut,
    nights,
    quote: calculateDirectQuote(price, nights),
    setError: nothing,
    setPriceRaise: nothing,
  });

  function change(next: { checkIn: string; checkOut: string }) {
    saveStayDates(next);
    saveLastStay({ unit: property.id, ...next });
  }

  return (
    <div className="space-y-3">
      <BookingRangePicker
        joined
        pickerRef={picker}
        onReady={() => {
          // Tapped before the calendar was there: it opens now.
          if (open && !opened.current) {
            opened.current = true;
            window.requestAnimationFrame(() => picker.current?.openCheckIn());
          }
        }}
        minNights={rules.minNights}
        maxCheckIn={maxCheckIn}
        checkIn={checkIn}
        checkOut={checkOut}
        onChange={change}
        isDateDisabled={(date) => {
          const iso = dateToIso(date);
          return iso < todayIso || unknown.has(monthOf(iso)) || isDateInIsoList(date, blocked);
        }}
        unavailableDates={blockedDates}
        onMonthChange={(month) => setVisibleMonth(monthOf(dateToIso(month)))}
        isMonthLoading={(month) => unknown.has(monthOf(dateToIso(month)))}
        helperText={checkIn && !checkOut ? t("selectCheckout") : undefined}
      />
      {failedMonths.length > 0 ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          <span>{t("availabilityLoadFailed")}</span>
          <Button type="button" size="sm" variant="ghost" className="min-h-11" onClick={retry}>{t("retryAvailability")}</Button>
        </div>
      ) : null}
      {taken ? (
        <Alert variant="destructive"><AlertDescription>{t("notAvailableShort", { propertyName: property.name })}</AlertDescription></Alert>
      ) : nights > 0 && stayKnown ? (
        <div data-testid="villa-stay-total" aria-live="polite" className="text-sm text-muted-foreground">
          {range ? <StayRangeSummary offer={range} /> : (
            <PriceLines
              currency={price.currency}
              priceLabel={`${coupon.couponCopy.format.money(price.pricePerNight)} ${villaT("perNight")} x ${nights}`}
              subtotal={coupon.price.subtotal}
              lines={coupon.price.lines}
              total={coupon.price.total}
              note={coupon.couponNote}
              taxIncluded={taxIncluded}
            />
          )}
        </div>
      ) : null}
    </div>
  );
}
