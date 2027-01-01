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

/** The saved amenity that names a pool to swim in, in any guest language: not a pool table or a whirlpool. */
const POOL = /\b(?:swimming)?pools?\b(?!\s*table)|สระว่ายน้ำ|สระส่วนตัว|泳池|游泳池|プール|수영장|piscin|бассейн|पूल/i;

/** A box that lays what is in it on the list's seven rows. */
const ROWS = "row-span-7 grid grid-cols-[minmax(0,1fr)] grid-rows-subgrid content-start";

/**
 * Villas side by side, compared row for row: photo, name, guests, beds, size drawn as a bar, pool and price.
 * Two or three share the width; more run sideways with the next one showing. With `href` the photo and name
 * link to the villa; with `onSelect` each column is a choice. The rows are the list's own (`ROWS`), so a name on
 * two lines or a fact one villa lacks leaves the others in line; a browser without subgrid shows each by itself.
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
  // The bar compares: with one size there is nothing to compare it to.
  const areas = villas.flatMap((villa) => villa.area ? [villa.area] : []);
  const largest = areas.length > 1 ? Math.max(...areas) : 0;
  const columns = villas.length === 1
    ? "auto-cols-[minmax(0,28rem)] justify-center"
    : villas.length <= 3
      ? "auto-cols-[minmax(5.75rem,1fr)]"
      : cn("auto-cols-[max(5.75rem,27%)]", villas.length === 4 ? "md:auto-cols-[minmax(5.75rem,1fr)]" : "md:auto-cols-[23%]");
  return (
    <ul
      data-villa-strip
      aria-label={label}
      className={cn(
        "grid grid-flow-col grid-rows-[repeat(7,auto)] gap-x-3 md:gap-x-6", columns,
        // Padding keeps the focus ring and the chosen villa's ring inside the scroller. A column is never
        // narrower than a price needs: with very large text the strip scrolls in itself, not the page.
        villas.length > 1 && "-mx-1 snap-x overflow-x-auto p-1 [scrollbar-width:thin]",
      )}
    >
      {villas.map((villa) => {
        // A villa that is a link is its own article, with whatever lies over its photo inside it.
        const Item = onSelect ? "div" : "article";
        return (
          <li key={villa.key} className={cn("min-w-0 snap-start", ROWS)}>
            <Item className={cn("relative", ROWS)}>
              <Column villa={villa} nights={nights} largest={largest} href={href?.(villa)} selected={selected === villa.key} onSelect={onSelect} taken={taken?.(villa) ?? false} takenLabel={takenLabel} />
              {overlay ? <div className="pointer-events-none absolute inset-x-0 top-0 flex aspect-[3/4] items-end justify-end p-1 md:aspect-[4/3] [&>*]:pointer-events-auto">{overlay(villa)}</div> : null}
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
    <span className={cn("relative row-start-1 block overflow-hidden rounded-lg", onSelect ? "aspect-[4/3] md:aspect-[16/9]" : "aspect-[3/4] md:aspect-[4/3]", selected && "ring-2 ring-gold ring-offset-2 ring-offset-background")}>
      <PropertyImage images={villa.images} alt="" name="" sizes="(min-width: 768px) 33vw, 34vw" />
      {selected ? <span className="absolute left-1 top-1 grid size-5 place-items-center rounded-full bg-gold text-navy"><Check className="size-3.5" aria-hidden="true" /></span> : null}
    </span>
  );
  const name = <span className={cn("row-start-2 mb-1 mt-2 block break-words font-serif text-sm font-semibold leading-snug text-foreground md:text-lg", selected && "underline decoration-gold decoration-2 underline-offset-4")}>{villa.name}</span>;
  const fact = "text-xs leading-relaxed text-muted-foreground md:text-sm";
  const facts = <>
    <span className={cn("row-start-3 block", fact)}>{villaT("guests", { count: villa.maxGuests })}</span>
    {villa.bedrooms ? <span className={cn("row-start-4 block", fact)}>{villaT("bedroomsShort", { count: villa.bedrooms })}</span> : null}
    {villa.area ? (
      <span className={cn("row-start-5 block", fact)}>
        <span className="block tabular-nums">{villa.area} m²</span>
        {largest ? <span className="block h-1 rounded-full bg-muted-foreground/20" aria-hidden="true"><span className="block h-full rounded-full bg-gold" style={{ width: `${Math.round((villa.area / largest) * 100)}%` }} /></span> : null}
      </span>
    ) : null}
    {pool ? <span className={cn("row-start-6 mt-1 flex items-start gap-1", fact)}><Waves className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" /><span className="min-w-0">{pool}</span></span> : null}
  </>;
  const rate = (
    <span data-testid="villa-card-rate" className="row-start-7 mt-2 block self-end text-xs leading-snug text-muted-foreground tabular-nums md:text-sm">
      {taken ? <span className="block font-semibold text-foreground">{takenLabel}</span> : <>
        {discounted ? <span className="block"><span className="sr-only">{pricingT("standardRate")} </span><s>{formatMoney(fullPrice, villa.currency, { locale })}</s>{onSelect ? null : <> <span className="text-xs font-medium text-gold-text max-md:sr-only">{villaT("directRate")}</span></>}</span> : null}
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
        className={cn(ROWS, "w-full rounded-lg text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-55")}>
        {photo}{name}{facts}{rate}
      </button>
    );
  }
  return (
    <div className={ROWS}>
      <h3 className="row-span-2 grid grid-rows-subgrid">
        {/* No preload: the room page loads from the server per villa, and a pointer crossing the list would load each. */}
        <Link href={href ?? "/"} preload={false} className="row-span-2 grid grid-rows-subgrid rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          {photo}{name}
        </Link>
      </h3>
      {facts}
      {rate}
    </div>
  );
}
