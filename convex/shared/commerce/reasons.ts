import { v } from 'convex/values';

export const commerceRefusalCodes = [
  'STALE_REVISION',
  'SALE_SWITCH_OFF',
  'SALE_SWITCH_MANAGERS_ONLY',
  'NEEDS_MANAGER',
  'OWNER_ONLY',
  'CONSENT_REQUIRED',
  'REASON_REQUIRED',
  'VOUCHER_NOT_FOUND',
  'VOUCHER_EXPIRED',
  'VOUCHER_PAUSED',
  'VOUCHER_DISABLED',
  'VOUCHER_USED_UP',
  'VOUCHER_WRONG_BRANCH',
  'VOUCHER_NOT_ALLOWED',
  'VOUCHER_LIMIT',
  'VOUCHER_REPLACED',
  'VOUCHER_TRIES',
  'PAYMENT_ROWS_LIMIT',
  'STOCK_CONFIRM_NEEDED',
  'STOCK_SHORT',
  'STOCK_MODE_LOCKED',
  'STOCK_BEING_COUNTED',
  'REASON_TOO_LONG',
  'OTHER_BRANCH_STOCK',
  'OVER_CAP',
  'ITEM_ARCHIVED',
  'SESSION_UNAVAILABLE',
  'SESSION_EXPIRED',
  'SESSION_PAUSED',
  'NO_SESSIONS_LEFT',
  'ATTENDEE_MISMATCH',
  'SESSION_WRONG_BRANCH',
  'SESSION_CONFIRM_GUEST',
  'PACKAGE_NEEDS_GUEST',
  'PACKAGE_NOT_ALLOWED',
  'PACKAGE_CHOICE',
  'PACKAGE_DISCOUNT',
  'PAYMENT_IN_PROGRESS',
  'PAYMENT_HANDED_OVER',
  'CHECK_PREVIOUS_PAYMENT',
  'TILL_NEEDS_RELOAD',
  'PRICE_CHANGED',
  'RETURN_IN_PROGRESS',
  'RETURN_HANDED_OVER',
  'RETURN_TOO_LARGE',
  'ROOM_CHARGES_OFF',
  'STAY_NOT_CHECKED_IN',
  'ITEM_WITH_GUEST',
  'KEY_CONFLICT',
  'RECEIPT_TOO_OLD',
] as const;

export const editReasons = [
  'healthPause',
  'serviceRecovery',
  'spellingCorrection',
  'lostCode',
  'guestRequest',
  'staffMistake',
  'priceChange',
  'other',
] as const;

/**
 * Reasons the server writes itself, never offered to people or accepted from a form: `cancelledBeforeStart`, a waiting
 * stock cost method change taken back before it started (Ask AI undo or the operator command), whose approval reference
 * stays in the edit's input. Settings edits accept them; History translates them like editReasons.
 */
export const systemEditReasons = ['cancelledBeforeStart'] as const;

export const stockReasons = [
  'received',
  'recount',
  'damaged',
  'theft',
  'lost',
  'returnedToStock',
] as const;

export const commerceCopyArgs = v.record(v.string(), v.union(v.string(), v.number()));
