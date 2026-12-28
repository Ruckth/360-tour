import { useCommerceCopy } from "./commerce-copy";

/** In place of a VAT figure while a package on the bill has none. */
export function VatNotKnown() {
  return <>{useCommerceCopy().t("receipt.vatNotKnown")}</>;
}

/** A package whose sessions' VAT counts when each is used: the VAT beside this is only that of the rest. */
export function VatWithVisits({ className = "text-xs" }: { className?: string }) {
  return <p className={className} data-testid="vat-with-visits">{useCommerceCopy().t("receipt.vatWithVisits")}</p>;
}
