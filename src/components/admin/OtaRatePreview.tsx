import type { Doc } from "convex/_generated/dataModel";
import { shownPrice } from "convex/shared/pricing";
import type { ComponentProps } from "react";
import { IntlProvider } from "use-intl";
import { OtaRateComparison } from "@/components/pricing/OtaRateComparison";
import { sourceLabel } from "./labels";

/**
 * The guest card's English words, written down here because a page must never load a whole guest dictionary
 * (locale-payloads.test.ts). ota-rate-preview.test.ts holds them to messages/en.json.
 */
export const PREVIEW_WORDS = {
  compareTitle: "Book direct vs OTAs",
  perNight: "Per night",
  directLabel: "Direct on our site",
  save: "Save {amount}",
  youSave: "You save up to {amount} by booking direct",
  ratesChecked: "Prices as listed on each site, last checked {date}. Their rates and fees can change.",
};

/** The guest's price comparison with the rate being typed in it, before it is saved. */
export function OtaRatePreview({ property, platform, rates }: {
  property: Pick<Doc<"properties">, "currency" | "pricePerNight" | "directDiscountPercent" | "rangedPrice">;
  platform: Doc<"otaRates">["platform"];
  rates: ComponentProps<typeof OtaRateComparison>["rates"];
}) {
  // Guests see no comparison beside a price range.
  if (property.rangedPrice) return <p className="text-muted-foreground">Guests see no price comparison for a villa with a price range.</p>;
  return (
    <div className="grid gap-2">
      <p className="text-muted-foreground"><strong className="font-medium text-foreground">Preview.</strong> The {sourceLabel(platform)} price is not saved yet.</p>
      <IntlProvider locale="en" messages={{ Pricing: PREVIEW_WORDS }} timeZone="Asia/Bangkok">
        <OtaRateComparison rates={rates} currency={property.currency} directTotal={shownPrice(property).price} />
      </IntlProvider>
    </div>
  );
}
