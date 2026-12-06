import type { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { resort } from "@/lib/data/resort-config";
import {
  localizePropertyLike,
  type LocalizableProperty,
  type PublicMessages,
} from "@/lib/i18n/public-content";

// Admin-managed catalog content comes only from Convex. Bundled translations are presentation.

export type PublicVilla = LocalizableProperty & {
  rangedPrice?: DbVilla["rangedPrice"];
  currency: string;
  directDiscountPercent: number;
};

export type VillaCatalog = { source: "db"; villas: PublicVilla[] };

export type DbVillaList = FunctionReturnType<typeof api.catalog.publicProperties.list>;
export type DbVillaDetail = NonNullable<FunctionReturnType<typeof api.catalog.publicProperties.getBySlug>>;
type DbVilla = DbVillaList["villas"][number];

/**
 * Staff-typed reviews are retired (W9). A backend that still returns review text or a rating
 * (before its cutover, or after a backend rollback) is emptied here, before the response is
 * cached or shown. The Convex compatibility fields stay, empty.
 */
export function listWithoutRetiredReviews(list: DbVillaList): DbVillaList {
  return { ...list, villas: list.villas.map(withoutRetiredRating) };
}

export function detailWithoutRetiredReviews(detail: DbVillaDetail | null): DbVillaDetail | null {
  return detail && { ...detail, villa: withoutRetiredRating(detail.villa), reviews: [] };
}

function withoutRetiredRating(villa: DbVilla): DbVilla {
  return { ...villa, reviewCount: 0, averageRating: null };
}

export function currencyPrefix(currency: string) {
  return currency === resort.currency ? resort.currencySymbol : `${currency} `;
}

export function villaFromDb(row: DbVilla, messages: PublicMessages, localeTag: string): PublicVilla {
  return localizePropertyLike(
    {
      id: row.slug,
      slug: row.slug,
      name: row.name,
      tagline: row.tagline,
      description: row.description,
      pricePerNight: row.pricePerNight,
      rangedPrice: row.rangedPrice,
      currency: row.currency,
      maxGuests: row.maxGuests,
      bedrooms: row.bedrooms,
      bathrooms: row.bathrooms,
      area: row.area,
      images: row.images,
      amenities: row.amenities,
      tourRoomIds: row.tourRoomIds,
      directDiscountPercent: row.directDiscountPercent,
      translations: row.translations,
      contentEditedAt: row.contentEditedAt,
    },
    messages,
    localeTag,
  );
}

/** Missing or empty backend data never invents bookable inventory. */
export function catalogFrom(
  list: DbVillaList | undefined,
  messages: PublicMessages,
  localeTag: string,
): VillaCatalog {
  if (!list) return { source: "db", villas: [] };
  return { source: "db", villas: list.villas.map((row) => villaFromDb(row, messages, localeTag)) };
}
