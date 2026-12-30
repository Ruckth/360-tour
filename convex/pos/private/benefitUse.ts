import type { Doc } from '../../_generated/dataModel';

/**
 * Whether Checkout can spend from a voucher now (its branch and amounts aside): active, not paused,
 * not held by a return in progress, and not past its exclusive end. Funding checks, recovery and the
 * Customers ledger all use this one rule.
 */
export function voucherSpendable(voucher: Doc<'vouchers'>, now: number) {
  return voucher.status === 'active' && !voucher.pause && !voucher.pendingReturnId &&
    (voucher.effectiveExpiresAt === null || now < voucher.effectiveExpiresAt);
}

/**
 * Whether this bill may spend the voucher: staff entered its code here, and that is still its code. Its id
 * alone never spends it (receipts show ids), and a new code takes the old one off every open bill. An invite
 * reward has no code to enter: payment asks for its own guest instead (referralCredit `assertOwnReward`).
 */
export function voucherEntered(order: Pick<Doc<'orders'>, 'enteredVouchers'>, voucher: Doc<'vouchers'>) {
  return !voucher.activeCodeId || !!order.enteredVouchers?.some(entry => entry.voucherId === voucher._id && entry.codeId === voucher.activeCodeId);
}

/** Whether a package's sessions can be used now (branch, service and attendee aside): not paused, not held by a return, not ended. */
export function grantUsable(grant: Doc<'sessionGrants'>, now: number) {
  return !grant.pause && !grant.pendingReturnId && now < grant.expiresAt;
}
