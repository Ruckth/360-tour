import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { shownPrice } from "convex/shared/pricing";
import { calculateStayRange } from "convex/shared/stayRange";
import { PropertyImage } from "@/components/property/PropertyImage";
import { VillaStrip } from "@/components/rooms/VillaStrip";
import type { BookingProperty } from "@/lib/booking/booking";
import { formatMoney, formatMoneyRange } from "@/shared/format";

export function VillaSelector({
  properties,
  selectedId,
  availablePropertyIds,
  onSelect,
  nights = 0,
  named,
}: {
  properties: BookingProperty[];
  selectedId: string;
  availablePropertyIds: Set<string>;
  onSelect: (property: BookingProperty) => void;
  nights?: number;
  /** The guest came for this villa (its own page or a shared link): one row, the others behind "Change". */
  named?: string;
}) {
  const locale = useLocale();
  const t = useTranslations("Booking");
  const villaT = useTranslations("Villa");
  const [changing, setChanging] = useState(false);
  // One row only for the villa already chosen: a guest whose villa is gone still has to tap another.
  const only = properties.find((villa) => villa.slug === selectedId && (villa.slug === named || properties.length === 1));

  const row = only && !changing && availablePropertyIds.has(only.slug);
  // Once the villas are shown they stay shown: nothing folds away under the guest's finger.
  if (!row && !changing) setChanging(true);

  if (row) {
    const range = only.rangedPrice && calculateStayRange(only.rangedPrice, only, 1);
    const { price, fullPrice } = shownPrice(only);
    return (
      <div className="flex flex-wrap items-center gap-3" data-testid="booking-villa-row">
        <span className="block h-14 w-20 shrink-0 overflow-hidden rounded-lg">
          <PropertyImage images={only.images} alt={only.name} name={only.name} sizes="80px" />
        </span>
        <span className="min-w-[min(7rem,100%)] flex-1">
          <span className="block font-serif text-base font-semibold leading-snug text-foreground">{only.name}</span>
          <span data-testid="villa-card-rate" className="block text-sm text-muted-foreground tabular-nums">
            {!range && fullPrice ? <><s>{formatMoney(fullPrice, only.currency, { locale })}</s> </> : null}
            <span className="font-semibold text-foreground">{range ? formatMoneyRange(range.minimumTotal, range.maximumTotal, only.currency, { locale }) : formatMoney(price, only.currency, { locale })}</span>
            {villaT("perNight")}
            {" · "}{villaT("guests", { count: only.maxGuests })}
          </span>
        </span>
        {properties.length > 1 ? (
          <button type="button" onClick={() => setChanging(true)} className="min-h-11 shrink-0 rounded-sm px-1 text-sm font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring">{t("changeVilla")}</button>
        ) : null}
      </div>
    );
  }

  return (
    <VillaStrip
      villas={properties.map((villa) => ({ ...villa, key: villa.slug }))}
      nights={nights}
      label={t("villaOptions")}
      selected={selectedId}
      onSelect={onSelect}
      taken={(villa) => !availablePropertyIds.has(villa.slug)}
      takenLabel={t("unavailable")}
    />
  );
}
