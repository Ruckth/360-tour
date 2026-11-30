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

/** Whether a package's sessions can be used now (branch, service and attendee aside): not paused, not held by a return, not ended. */
export function grantUsable(grant: Doc<'sessionGrants'>, now: number) {
  return !grant.pause && !grant.pendingReturnId && now < grant.expiresAt;
}
