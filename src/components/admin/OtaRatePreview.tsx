import type { Doc } from "convex/_generated/dataModel";
import { shownPrice } from "convex/shared/pricing";
import type { ComponentProps } from "react";
import { IntlProvider } from "use-intl";
import { OtaRateComparison } from "@/components/pricing/OtaRateComparison";
// The guest card's English words only: admin pages don't load the guest messages.
import { Pricing } from "../../../messages/en.json";
import { sourceLabel } from "./labels";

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
      <IntlProvider locale="en" messages={{ Pricing }} timeZone="Asia/Bangkok">
        <OtaRateComparison rates={rates} currency={property.currency} directTotal={shownPrice(property).price} />
      </IntlProvider>
    </div>
  );
}
