import type { Doc, Id } from '../../_generated/dataModel';

/**
 * Prepaid guest credit (Customers Phase 4c) is a voucher account with source `{ kind: 'credit' }`:
 * one per customer and selling branch, with no code, no end and no issuing order. Voucher-only
 * paths (codes, gift slips, transfer, reissue, extend, funding by id) refuse it through this check.
 */
export function isCredit(voucher: Pick<Doc<'vouchers'>, 'source'>) {
  return voucher.source.kind === 'credit';
}

/** Adds the order that issued a voucher (its commerce revision moves with the voucher); credit has none. */
export function addIssuingOrder(orders: Set<Id<'orders'>>, voucher: Pick<Doc<'vouchers'>, 'source'>) {
  if ('orderId' in voucher.source) orders.add(voucher.source.orderId);
}
