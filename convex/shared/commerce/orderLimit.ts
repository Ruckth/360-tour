import { purchaseValue, type PurchasePack } from './stock';

type PricedUnits = { quantity: number; unitCost?: number; pack?: PurchasePack };

/** Why a purchase order goes to another approver instead of being issued: worth more than the limit, or worth unknown. */
export type OrderApprovalReason = 'over_limit' | 'unpriced' | null;

/**
 * Whether issuing these lines sends the order for approval, by the rule `issueOrder` applies, so the button can say so
 * before the tap. The server still decides. An order from an approved request has no limit; an order for held or returned
 * goods (`pricesOptional`) may have lines without a price.
 */
export function orderApprovalReason(
  limit: number | null, order: { fromRequest: boolean; pricesOptional: boolean }, lines: readonly PricedUnits[],
): OrderApprovalReason {
  if (limit === null || order.fromRequest) return null;
  if (lines.reduce((sum, line) => sum + purchaseValue(line.quantity, line).value, 0) > limit) return 'over_limit';
  return !order.pricesOptional && lines.some(line => line.unitCost === undefined) ? 'unpriced' : null;
}

/** The direct order limit as it applies to held units added to an order (`heldExtraPlan`); null when none does. */
export type ExtraLimit = { limit: number; value: number; unpriced: boolean; exempt: boolean } | null;

/** `orderApprovalReason` for held units added to what an order already commits, by the rule an amendment or a linked order meets. */
export function extraApprovalReason(limit: ExtraLimit, extra: PricedUnits): OrderApprovalReason {
  if (!limit) return null;
  const added = purchaseValue(extra.quantity, extra).value;
  const unknown = extra.unitCost === undefined && !limit.exempt;
  // Only an order that grows is stopped: units adding no value and no unknown price may join one already above the limit.
  if (!added && !unknown) return null;
  if (limit.value + added > limit.limit) return 'over_limit';
  return limit.unpriced || unknown ? 'unpriced' : null;
}
