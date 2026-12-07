import { defineTable } from 'convex/server';
import { v } from 'convex/values';

/** The account a guest was told to pay into, frozen when the check was reserved. */
export const frozenTransferAccount = v.object({
  version: v.number(), bankName: v.string(), accountName: v.string(), accountNumber: v.string(), promptPayId: v.optional(v.string()),
});

export const transferCheckState = v.union(v.literal('reserved'), v.literal('submitted'), v.literal('confirmed'), v.literal('closed'));

export const transferCloseReason = v.union(
  v.literal('not_found'), // staff could not find the money
  v.literal('deadline'), // the check window ended with nothing found
  v.literal('not_sent'), // the guest never said it was sent before the date hold ended
  v.literal('card_chosen'), // the guest switched to card before sending
  v.literal('stay_changed'), // the stay changed or closed before sending
);

/**
 * W1a: one guest bank transfer for a stay (bookings/transferChecks.ts). Transfer is a staff-confirmed
 * rail, not a gateway: our own QR carries no reference, so staff decide which booking a credit pays.
 * Rows are never deleted. Closed checks and late credits stay for reconciliation.
 */
export const transferTables = {
  guestTransferChecks: defineTable({
    bookingId: v.id('bookings'),
    /** The resort branch whose till posts the payment (the verified primary branch in Wave 1). */
    branchId: v.id('branches'),
    attemptKey: v.string(),
    /** Short booking reference the guest quotes to staff; the QR does not carry it. */
    reference: v.string(),
    /** Exact amount owed when reserved, in minor units (satang for THB). */
    amountMinor: v.number(),
    currency: v.string(),
    bookingRevision: v.number(),
    account: frozenTransferAccount,
    /** Digits of the account number: bank credits are unique within it. */
    accountKey: v.string(),
    /** Hash of the stay's verified contact: one guest has one transfer waiting. */
    subjectHash: v.string(),
    state: transferCheckState,
    createdAt: v.number(),
    /** When the check closes by itself: the date hold while reserved, the frozen deadline once sent. */
    dueAt: v.number(),
    submittedAt: v.optional(v.number()),
    /** Set once by "I've sent it"; repeated taps never extend it. */
    deadlineAt: v.optional(v.number()),
    closedAt: v.optional(v.number()),
    closedBy: v.optional(v.string()),
    closeReason: v.optional(transferCloseReason),
    /** Normalized bank credit reference, consumed once per account (confirmation or late credit). */
    creditKey: v.optional(v.string()),
    credit: v.optional(v.object({
      reference: v.string(), amountMinor: v.number(), receivedAt: v.number(),
      recordedAt: v.number(), recordedBy: v.string(), note: v.optional(v.string()),
    })),
    /** The settled till order; receipts are read from it, never from the booking. */
    orderId: v.optional(v.id('orders')),
    /** Money found for a closed check: staff refund or honour it outside this record. */
    exceptionStatus: v.optional(v.union(v.literal('open'), v.literal('resolved'))),
    exceptionResolution: v.optional(v.object({ note: v.string(), by: v.string(), at: v.number() })),
  })
    .index('by_bookingId_and_attemptKey', ['bookingId', 'attemptKey'])
    .index('by_branchId_and_state_and_submittedAt', ['branchId', 'state', 'submittedAt'])
    .index('by_state_and_dueAt', ['state', 'dueAt'])
    .index('by_subjectHash_and_state', ['subjectHash', 'state'])
    .index('by_accountKey_and_creditKey', ['accountKey', 'creditKey'])
    .index('by_exceptionStatus_and_closedAt', ['exceptionStatus', 'closedAt']),
};
