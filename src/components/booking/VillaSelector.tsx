import { calculateStayRange } from "convex/shared/stayRange";
import { shownPrice } from "convex/shared/pricing";

import { useLocale, useTranslations } from "use-intl";
import { PropertyImage } from "@/components/property/PropertyImage";
import { SwipeRail } from "@/components/ui/SwipeRail";
import type { BookingProperty } from "@/lib/booking/booking";
import { cn } from "@/lib/utils";
import { formatMoney, formatMoneyRange } from "@/shared/format";

export function VillaSelector({
  properties,
  selectedId,
  availablePropertyIds,
  onSelect,
}: {
  properties: BookingProperty[];
  selectedId: string;
  availablePropertyIds: Set<string>;
  onSelect: (property: BookingProperty) => void;
}) {
  const locale = useLocale();
  const t = useTranslations("Booking");
  const villaT = useTranslations("Villa");
  const pricingT = useTranslations("Pricing");

  function renderCard(item: BookingProperty) {
    const range = item.rangedPrice && calculateStayRange(item.rangedPrice, item, 1);
    const { price, fullPrice } = shownPrice(item);
    const unavailable = !availablePropertyIds.has(item.slug);
    const selected = selectedId === item.slug;

    return (
      <button
        key={item.slug}
        type="button"
        aria-pressed={selected}
        onClick={() => onSelect(item)}
        disabled={unavailable}
        className={cn(
          "group h-full w-full overflow-hidden rounded-xl border bg-card text-left transition",
          selected ? "border-gold ring-2 ring-gold/30" : "border-border hover:border-gold/50",
          unavailable && "cursor-not-allowed opacity-55",
        )}
      >
        <div className="relative aspect-[16/9] md:aspect-[4/3]">
          <PropertyImage
            images={item.images}
            alt={item.name}
            sizes="(min-width: 768px) 33vw, 82vw"
            imgClassName="transition-transform duration-500 group-hover:scale-105"
          />
          {unavailable ? (
            <span className="absolute right-3 top-3 rounded-full bg-destructive px-2.5 py-1 text-[10px] font-bold text-destructive-foreground">
              {t("unavailable")}
            </span>
          ) : null}
          <span className="absolute bottom-3 right-3 rounded-full bg-background/90 px-2.5 py-1 text-[10px] font-bold text-foreground shadow-lg backdrop-blur">
            {t("upToGuests", { count: item.maxGuests })}
          </span>
        </div>
        <div className="p-3">
          <p className="text-sm font-semibold text-foreground">{item.name}</p>
          <p className="text-xs text-muted-foreground">
            {!range && fullPrice ? <><span className="sr-only">{pricingT("standardRate")} </span><s>{formatMoney(fullPrice, item.currency, { locale })}</s> </> : null}
            <span className={cn(!range && fullPrice && "font-semibold text-foreground")}>
              {range ? formatMoneyRange(range.minimumTotal, range.maximumTotal, item.currency, { locale }) : formatMoney(price, item.currency, { locale })}
            </span>
            {villaT("perNight")}
            {!range && fullPrice ? <> · {villaT("directRate")}</> : null}
          </p>
        </div>
      </button>
    );
  }

  return (
    <>
      <div className="md:hidden">
        <SwipeRail
          label={t("villaOptions")}
          viewportClassName="-mx-4 px-4"
          itemClassName="basis-[84%]"
        >
          {properties.map((item) => renderCard(item))}
        </SwipeRail>
      </div>
      <div className="hidden gap-3 md:grid md:grid-cols-3">
        {properties.map((item) => renderCard(item))}
      </div>
    </>
  );
}
