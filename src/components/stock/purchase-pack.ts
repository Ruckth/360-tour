import { formatStockQuantity, type PurchasePack } from "convex/shared/commerce/stock";
import { formatMoney, formatNumber } from "@/shared/format";
import { parseWholeQuantity, STOCK_MAX_QUANTITY, barcodeQuantityLine, QUANTITY_MAX_CHARS } from "./stock-format";
import type { StockWords } from "./stock-words";

/**
 * Anything measured in a stock unit with an optional purchase pack: purchasing line snapshots (`pack`, `item.stockUnit`),
 * line drafts (`pack`, `stockUnit`) and balance or picker rows (`purchasePack`, `stockUnit`).
 * Quantities are always base units. Pack labels are user text (often Thai), so nothing here pluralises them.
 */
export type PackLine = { pack?: PurchasePack; purchasePack?: PurchasePack; stockUnit?: string; item?: { stockUnit?: string } };
/** What a person typed: whole packs and loose base units. Unpacked lines use `quantityText` alone. */
export type PackText = { quantityText: string; looseText?: string };
/** A quantity field nobody has typed in. */
export const BLANK_PACK_TEXT: PackText = { quantityText: "" };

export const packOf = (line: PackLine) => line.pack ?? line.purchasePack;
/** A stock unit's own name ("ml"), or undefined for items without one. */
export const stockUnitOf = (line: PackLine) => line.stockUnit || line.item?.stockUnit || undefined;
/** The stock unit, or "units" when the variant has none. */
export const unitName = (line: PackLine) => stockUnitOf(line) ?? "units";

/**
 * "1,500 ml", "1 unit", "12 units". Plain items with no unit or pack keep a bare number, as before packs, unless `word` is set.
 * `words` says "unit" in the reader's language; without it the word is English.
 */
export function formatUnits(units: number, line: PackLine, word = false, words?: StockWords) {
  const stockUnit = stockUnitOf(line);
  const packed = Boolean(packOf(line));
  if (words && !stockUnit && (word || packed)) return `${formatNumber(units)} ${words.unit(units)}`;
  return formatStockQuantity(units, { stockUnit, packed }, { word, formatNumber: (value) => formatNumber(value) });
}

/** "3 × Bottle" or "2 × Bottle + 50 ml". Undefined without a pack or below one whole pack. */
export function packBreakdown(units: number, line: PackLine, words?: StockWords) {
  const pack = packOf(line);
  if (!pack || units < pack.size) return undefined;
  const loose = units % pack.size;
  return `${formatNumber(Math.floor(units / pack.size))} × ${pack.label}${loose ? ` + ${formatUnits(loose, line, false, words)}` : ""}`;
}

/** The one quantity format: "3 × Bottle (1,500 ml)", "2 × Bottle + 50 ml (1,050 ml)", "50 ml", or "12" for plain items. */
export function formatPackQuantity(units: number, line: PackLine, word = false, words?: StockWords) {
  const packs = packBreakdown(units, line, words);
  return packs ? `${packs} (${formatUnits(units, line, false, words)})` : formatUnits(units, line, word, words);
}

/** "1 × Bottle = 500 ml": the conversion, in the same grammar as quantities. */
export function describePack(pack: PurchasePack, line: PackLine) {
  return `1 × ${pack.label} = ${formatUnits(pack.size, line)}`;
}

/** What `unitCost` prices: the pack on packed lines, else the stock unit. Plain items have no word for it. */
const pricedPer = (line: PackLine) => packOf(line)?.label ?? stockUnitOf(line);

/** "฿450 per Bottle", "฿0.90 per ml", or "฿12" for plain items. */
export function formatUnitCost(unitCost: number, line: PackLine) {
  const per = pricedPer(line);
  return per ? `${formatMoney(unitCost)} per ${per}` : formatMoney(unitCost);
}

/** A stock cost or value in baht, always with satang ("฿1,420.00"): costs are compared to the satang. */
export function formatStockCost(satang: number) {
  return formatMoney(satang, "THB", { decimals: "always" });
}

/**
 * The unit cost of what is on hand: "฿0.47 per ml · ฿473.33 per 1 L bottle", "฿125.71 per piece", or the money alone
 * for a plain item with no unit or pack. "—" when nothing is on hand.
 */
