import { sameRangedPrice, type RangedPrice } from "convex/shared/rangedPrice";
import type { Id } from "convex/_generated/dataModel";
import type { CatalogueStatus } from "./stock-types";
import { parseMoneyInput } from "@/lib/money-input";

export type VariantDraft = {
  key: string;
  variantId?: Id<"productVariants">;
  label: string;
  sku: string;
  /** Trimmed, "" for none. */
  barcode?: string;
  stockUnit?: string;
  packLabel?: string;
  packSize?: string;
  priceBaht: string;
  rangedPrice?: RangedPrice;
  status: CatalogueStatus;
};

export type ProductDraft = {
  name: string;
  categoryId: string;
  vatProfile: "standard" | "exempt";
  variants: VariantDraft[];
};

type FieldChange = {
  key: string;
  label: string;
  opened: string;
  latest: string;
  draft: string;
  conflict: boolean;
};

function samePrice(a: VariantDraft, b: VariantDraft) {
  if (a.rangedPrice || b.rangedPrice) return sameRangedPrice(a.rangedPrice, b.rangedPrice);
  const amount = parseMoneyInput(a.priceBaht);
  return Number.isFinite(amount) ? amount === parseMoneyInput(b.priceBaht) : a.priceBaht.trim() === b.priceBaht.trim();
}

function describePrice(variant: VariantDraft) {
  const range = variant.rangedPrice;
  if (range) {
    return `Range ฿${range.minimum / 100}–฿${range.maximum / 100}, deposit ฿${range.deposit / 100} · ${range.conditions}${range.cancellationPolicy ? ` · ${range.cancellationPolicy}` : ""}`;
  }
  const amount = parseMoneyInput(variant.priceBaht);
  return `Fixed · ${Number.isFinite(amount) ? `฿${amount / 100}` : variant.priceBaht.trim()}`;
}

export function reviewProductDraft(
  opened: ProductDraft,
  latest: ProductDraft,
  draft: ProductDraft,
  useLatest: ReadonlySet<string>,
  /** How a variant's barcode field is named in the review. */
  barcodeWord = "barcode",
): { merged: ProductDraft; changes: FieldChange[] } {
  const changes: FieldChange[] = [];
  function reviewField<T extends string>(
    key: string,
    label: string,
    openedValue: T,
    latestValue: T,
    draftValue: T,
    normalize: (value: T) => string = (value) => value.trim(),
  ): T {
    const localChange = normalize(draftValue) !== normalize(openedValue);
    const remoteChange = normalize(latestValue) !== normalize(openedValue);
    if (localChange || remoteChange) {
      changes.push({
        key, label, opened: openedValue, latest: latestValue, draft: draftValue,
        conflict: localChange && remoteChange && normalize(draftValue) !== normalize(latestValue),
      });
    }
    return localChange && !useLatest.has(key) ? draftValue : latestValue;
  }

  const merged: ProductDraft = {
    name: reviewField("name", "Product name", opened.name, latest.name, draft.name),
    categoryId: reviewField("category", "Category", opened.categoryId, latest.categoryId, draft.categoryId),
    vatProfile: reviewField("vat", "VAT profile", opened.vatProfile, latest.vatProfile, draft.vatProfile),
    variants: [],
  };

  const openedByKey = new Map(opened.variants.map((variant) => [variant.key, variant]));
  const draftByKey = new Map(draft.variants.map((variant) => [variant.key, variant]));
  const latestKeys = new Set(latest.variants.map((variant) => variant.key));

  for (const live of latest.variants) {
    const base = openedByKey.get(live.key);
    if (!base) {
      reviewField(live.key, `Variant ${live.label}`, "", "Added", "");
      merged.variants.push(live);
      continue;
    }
    const local = draftByKey.get(live.key) ?? base;
    const priceKey = live.key + "-price";
    const localPriceChanged = !samePrice(local, base);
    const remotePriceChanged = !samePrice(live, base);
    const pricing = localPriceChanged && !useLatest.has(priceKey) ? local : live;
    if (localPriceChanged || remotePriceChanged) {
      changes.push({
        key: priceKey, label: base.label + " pricing terms",
        opened: describePrice(base), latest: describePrice(live), draft: describePrice(local),
        conflict: localPriceChanged && remotePriceChanged && !samePrice(local, live),
      });
    }
    // Review the conversion together: merging a new pack name with a different size could silently change an order.
    const packKey = live.key + "-pack";
    const packChanged = (a: VariantDraft, b: VariantDraft) =>
      (a.packLabel ?? "").trim() !== (b.packLabel ?? "").trim() ||
      (a.packSize ?? "").trim() !== (b.packSize ?? "").trim() ||
      (a.stockUnit ?? "").trim() !== (b.stockUnit ?? "").trim();
    const describePack = (row: VariantDraft) => row.packLabel || row.packSize
      ? `1 × ${row.packLabel || "Pack"} = ${row.packSize || "?"} ${row.stockUnit || "units"}`
      : row.stockUnit || "Units";
    const localPackChanged = packChanged(local, base);
    const remotePackChanged = packChanged(live, base);
    if (localPackChanged || remotePackChanged) {
      changes.push({
        key: packKey, label: base.label + " stock unit and purchase pack",
        opened: describePack(base), latest: describePack(live), draft: describePack(local),
        conflict: localPackChanged && remotePackChanged && packChanged(local, live),
      });
    }
    merged.variants.push({
      ...live,
      ...(localPackChanged && !useLatest.has(packKey)
        ? { stockUnit: local.stockUnit, packLabel: local.packLabel, packSize: local.packSize }
        : {}),
      rangedPrice: pricing.rangedPrice,
      priceBaht: pricing.priceBaht,
      label: reviewField(`${live.key}-label`, `${base.label} label`, base.label, live.label, local.label),
      sku: reviewField(`${live.key}-sku`, `${base.label} SKU`, base.sku, live.sku, local.sku),
      // Absent on a variant none of the three has one for.
      ...(base.barcode || live.barcode || local.barcode
        ? { barcode: reviewField(`${live.key}-barcode`, `${base.label} ${barcodeWord}`, base.barcode ?? "", live.barcode ?? "", local.barcode ?? "") }
        : {}),
      status: reviewField(`${live.key}-status`, `${base.label} status`, base.status, live.status, local.status),
    });
  }
  for (const base of opened.variants) {
    if (base.variantId && !latestKeys.has(base.key)) {
      changes.push({
        key: base.key,
        label: `Variant ${base.label}`,
        opened: base.label,
        latest: "Unavailable",
        draft: draftByKey.get(base.key)?.label ?? "",
        conflict: false,
      });
    }
  }
  for (const local of draft.variants) {
    if (local.variantId) continue;
    reviewField(local.key, `Variant ${local.label || "(untitled)"}`, "", "", "Added");
    merged.variants.push(local);
  }
  return { merged, changes };
}
