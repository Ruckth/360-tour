import type { RangedPrice } from "convex/shared/rangedPrice";
import { calculateStayRange } from "convex/shared/stayRange";
import { shownPrice } from "convex/shared/pricing";
import { Check, Waves } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import type { ReactNode } from "react";
import { PropertyImage } from "@/components/property/PropertyImage";
import type { Href } from "@/platform/href";
import Link from "@/platform/link";
import { cn } from "@/lib/utils";
import { formatMoney, formatMoneyRange } from "@/shared/format";

/** Only what is saved on a villa: a fact that is missing is left out, never guessed. */
export type StripVilla = {
  name: string;
  images: string[];
  maxGuests: number;
  bedrooms?: number;
  area?: number;
  amenities?: string[];
  pricePerNight: number;
  directDiscountPercent: number;
  currency: string;
  rangedPrice?: RangedPrice;
};

/** The saved amenity that names a pool, in any guest language. */
const POOL = /pool|สระว่ายน้ำ|สระส่วนตัว|泳池|游泳池|プール|수영장|piscin|бассейн|पूल/i;

/**
 * Villas side by side, compared row for row: photo, name, guests, beds, size drawn as a bar, pool and price.
 * Two or three share the width; more run sideways with the next one showing. With `href` the photo and name
 * link to the villa; with `onSelect` each column is a choice.
 */
export function VillaStrip<T extends StripVilla & { key: string }>({ villas, nights, label, href, selected, onSelect, taken, takenLabel, overlay }: {
  villas: T[];
  /** The guest's chosen nights, or 0 before both dates are picked. */
  nights: number;
  label: string;
  href?: (villa: T) => Href;
  selected?: string;
  onSelect?: (villa: T) => void;
  taken?: (villa: T) => boolean;
  takenLabel: string;
  /** A control laid over a photo, outside its link. */
  overlay?: (villa: T) => ReactNode;
}) {
  const largest = Math.max(1, ...villas.map((villa) => villa.area ?? 0));
  const width = villas.length === 1
    ? "w-full max-w-md"
    : villas.length === 2
      ? "min-w-[5.75rem] basis-0 grow"
      : villas.length === 3
        ? "min-w-[5.75rem] basis-0 grow"
        : cn("min-w-[5.75rem] shrink-0 basis-[30%]", villas.length === 4 ? "md:shrink md:grow md:basis-0" : "md:basis-[23%]");
  return (
    <ul
      data-villa-strip
      aria-label={label}
      className={cn(
        "flex items-stretch gap-3 md:gap-6",
        villas.length === 1 && "justify-center",
        // Padding keeps the focus ring and the chosen villa's ring inside the scroller. A column is never
        // narrower than a price needs: with very large text the strip scrolls in itself, not the page.
        villas.length > 1 && "-mx-1 snap-x overflow-x-auto p-1 [scrollbar-width:thin]",
      )}
    >
      {villas.map((villa) => {
        // A villa that is a link is its own article, with whatever lies over its photo inside it.
        const Item = onSelect ? "div" : "article";
        return (
          <li key={villa.key} className={cn("snap-start", width)}>
            <Item className="relative block h-full">
              <Column villa={villa} nights={nights} largest={largest} href={href?.(villa)} selected={selected === villa.key} onSelect={onSelect} taken={taken?.(villa) ?? false} takenLabel={takenLabel} />
              {overlay ? <div className="pointer-events-none absolute inset-x-0 top-0 flex aspect-[4/3] items-end justify-end p-1 [&>*]:pointer-events-auto">{overlay(villa)}</div> : null}
            </Item>
          </li>
        );
      })}
    </ul>
  );
}