export function formatValuationUnitCost(value: number, quantity: number, line: PackLine, words?: StockWords) {
  if (quantity <= 0) return "—";
  const unit = stockUnitOf(line);
  const pack = packOf(line);
  const per = words?.per ?? ((price: string, what: string) => `${price} per ${what}`);
  const perUnit = formatStockCost(Math.round(value / quantity));
  const base = unit ? per(perUnit, unit) : pack ? per(perUnit, words?.unit(1) ?? "unit") : perUnit;
  return pack ? `${base} · ${per(formatStockCost(Math.round((value * pack.size) / quantity)), pack.label)}` : base;
}

/** Price input label: "Price per Bottle (THB)", or the caller's plain-item label. */
export function unitCostLabel(line: PackLine, plain = "Unit cost (THB)") {
  const per = pricedPer(line);
  return per ? `Price per ${per} (THB)` : plain;
}

/** "1,512 units" or "1,500 ml" when every line counts in the same unit; undefined when ml and pieces would be added up. */
export function formatTotalUnits(entries: readonly (readonly [units: number, line: PackLine])[]) {
  if (!entries.length || new Set(entries.map(([, line]) => unitName(line))).size > 1) return undefined;
  return formatUnits(entries.reduce((sum, [units]) => sum + units, 0), entries[0][1], true);
}

/** Draft text for a base-unit quantity, plus the pack and unit a line draft carries. */
export function packDraft(units: number, line: PackLine) {
  const pack = packOf(line);
  return {
    pack, stockUnit: stockUnitOf(line),
    quantityText: String(pack ? Math.floor(units / pack.size) : units),
    looseText: pack && units % pack.size ? String(units % pack.size) : "",
  };
}

type QuantityRules = { allowZero?: boolean; max?: number; label?: string };

/** Packs × size + loose units as one base-unit total. Unpacked lines parse `quantityText` exactly as before. */
export function parsePackQuantity(text: PackText, line: PackLine, { allowZero = false, max = STOCK_MAX_QUANTITY, label = "Quantity" }: QuantityRules = {}):
  ReturnType<typeof parseWholeQuantity> {
  const pack = packOf(line);
  if (!pack) return parseWholeQuantity(text.quantityText, { allowZero, max, label });
  const packs = parseWholeQuantity(text.quantityText.trim() || "0", { allowZero: true, label: `${pack.label} count` });
  if (!packs.ok) return packs;
  const loose = parseWholeQuantity(text.looseText?.trim() || "0", { allowZero: true, label: `Loose ${unitName(line)}` });
  if (!loose.ok) return loose;
  const units = (packs.value ?? 0) * pack.size + (loose.value ?? 0);
  if (!units && !allowZero) return { ok: false, error: `${label} is required.` };
  if (!Number.isSafeInteger(units) || units > max) return { ok: false, error: `${label} cannot exceed ${formatPackQuantity(max, line)}.` };
  return { ok: true, value: units };
}

/** Product editor pack fields: both blank clears the pack. Field says which input to focus. */
export function parsePackFields(labelText: string, sizeText: string):
  { ok: true; pack: PurchasePack | null } | { ok: false; field: "label" | "size"; error: string } {
  const label = labelText.trim();
  const size = sizeText.trim();
  if (!label && !size) return { ok: true, pack: null };
  if (!label) return { ok: false, field: "label", error: "Name the pack, such as Bottle, or clear its size." };
  if (size.length > QUANTITY_MAX_CHARS) return { ok: false, field: "size", error: barcodeQuantityLine() };
  if (!/^\d+$/.test(size) || Number(size) < 2 || Number(size) > STOCK_MAX_QUANTITY) {
    return { ok: false, field: "size", error: `A pack holds 2–${formatNumber(STOCK_MAX_QUANTITY)} whole stock units. Enter a size or clear the pack name.` };
  }
  return { ok: true, pack: { label, size: Number(size) } };
}

/** Typed text differs, ignoring surrounding spaces. */
export function packTextChanged(a: PackText, b: PackText) {
  return a.quantityText.trim() !== b.quantityText.trim() || (a.looseText ?? "").trim() !== (b.looseText ?? "").trim();
}
