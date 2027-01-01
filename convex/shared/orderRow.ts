import { v } from 'convex/values';

/** What the till can change on one row of a bill. Shared, because a visit keeps it too while its cancellation can be taken back. */
export const orderLineDiscount = v.object({ type: v.union(v.literal('amount'), v.literal('percent')), value: v.number() });
export const orderLinePriceOverride = v.object({ price: v.number(), note: v.string(), by: v.string(), at: v.number() });

/** A package session that pays for the visit on this row. */
export const orderLineCoverage = v.object({
  grantId: v.id('sessionGrants'),
  attendeeId: v.id('customers'),
  useId: v.optional(v.id('sessionUses')),
  priceBefore: v.number(),
});

/**
 * Where a visit stands on an unpaid bill and what the till changed on its rows, so that it can be put back there when
 * its cancellation is taken back (`putBackOnBill`).
 */
export const billPlaceValidator = v.object({
  orderId: v.id('orders'), customerId: v.optional(v.id('customers')),
  /** Nothing else was on it: once emptied, the bill is for the next guest. */
  alone: v.boolean(),
  /** `addOnId`: the row of an add-on; missing on the visit's own. */
  rows: v.array(v.object({
    addOnId: v.optional(v.id('serviceAddOns')), discount: v.optional(orderLineDiscount), priceOverride: v.optional(orderLinePriceOverride), coverage: v.optional(orderLineCoverage),
  })),
});
