import { useLocale, useTranslations } from "use-intl";
import { formatDate, staffDate } from "@/shared/format/dates";

/**
 * The few words stock quantities and unit costs add around a unit's own name: "units" for an item with no unit of its own,
 * and "per" in a unit cost. Units and pack names are what the shop typed and are shown as typed. Without words the
 * formatters in purchase-pack.ts keep their English ("1 unit", "฿0.47 per ml"); screens in the reader's language pass these.
 */
export type StockWords = {
  /** "unit" or "units" for a quantity of an item with no unit name. */
  unit: (count: number) => string;
  /** "฿0.47 per ml": a price and what it is for. */
  per: (price: string, unit: string) => string;
};

export function useStockWords(): StockWords {
  const t = useTranslations("Commerce.stock.words");
  return { unit: (count) => t("unit", { count }), per: (price, unit) => t("per", { price, unit }) };
}

/**
 * The method's dates always carry their year ("18 Dec 2026"): they matter across years for the books. In the
 * reader's language (the Thai calendar in Thai); English keeps the admin's day-month-year.
 */
export function useFullDate() {
  const locale = useLocale();
  return (ms: number) => formatDate(ms, locale === "en" ? {} : { locale });
}

/** A row's date as the admin shows it ("14 Nov", the year only outside this one), in the reader's language. */
export function useRowDate() {
  const locale = useLocale();
  return (ms: number) => locale === "en" ? staffDate(ms) : formatDate(ms, { locale });
}
