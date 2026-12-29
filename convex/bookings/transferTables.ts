import { defineTable } from 'convex/server';
import { v } from 'convex/values';

/** The account a guest was told to pay into, frozen when the check was reserved. */
export const frozenTransferAccount = v.object({
  version: v.number(), bankName: v.string(), accountName: v.string(), accountNumber: v.string(), promptPayId: v.optional(v.string()),
});

export const transferCheckState = v.union(v.literal('reserved'), v.literal('submitted'), v.literal('confirmed'), v.literal('closed'));

export const transferCloseReason = v.union(
  v.literal('not_found'), // staff could not find the money
  v.literal('deadline'), // the check window ended with nothing found (a bill's; a stay's only before it waited for a person)
  v.literal('not_sent'), // the guest never said it was sent before the date hold ended
  v.literal('card_chosen'), // the guest switched to card before sending
  v.literal('stay_changed'), // the stay changed or closed before sending
);

/**
 * W1a: one guest bank transfer for a stay (bookings/transferChecks.ts). Transfer is a staff-confirmed
 * rail, not a gateway: our own QR carries no reference, so staff decide which booking a credit pays.
 * Rows are never deleted. Closed checks and late credits stay for reconciliation.
 * W1b-2: a check's obligation is a stay (`bookingId`) or a guest's online order payment (`orderId`
 * from the start, `attemptKey` = the online attempt's key, no `bookingId`).
 */
export const transferTables = {
  guestTransferChecks: defineTable({
    /** The stay this check pays; absent on an order check (W1b-2). */
    bookingId: v.optional(v.id('bookings')),
    /** The resort branch whose till posts the payment (the verified primary branch in Wave 1). */
    branchId: v.id('branches'),
    attemptKey: v.string(),
    /** Short booking reference the guest quotes to staff; the QR does not carry it. */
    reference: v.string(),
    /** Exact amount owed when reserved, in minor units (satang for THB). */
    amountMinor: v.number(),
    currency: v.string(),
    /** The obligation's revision when reserved: the stay's, or the order's frozen quote revision. */
    bookingRevision: v.number(),
    account: frozenTransferAccount,
    /** Digits of the account number: bank credits are unique within it. */
    accountKey: v.string(),
    /** Hash of the stay's verified contact: one guest has one transfer waiting. */
    subjectHash: v.string(),
    /** Hash of the same guest's phone number, cleaned: another email with it is still that guest. */
    phoneHash: v.optional(v.string()),
    state: transferCheckState,
    createdAt: v.number(),
    /** When the clock comes: an unsent check closes with the date hold, a bill's sent one at its deadline. A stay's sent one never closes by itself: staff are told again. */
    dueAt: v.number(),
    submittedAt: v.optional(v.number()),
    /** When staff should have answered. Set once by "I've sent it"; repeated taps never extend it. */
    deadlineAt: v.optional(v.number()),
    closedAt: v.optional(v.number()),
    closedBy: v.optional(v.string()),
    closeReason: v.optional(transferCloseReason),
    /** Normalized bank credit reference of the confirming credit, consumed once per account. */
    creditKey: v.optional(v.string()),
    credit: v.optional(v.object({
      reference: v.string(), amountMinor: v.number(), receivedAt: v.number(),
      recordedAt: v.number(), recordedBy: v.string(), note: v.optional(v.string()),
    })),
    /** The settled till order; receipts are read from it, never from the booking. An order check names its order from the start. */
    orderId: v.optional(v.id('orders')),
  })
    .index('by_bookingId_and_attemptKey', ['bookingId', 'attemptKey'])
    .index('by_orderId_and_attemptKey', ['orderId', 'attemptKey'])
    .index('by_state_and_dueAt', ['state', 'dueAt'])
    .index('by_subjectHash_and_state', ['subjectHash', 'state'])
    .index('by_phoneHash_and_state', ['phoneHash', 'state'])
    .index('by_accountKey_and_creditKey', ['accountKey', 'creditKey'])
    .index('by_state_and_closedAt', ['state', 'closedAt']),
  /**
   * Bank credits staff found that no check posted: late, unsent, wrong-amount or extra payments for a
   * check, or money with no check at all. Each consumes its bank reference within the account, like a
   * confirmation, so it can never also pay a stay. Staff refund or honour it, then resolve it here.
   */
  guestTransferCredits: defineTable({
    branchId: v.id('branches'),
    accountKey: v.string(),
    creditKey: v.string(),
    /** The bank reference as staff copied it. */
    reference: v.string(),
    amountMinor: v.number(),
    receivedAt: v.number(),
    checkId: v.optional(v.id('guestTransferChecks')),
    bookingId: v.optional(v.id('bookings')),
    note: v.string(),
    recordedAt: v.number(),
    recordedBy: v.string(),
    status: v.union(v.literal('open'), v.literal('resolved')),
    resolution: v.optional(v.object({ note: v.string(), by: v.string(), at: v.number() })),
  })
    .index('by_accountKey_and_creditKey', ['accountKey', 'creditKey'])
    .index('by_status_and_recordedAt', ['status', 'recordedAt']),
};
