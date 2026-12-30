import { calculateDirectQuote } from "convex/shared/pricing";
import { calculateStayRange } from "convex/shared/stayRange";
import type { PublicVilla } from "@/lib/villas";

// What search engines are told about the resort, its villas and its spa. Only what Settings and the villa
// records hold: no map point and no rating, because the app has no trustworthy one.

export type ResortFacts = { name: string; phone: string; email: string; address: string };
type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;
export type JsonObject = { [key: string]: JsonValue | undefined };

const business = (type: "LodgingBusiness" | "DaySpa", facts: ResortFacts, url: string) => ({
  "@type": type, name: facts.name, url, telephone: facts.phone, email: facts.email, address: facts.address,
});

export const resortStructuredData = (type: "LodgingBusiness" | "DaySpa", facts: ResortFacts, url: string): JsonObject =>
  ({ "@context": "https://schema.org", ...business(type, facts, url) });

/** The villa with its direct price for one night, as the page shows it. */
export function villaStructuredData(villa: PublicVilla, facts: ResortFacts, url: string, image?: string): JsonObject {
  const range = villa.rangedPrice && calculateStayRange(villa.rangedPrice, villa, 1);
  const price = range
    ? { "@type": "AggregateOffer", lowPrice: range.minimumTotal / 100, highPrice: range.maximumTotal / 100 }
    : { "@type": "Offer", price: calculateDirectQuote(villa, 1).directTotal / 100 };
  return {
    "@context": "https://schema.org",
    // Accommodation describes the villa; Product is what lets it carry an offer.
    "@type": ["Accommodation", "Product"],
    name: villa.name,
    description: villa.description,
    url,
    ...(image ? { image } : {}),
    occupancy: { "@type": "QuantitativeValue", maxValue: villa.maxGuests },
    numberOfBedrooms: villa.bedrooms,
    numberOfBathroomsTotal: villa.bathrooms,
    ...(villa.area > 0 ? { floorSize: { "@type": "QuantitativeValue", value: villa.area, unitCode: "MTK" } } : {}),
    containedInPlace: business("LodgingBusiness", facts, new URL("/", url).href),
    ...(villa.pricePerNight > 0 ? { offers: { ...price, priceCurrency: villa.currency, url } } : {}),
  };
}
