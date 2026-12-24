import { useTranslations } from "use-intl";
import { formatNumber } from "@/shared/format";
import { formatTotalUnits, formatUnits, stockUnitOf, type PackLine } from "./purchase-pack";
import { useStockWords, type StockWords } from "./stock-words";

/**
 * Stock units that measure rather than count: 1,500 ml is not 1,500 things. A button shows these as the shop typed them
 * and counts everything else (piece, bag, bottle) as "48 units" in the reader's language.
 */
const MEASURE = /^(?:[cdkm]?[lg]|[cm]?m|oz|lbs?|(?:milli)?lit(?:re|er)s?|(?:kilo)?grams?|met(?:re|er)s?|มล\.?|ลิตร|ก\.?|กก\.?|กรัม|เมตร)$/i;

/** The line without a unit that only counts, so the words for units take over. */
const counted = (line: PackLine): PackLine => (MEASURE.test(stockUnitOf(line)?.trim() ?? "") ? { stockUnit: stockUnitOf(line) } : {});

/** "48 units" or "1,500 ml", the exact stock a button changes. Undefined when ml and pieces would be added up. */
export function totalUnitsText(entries: readonly (readonly [units: number, line: PackLine])[], words: StockWords) {
  const lines = entries.map(([units, line]) => [units, counted(line)] as const);
  if (!formatTotalUnits(lines)) return undefined;
  const total = lines.reduce((sum, [units]) => sum + units, 0);
  return stockUnitOf(lines[0][1]) ? formatUnits(total, lines[0][1]) : `${formatNumber(total)} ${words.unit(total)}`;
}

/** The words of Stock › Purchasing's quick actions, with the unit text their buttons use. */
export function usePurchasingWords() {
  const t = useTranslations("Commerce.stock.purchasing");
  const words = useStockWords();
  /** Falls back to the number of items when their units can't be added up. */
  const quantity = (entries: readonly (readonly [units: number, line: PackLine])[]) =>
    totalUnitsText(entries, words) ?? t("items", { count: entries.length });
  /** The same without a word for units: "6", or "1,500 ml". */
  const amount = (units: number, line: PackLine) => formatUnits(units, counted(line));
  return { t, quantity, amount };
}