function Column<T extends StripVilla & { key: string }>({ villa, nights, largest, href, selected, onSelect, taken, takenLabel }: {
  villa: T;
  nights: number;
  largest: number;
  href?: Href;
  selected: boolean;
  onSelect?: (villa: T) => void;
  taken: boolean;
  takenLabel: string;
}) {
  const locale = useLocale();
  const villaT = useTranslations("Villa");
  const pricingT = useTranslations("Pricing");
  const range = (count: number) => villa.rangedPrice && calculateStayRange(villa.rangedPrice, villa, count);
  const night = range(1);
  const { price, fullPrice } = shownPrice(villa);
  const stay = nights ? range(nights) : undefined;
  const discounted = !night && fullPrice !== undefined;
  const pool = villa.amenities?.find((amenity) => POOL.test(amenity));

  const photo = (
    <span className={cn("relative block aspect-[4/3] overflow-hidden rounded-lg", onSelect && "md:aspect-[16/9]", selected && "ring-2 ring-gold ring-offset-2 ring-offset-background")}>
      <PropertyImage images={villa.images} alt="" name="" sizes="(min-width: 768px) 33vw, 34vw" />
      {selected ? <span className="absolute left-1 top-1 grid size-5 place-items-center rounded-full bg-gold text-navy"><Check className="size-3.5" aria-hidden="true" /></span> : null}
    </span>
  );
  const name = <span className={cn("mt-2 block break-words font-serif text-sm font-semibold leading-snug text-foreground md:text-lg", selected && "underline decoration-gold decoration-2 underline-offset-4")}>{villa.name}</span>;
  const facts = (
    <span className="mt-1 block text-xs leading-relaxed text-muted-foreground md:text-sm">
      <span className="block">{villaT("guests", { count: villa.maxGuests })}</span>
      {villa.bedrooms ? <span className="block">{villaT("bedroomsShort", { count: villa.bedrooms })}</span> : null}
      {villa.area ? (
        <span className="block">
          <span className="block tabular-nums">{villa.area} m²</span>
          <span className="block h-1 rounded-full bg-muted-foreground/20" aria-hidden="true"><span className="block h-full rounded-full bg-gold" style={{ width: `${Math.round((villa.area / largest) * 100)}%` }} /></span>
        </span>
      ) : null}
      {pool ? <span className="mt-1 flex items-start gap-1"><Waves className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /><span className="min-w-0">{pool}</span></span> : null}
    </span>
  );
  const rate = (
    <span data-testid="villa-card-rate" className="mt-2 block text-xs leading-snug text-muted-foreground tabular-nums md:text-sm">
      {taken ? <span className="block font-semibold text-foreground">{takenLabel}</span> : <>
        {discounted ? <span className="block"><span className="sr-only">{pricingT("standardRate")} </span><s>{formatMoney(fullPrice, villa.currency, { locale })}</s> <span className="text-[10px] font-medium text-gold-text md:text-xs">{villaT("directRate")}</span></span> : null}
        <span className="block">
          <span className="font-semibold text-foreground">{night ? formatMoneyRange(night.minimumTotal, night.maximumTotal, villa.currency, { locale }) : formatMoney(price, villa.currency, { locale })}</span>
          <span>{villaT("perNight")}</span>
        </span>
        {nights ? (
          <span className="mt-1 block">
            <span className="block font-semibold text-foreground">{stay ? formatMoneyRange(stay.minimumTotal, stay.maximumTotal, villa.currency, { locale }) : formatMoney(shownPrice(villa, nights).price, villa.currency, { locale })}</span>
            <span className="block">{pricingT("forNights", { count: nights })}</span>
          </span>
        ) : null}
      </>}
    </span>
  );

  if (onSelect) {
    return (
      <button type="button" aria-pressed={selected} disabled={taken} onClick={() => onSelect(villa)}
        className="flex h-full w-full flex-col rounded-lg text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-55">
        {photo}{name}{facts}<span className="mt-auto block">{rate}</span>
      </button>
    );
  }
  return (
    <div className="flex h-full flex-col">
      <h3>
        {/* No preload: the room page loads from the server per villa, and a pointer crossing the list would load each. */}
        <Link href={href ?? "/"} preload={false} className="block rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          {photo}{name}
        </Link>
      </h3>
      {facts}
      <div className="mt-auto">{rate}</div>
    </div>
  );
}
