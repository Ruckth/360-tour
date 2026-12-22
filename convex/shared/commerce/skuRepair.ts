/**
 * Pure rules of the duplicate-SKU repair (Ask AI's "Clear a duplicate SKU"), shared by the server task and the Tasks
 * form so both agree.
 */

/** Ask AI clears a SKU from at most this many variants at once. */
export const MAX_SKU_CLEAR = 5;

/**
 * How the repair names a variant on its card and form: its product, then its own label when it has one of its own.
 * Data, not a sentence. (The till's variant label follows a different rule.)
 */
export function skuVariantName(productName: string, variantLabel: string): string {
  return variantLabel.trim() && variantLabel !== productName ? `${productName} · ${variantLabel}` : productName;
}
