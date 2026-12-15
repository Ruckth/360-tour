import { v } from 'convex/values';

export const stockOperationInputKind = v.union(v.literal('opening'), v.literal('adjust'), v.literal('count'));
export const stockOperationKind = v.union(stockOperationInputKind, v.literal('correction'));
export const stockOperationLine = {
  variantId: v.id('productVariants'),
  quantity: v.number(),
};
export const stockOperationPreviewLine = {
  ...stockOperationLine,
  before: v.number(),
  after: v.number(),
  delta: v.number(),
  revision: v.number(),
  needsRecount: v.boolean(),
};
export const stockReportedStatus = v.union(v.literal('open'), v.literal('resolved'));

/** Stocktake rounds (count sessions). */
export const countScopeKind = v.union(v.literal('branch'), v.literal('items'), v.literal('bin'), v.literal('category'));
export const countScope = v.object({
  kind: countScopeKind, binId: v.optional(v.id('stockBins')), categoryId: v.optional(v.id('productCategories')),
});
/** What a lead picks when starting a round; Items carries its 1–500 variants. */
export const countScopeInput = v.union(
  v.object({ kind: v.literal('branch') }),
  v.object({ kind: v.literal('items'), variantIds: v.array(v.id('productVariants')) }),
  v.object({ kind: v.literal('bin'), binId: v.id('stockBins') }),
  v.object({ kind: v.literal('category'), categoryId: v.id('productCategories') }),
);
export const countState = v.union(
  v.literal('preparing'), v.literal('counting'), v.literal('review'), v.literal('recount'),
  v.literal('posting'), v.literal('posted'), v.literal('cancelled'),
);
export const countSalesMode = v.union(v.literal('keep'), v.literal('pause'));
export const countLineStatus = v.union(v.literal('pending'), v.literal('counted'), v.literal('recount'));
export const countEntryMode = v.union(v.literal('replace'), v.literal('add'));
/**
 * `lines` holds every line except new-stock lines still waiting for their first save (see `newStockPending`).
 * Review summary (absent = 0): `reasoned` changed lines with a reason, `overLines` lines counted over the system,
 * and the units counted short and over.
 */
export const countTotals = v.object({
  lines: v.number(), counted: v.number(), changed: v.number(), overRule: v.number(),
  reasoned: v.optional(v.number()), overLines: v.optional(v.number()), shortUnits: v.optional(v.number()), overUnits: v.optional(v.number()),
});
export const foundLot = v.object({ code: v.string(), expiresAt: v.number() });
