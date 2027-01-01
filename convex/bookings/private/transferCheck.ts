import { ConvexError } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readDefaultBranch } from '../../commerce/model';
import { assertDeskStayReleased, keepEntryCorrection } from '../../pos/model';
import { readGuestPayments, transferAccountReady, type TransferAccount } from '../../settings/model';
import { appendRecordHistory } from '../../audit/model';
import { sha256 } from '../../shared/displayTokens';
import { formatReceiptNumber, roundMoney } from '../../shared/orderMath';
import { bookingHoldExpiresAt, checkoutExpiresAt } from '../../shared/siteSettings';
import { expireHold } from './maintenance';
import { checkoutBalance, isPayable, recordStayPayment } from './stays';
import { type StaffActor } from '../../auth/model';
import { canAccessCheckoutOrderBranch } from '../../pos/model';
import { assertNoLiveCheckout, bookingRevision, cleanReason } from '../../shared/bookingMoney';
import { canonicalPhone } from '../../shared/phone';
import { stayMoney } from '../../shared/stayMoney';
import { writeBooking } from './money';
import { tellPaymentChanged } from './confirmationDelivery';
import { MAX_STAY_ROWS, paymentCancelBlocker, stayPaymentReversalPatch } from './stayCorrections';
import { notifyStaff } from '../../notifications/model';

export type TransferCheck = Doc<'guestTransferChecks'>;
export type CloseReason = NonNullable<TransferCheck['closeReason']>;

/** A guest can reserve at most this many transfer checks for one stay. */
export const MAX_CHECKS_PER_STAY = 5;
/** An unsent transfer for a confirmed stay with a balance (no date hold) is claimed this long. */
export const CONFIRMED_STAY_CLAIM_MS = 60 * 60_000;
/** Bank statement clocks drift; a credit may show a little before the instructions were opened. */
const CREDIT_CLOCK_SKEW_MS = 15 * 60_000;
/** Thai QR (tag 54) and our till take at most this many satang. */
const MAX_TRANSFER_MINOR = 99_999_999;

export const TRANSFER_HISTORY = 'guestTransferCheck';
export const TRANSFER_CREDIT_HISTORY = 'guestTransferCredit';

export function transferError(code: string, message: string): never {
  throw new ConvexError({ code, message });
}

/** Why the guest cannot start a transfer now, or null. Mirrors what startTransfer enforces. */
export type TransferBlocker = 'off' | 'currency' | 'not_payable' | 'ranged' | 'no_hold' | 'hold_ended' | 'card_open' | 'no_branch' | 'amount';

/** The same balance rule card checkout uses (private/stays isPayable, checkoutBalance). */
export function stayTransferBlocker(booking: Doc<'bookings'>, now: number): Exclude<TransferBlocker, 'off' | 'no_branch'> | null {
  if (booking.currency !== 'THB') return 'currency';
  if (booking.rangeOffer) return 'ranged';
  if (!isPayable(booking)) return 'not_payable';
  // Unconfirmed staff stays hold no dates; they keep the existing card link.
  if (booking.status === 'pending' && booking.source === 'admin') return 'no_hold';
  if (booking.status === 'pending' && !booking.activeTransferCheckId && now >= bookingHoldExpiresAt(booking)) return 'hold_ended';
  if (checkoutExpiresAt(booking) > now) return 'card_open';
  const due = checkoutBalance(booking);
  if (!Number.isSafeInteger(due) || due < 1 || due > MAX_TRANSFER_MINOR) return 'amount';
  return null;
}

/** The account and branch a new check would use, or why transfer is not offered. */
export async function transferSetup(ctx: QueryCtx, options: { ignoreSwitch?: boolean } = {}): Promise<{ account: TransferAccount; branchId: Id<'branches'>; checkHours: number } | { blocker: 'off' | 'no_branch' }> {
  const settings = await readGuestPayments(ctx);
  const account = options.ignoreSwitch ? settings.transferAccount : transferAccountReady(settings);
  if (!account) return { blocker: 'off' };
  const branch = await readDefaultBranch(ctx);
  if (!branch || branch.state === 'archived') return { blocker: 'no_branch' };
  return { account, branchId: branch._id, checkHours: settings.transferCheckHours };
}

/** The saved account (switch on or off) and resort branch that money with no check is recorded against. */
export async function transferAccountForCredits(ctx: QueryCtx) {
  const account = (await readGuestPayments(ctx)).transferAccount;
  const branch = account ? await readDefaultBranch(ctx) : null;
  return account && branch ? { accountKey: accountKeyOf(account.accountNumber), branchId: branch._id } : null;
}

/** Digits of the account number: the bank credit namespace. */
export function accountKeyOf(accountNumber: string) {
  return accountNumber.replace(/\D/g, '');
}

/** A bank credit reference as staff copy it from the statement, normalized so spacing and dashes never make a second key. */
export function normalizeCreditKey(reference: string) {
  const key = reference.normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (key.length < 4 || key.length > 64) transferError('invalid_credit', 'Enter the bank reference for this credit (4–64 letters or digits).');
  return key;
}

const REFERENCE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/** Short, unambiguous reference for the guest to quote: T-XXXXXX. */
export function newTransferReference() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return `T-${[...bytes].map(byte => REFERENCE_ALPHABET[byte % REFERENCE_ALPHABET.length]).join('')}`;
}

/** The stay's verified contact as a one-way key: email when present, else the phone digits; a guest who left neither is only this stay. */
export async function transferSubject(booking: Doc<'bookings'>) {
  return await transferSubjectOf({ email: booking.guestEmailNormalized, phoneDigits: booking.guestPhoneDigits || booking._id });
}

/** W1b-2: the same one-way key for any payer contact (an order's customer), so one guest has one transfer waiting across stays and bills. */
export async function transferSubjectOf(contact: { email?: string; phoneDigits?: string }) {
  return await sha256(`guest-transfer-subject:v1:${contact.email ? `email:${contact.email}` : `phone:${contact.phoneDigits}`}`);
}

/**
 * The guest's phone as a one-way key, however it was typed, so new email addresses don't make new guests.
 * None for a number too short to be one.
 */
export async function transferPhone(phone: string | undefined) {
  const number = canonicalPhone(phone) ?? (phone ?? '').replace(/\D/g, '');
  return number.length < 6 ? undefined : await sha256(`guest-transfer-phone:v1:${number}`);
}

export const ANOTHER_WAITING = 'We are still checking another bank transfer from you. Please wait for our answer, or contact the resort.';

/** One guest has one transfer waiting for staff, by contact and by phone, across stays and bills. `own`: the obligation asking. */
export async function assertNoOtherWaiting(ctx: QueryCtx, guest: Pick<TransferCheck, 'subjectHash' | 'phoneHash'>, own: { bookingId?: Id<'bookings'>; checkId?: Id<'guestTransferChecks'> }) {
  const [contact, phone] = await Promise.all([
    ctx.db.query('guestTransferChecks').withIndex('by_subjectHash_and_state', q => q.eq('subjectHash', guest.subjectHash).eq('state', 'submitted')).take(2),
    guest.phoneHash ? ctx.db.query('guestTransferChecks').withIndex('by_phoneHash_and_state', q => q.eq('phoneHash', guest.phoneHash).eq('state', 'submitted')).take(2) : [],
  ]);
  if ([...contact, ...phone].some(row => row._id !== own.checkId && (!own.bookingId || row.bookingId !== own.bookingId))) transferError('another_waiting', ANOTHER_WAITING);
}

export async function activeCheck(ctx: QueryCtx, booking: Doc<'bookings'>) {
  if (!booking.activeTransferCheckId) return null;
  const check = await ctx.db.get(booking.activeTransferCheckId);
  return check && check.bookingId === booking._id && (check.state === 'reserved' || check.state === 'submitted') ? check : null;
}

/** The stay's checks, newest first (bounded: at most MAX_CHECKS_PER_STAY are ever created). */
export async function stayChecks(ctx: QueryCtx, bookingId: Id<'bookings'>) {
  const rows = await ctx.db.query('guestTransferChecks').withIndex('by_bookingId_and_attemptKey', q => q.eq('bookingId', bookingId)).take(MAX_CHECKS_PER_STAY + 1);
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export async function scheduleClose(ctx: MutationCtx, check: Pick<TransferCheck, '_id' | 'dueAt'>) {
  await ctx.scheduler.runAt(check.dueAt, internal.bookings.transferChecks.closeIfDue, { checkId: check._id });
}

export async function logCheck(ctx: MutationCtx, checkId: Id<'guestTransferChecks'>, actor: string, kind: string, after: Record<string, unknown>, reason?: string) {
  await appendRecordHistory(ctx, { entityType: TRANSFER_HISTORY, entityId: checkId, actor, kind, after, ...(reason ? { reason } : {}) });
}

/**
 * Closes an open check once: frees the stay's lock and, when the date hold has also ended, releases
 * the dates (the hold expiry the check had paused). Closed checks stay for reconciliation.
 */
export async function closeTransferCheck(ctx: MutationCtx, check: TransferCheck, reason: CloseReason, actor: string, note?: string) {
  if (check.state !== 'reserved' && check.state !== 'submitted') return false;
  const now = Date.now();
  await ctx.db.patch(check._id, { state: 'closed', closedAt: now, closedBy: actor, closeReason: reason });
  await logCheck(ctx, check._id, actor, 'closed', { reason, bookingId: check.bookingId ?? null, orderId: check.orderId ?? null }, note);
  if (!check.bookingId) {
    // W1b-2: an order check's bill is held by its POS online attempt; POS releases that claim next.
    await ctx.scheduler.runAfter(0, internal.pos.onlinePayments.releaseClosedTransfer, { checkId: check._id });
    return true;
  }
  const booking = await ctx.db.get(check.bookingId);
  if (booking?.activeTransferCheckId === check._id) {
    await ctx.db.patch(booking._id, { activeTransferCheckId: undefined });
    await expireHold(ctx, (await ctx.db.get(booking._id))!);
  }
  return true;
}

/**
 * Before a guest starts card checkout: an unsent transfer gives way to the card (the guest chose it),
 * a sent one keeps the stay until staff decide. Returns the current booking.
 */
export async function yieldTransferToCard(ctx: MutationCtx, booking: Doc<'bookings'>) {
  if (!booking.activeTransferCheckId) return booking;
  const check = await ctx.db.get(booking.activeTransferCheckId);
  if (check?.state === 'submitted') {
    transferError('transfer_waiting', 'We are checking your bank transfer. Other methods open again if we cannot find it.');
  }
  if (check) await closeTransferCheck(ctx, check, 'card_chosen', 'system:guest');
  if (!check || check.state !== 'reserved') await ctx.db.patch(booking._id, { activeTransferCheckId: undefined });
  return (await ctx.db.get(booking._id))!;
}

/** A sent transfer nobody answered: staff are told again this often. */
export const STILL_WAITING_MS = 24 * 60 * 60_000;

/**
 * The clock came to an open check. An unsent one closes: opening the bank details holds nothing past the
 * date hold. A stay's sent one never does: the guest says they paid, so its nights stay closed until a
 * person answers, and staff are told again. A bill's sent one holds no nights and closes at its deadline.
 */
export async function clockTransferCheck(ctx: MutationCtx, check: TransferCheck | null, now: number) {
  if (!check || (check.state !== 'reserved' && check.state !== 'submitted') || check.dueAt > now) return false;
  if (check.state === 'submitted' && check.bookingId) {
    // Moved on, so checks that wait for days never fill the sweep's batch.
    await ctx.db.patch(check._id, { dueAt: now + STILL_WAITING_MS });
    await notifyStaff(ctx, { type: 'transfer', checkId: check._id });
    return false;
  }
  return await closeTransferCheck(ctx, check, check.state === 'reserved' ? 'not_sent' : 'deadline', 'system:transfer-clock');
}

/** What the guest may see: the account they pay into, the amount, the reference and the check's phase. */
export async function guestCheckView(ctx: QueryCtx, check: TransferCheck) {
  const order = check.state === 'confirmed' && check.orderId ? await ctx.db.get(check.orderId) : null;
  const stay = check.state === 'confirmed' && !check.orderId && check.bookingId ? await ctx.db.get(check.bookingId) : null;
  // A stay's own payments say what we hold: a check keeps what staff typed, right or wrong.
  const receivedMinor = check.state !== 'confirmed' ? null : stay ? stayMoney(stay).net : check.credit?.amountMinor ?? check.amountMinor;
  return {
    checkId: check._id,
    state: check.state,
    amountMinor: check.amountMinor,
    currency: check.currency,
    reference: check.reference,
    account: { bankName: check.account.bankName, accountName: check.account.accountName, accountNumber: check.account.accountNumber, promptPayId: check.account.promptPayId ?? null },
    /** While reserved: send and tap "I've sent it" before this. Once sent: when staff should have answered; a stay's check waits on after it. */
    holdUntil: check.deadlineAt ?? check.dueAt,
    submittedAt: check.submittedAt ?? null,
    closeReason: check.closeReason ?? null,
    /** A bill's till receipt, issued when staff confirmed the money; a stay's own receipt code once the transfer posts to it. */
    receiptNumber: order?.status === 'paid' && order.receiptNumber !== undefined ? formatReceiptNumber(order.receiptNumber) : stay?.receiptNumber ?? null,
    /** What we hold for the stay now, every payment together and live, once staff confirmed this transfer; a bill's own amount. */
    receivedMinor,
    /** What the stay still owes after a confirmed transfer, live. */
    leftMinor: stay && isPayable(stay) ? checkoutBalance(stay) : 0,
  };
}

export function assertCreditTime(check: TransferCheck, receivedAt: number, now: number) {
  if (!Number.isSafeInteger(receivedAt) || receivedAt > now + 5 * 60_000) transferError('invalid_credit_time', 'Enter when the money arrived; it cannot be in the future.');
  if (receivedAt < check.createdAt - CREDIT_CLOCK_SKEW_MS) transferError('credit_before_check', 'This credit arrived before the guest saw the transfer details. It belongs to another payment.');
}

/** Where a bank credit was already used within the account: a confirmed check or a recorded credit. */
export async function creditUse(ctx: QueryCtx, accountKey: string, creditKey: string) {
  const check = await ctx.db.query('guestTransferChecks').withIndex('by_accountKey_and_creditKey', q => q.eq('accountKey', accountKey).eq('creditKey', creditKey)).first();
  const credit = check ? null : await ctx.db.query('guestTransferCredits').withIndex('by_accountKey_and_creditKey', q => q.eq('accountKey', accountKey).eq('creditKey', creditKey)).first();
  return { check, credit };
}

/** Bank credits are unique within the account: one credit never pays two stays or sits on two records. */
export async function assertCreditUnused(ctx: QueryCtx, accountKey: string, creditKey: string) {
  const { check, credit } = await creditUse(ctx, accountKey, creditKey);
  if (check || credit) transferError('credit_used', 'This bank credit was already matched to another transfer check or recorded as money to resolve.');
}

export function canUseTransferCheck(actor: StaffActor, check: Pick<TransferCheck, 'branchId'>) {
  return actor.companyScope || actor.branchIds.includes(check.branchId);
}

/** The check's branch, and for a bill's check (W1b-2) also the bill's own selling branch. */
export async function canUseCheck(ctx: QueryCtx, actor: StaffActor, check: TransferCheck) {
  if (!canUseTransferCheck(actor, check)) return false;
  if (check.bookingId || !check.orderId) return true;
  const order = await ctx.db.get(check.orderId);
  return !!order && canAccessCheckoutOrderBranch(actor, order);
}

export type TransferSettlementInput = {
  checkId: Id<'guestTransferChecks'>; expectedBookingRevision: number; amountMinor: number;
  creditReference: string; receivedAt: number; note?: string;
  /** Staff saw another amount than asked and said to record it as it is (a stay only). */
  otherAmount?: boolean;
};

/**
 * Staff "Money found" for a stay's check, in one transaction. The bank credit must be the exact
 * amount, or another one staff said to record as it is, and unused within the account; the stay must still
 * owe what was asked at the revision staff reviewed, with no card checkout or till collection open.
 * Too little is a part payment: the stay is confirmed, keeps its nights and owes the rest. Too much pays
 * the stay, and the rest goes to the list of money to resolve. The stay's own
 * payment writer (recordStayPayment) then posts it as a bank transfer, keyed by the check, and the
 * check closes with the credit, so one credit never pays two stays. No till order is involved.
 * Retrying with the same credit replays the first result; another credit or amount never re-approves it.
 */
export async function settleStayTransferCheck(ctx: MutationCtx, actor: StaffActor, input: TransferSettlementInput) {
  const check = await ctx.db.get(input.checkId);
  if (!check || !check.bookingId || !canUseTransferCheck(actor, check)) transferError('check_missing', 'Transfer check not found.');
  const creditKey = normalizeCreditKey(input.creditReference);
  const idempotencyKey = `transfer-check:${check._id}`;
  if (check.state === 'confirmed') {
    const payment = await ctx.db.query('bookingPayments').withIndex('by_idempotencyKey', q => q.eq('idempotencyKey', idempotencyKey)).first();
    if (check.creditKey === creditKey && check.credit?.amountMinor === input.amountMinor && payment) return { paymentId: payment._id, replayed: true };
    transferError('already_confirmed', 'This transfer was already confirmed with another bank credit.');
  }
  if (check.state === 'reserved') {
    transferError('not_sent', 'The guest has not said this transfer was sent. If the money arrived, close the check and record it as an exception.');
  }
  if (check.state !== 'submitted') transferError('check_closed', 'This check is closed. Record money that arrived late as an exception.');
  const note = input.note?.trim() || undefined;
  if (note && note.length > 500) transferError('invalid_note', 'Keep the note under 500 characters.');
  const now = Date.now();
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor < 1) transferError('invalid_amount', 'Enter the amount that arrived.');
  if (input.amountMinor !== check.amountMinor && !input.otherAmount) {
    transferError('amount_mismatch', 'This is not the exact amount the guest was asked to send. Check the amount, then record it as it arrived.');
  }
  const posted = Math.min(input.amountMinor, check.amountMinor);
  const extra = input.amountMinor - posted;
  // No deadline here: the check waits until a person answers, so money that took days still counts.
  assertCreditTime(check, input.receivedAt, now);
  await assertCreditUnused(ctx, check.accountKey, creditKey);
  const booking = await ctx.db.get(check.bookingId);
  if (!booking || booking.activeTransferCheckId !== check._id) transferError('check_released', 'This stay is no longer held for this transfer.');
  if (!Number.isInteger(input.expectedBookingRevision) || input.expectedBookingRevision !== bookingRevision(booking)) {
    transferError('stay_changed', 'This stay changed since you opened it. Reload and check again.');
  }
  // A card checkout reserved or open (even before Stripe answered) still claims the stay.
  if (checkoutExpiresAt(booking) > now) transferError('card_open', 'The guest has a card checkout open on this stay. Wait for it to finish or expire.');
  if (booking.currency !== check.currency || !isPayable(booking) || checkoutBalance(booking) !== check.amountMinor) {
    transferError('amount_changed', 'The stay no longer owes the amount on this check. Close the check and record the money as an exception.');
  }
  // A till already collecting for this stay keeps it (the same rule as card checkout).
  await assertDeskStayReleased(ctx, booking);
  // The check's own hold gives way to its payment in this transaction (recordStayPayment refuses a held stay).
  await ctx.db.patch(booking._id, { activeTransferCheckId: undefined });
  const { paymentId } = await recordStayPayment(ctx, booking._id, {
    origin: 'manual', method: 'transfer', actor: actor.email, paymentLabel: 'admin', effectiveAt: input.receivedAt,
    idempotencyKey, expectedAmount: check.amountMinor, amount: posted, notifyGuest: true,
  });
  if (!paymentId) transferError('amount_changed', 'The stay no longer owes the amount on this check. Close the check and record the money as an exception.');
  await ctx.db.patch(paymentId, { bankEvidence: { checkId: check._id, accountKey: check.accountKey, creditKey, receivedAt: input.receivedAt } });
  await ctx.db.patch(check._id, {
    state: 'confirmed', creditKey, closedAt: now, closedBy: actor.email,
    credit: { reference: input.creditReference.trim().slice(0, 100), amountMinor: input.amountMinor, receivedAt: input.receivedAt, recordedAt: now, recordedBy: actor.email, ...(note ? { note } : {}) },
  });
  await logCheck(ctx, check._id, actor.email, 'confirmed', { bookingId: booking._id, paymentId, creditKey, amountMinor: input.amountMinor, askedMinor: check.amountMinor, receivedAt: input.receivedAt }, note);
  if (extra > 0) await keepExtra(ctx, (await ctx.db.get(check._id))!, extra, actor.email, now);
  // The first payment confirms the stay to the guest; a later part payment is news to them too.
  if (posted < check.amountMinor && booking.confirmationEmailsQueuedAt !== undefined) await tellPaymentChanged(ctx, booking._id);
  return { paymentId, replayed: false };
}

/** What came on a confirmed check's credit above what the stay owed goes on the list of money to resolve. */
async function keepExtra(ctx: MutationCtx, check: TransferCheck, extra: number, by: string, now: number) {
  const { creditKey, credit } = check;
  const entry = { creditKey: creditKey!, amountMinor: extra, receivedAt: credit!.receivedAt };
  const creditId = await ctx.db.insert('guestTransferCredits', {
    ...entry, branchId: check.branchId, accountKey: check.accountKey, reference: credit!.reference, checkId: check._id, bookingId: check.bookingId,
    note: 'The guest sent more than asked', recordedAt: now, recordedBy: by, status: 'open',
  });
  await logCheck(ctx, check._id, by, 'credit_recorded', { creditId, ...entry });
}

/** The stay payments this check posted, oldest first: one live at most, the others corrected or cancelled. */
export async function checkPayments(ctx: QueryCtx, check: TransferCheck) {
  if (!check.bookingId) return [];
  const rows = await ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', check.bookingId!)).take(MAX_STAY_ROWS);
  return rows.filter(row => row.bankEvidence?.checkId === check._id);
}

/**
 * Staff typed the wrong amount on "Money found" for a stay. In one transaction the payment it posted is
 * cancelled with the reason and the right one is recorded with the same bank credit and arrival time; both
 * stay in the history. Money to resolve that came only from the wrong amount is taken back, and what is
 * really above the balance is listed. A payment somebody already cancelled is simply recorded again.
 * Sent twice, the second finds the amount already right and writes nothing.
 */
export async function correctStayTransferCheck(ctx: MutationCtx, actor: StaffActor, input: { checkId: Id<'guestTransferChecks'>; expectedBookingRevision: number; amountMinor: number; reason: string }) {
  const check = await ctx.db.get(input.checkId);
  if (!check || !check.bookingId || !canUseTransferCheck(actor, check)) transferError('check_missing', 'Transfer check not found.');
  if (check.state !== 'confirmed' || !check.credit || !check.creditKey) transferError('not_confirmed', 'Only a confirmed transfer has an amount to correct.');
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor < 1) transferError('invalid_amount', 'Enter the amount that arrived.');
  const reason = cleanReason(input.reason)!;
  const posted = await checkPayments(ctx, check);
  const wrong = posted.find(row => row.status === 'recorded');
  if (wrong && check.credit.amountMinor === input.amountMinor) return { replayed: true };
  const booking = await ctx.db.get(check.bookingId);
  if (!booking) transferError('check_missing', 'Transfer check not found.');
  if (input.expectedBookingRevision !== bookingRevision(booking)) transferError('stay_changed', 'This stay changed since you opened it. Reload and check again.');
  if (booking.status === 'cancelled') transferError('stay_cancelled', 'This stay is cancelled. Reopen it first, then correct the amount.');
  assertNoLiveCheckout(booking);
  await assertDeskStayReleased(ctx, booking);
  const now = Date.now();
  if (wrong) {
    const blocked = paymentCancelBlocker(booking, wrong);
    if (blocked) transferError('payment_kept', blocked);
    await ctx.db.patch(wrong._id, { status: 'cancelled', cancelledAt: now, cancelledBy: actor.email, cancelReason: reason });
    await writeBooking(ctx, booking, await stayPaymentReversalPatch(ctx, booking, roundMoney(stayMoney(booking).gross - wrong.amount)),
      { actor: actor.email, kind: 'payment_cancelled', reason, details: { amount: wrong.amount, paymentId: wrong._id } });
    await keepEntryCorrection(ctx, wrong, actor.email, reason);
  }
  const owed = checkoutBalance((await ctx.db.get(booking._id))!);
  if (owed < 1) transferError('nothing_owed', 'This stay owes nothing now. Look at its payments: this money may already be recorded there.');
  const amount = Math.min(input.amountMinor, owed);
  const { paymentId } = await recordStayPayment(ctx, booking._id, {
    origin: 'manual', method: 'transfer', actor: actor.email, paymentLabel: 'admin', effectiveAt: check.credit.receivedAt,
    idempotencyKey: `transfer-check:${check._id}:${posted.length}`, expectedAmount: owed, amount, notifyGuest: false,
  });
  await ctx.db.patch(paymentId!, { bankEvidence: { checkId: check._id, accountKey: check.accountKey, creditKey: check.creditKey, receivedAt: check.credit.receivedAt } });
  const extras = await ctx.db.query('guestTransferCredits').withIndex('by_accountKey_and_creditKey', q => q.eq('accountKey', check.accountKey).eq('creditKey', check.creditKey!)).take(MAX_STAY_ROWS);
  for (const extra of extras.filter(row => row.checkId === check._id && row.status === 'open')) {
    await ctx.db.patch(extra._id, { status: 'resolved', resolution: { note: `Amount corrected: ${reason}`.slice(0, 500), by: actor.email, at: now } });
    await appendRecordHistory(ctx, { entityType: TRANSFER_CREDIT_HISTORY, entityId: extra._id, actor: actor.email, kind: 'resolved', after: { checkId: check._id }, reason });
  }
  await ctx.db.patch(check._id, { credit: { ...check.credit, amountMinor: input.amountMinor, recordedAt: now, recordedBy: actor.email } });
  await logCheck(ctx, check._id, actor.email, 'corrected', {
    bookingId: booking._id, fromMinor: check.credit.amountMinor, amountMinor: input.amountMinor, cancelledPaymentId: wrong?._id ?? null, paymentId, creditKey: check.creditKey,
  }, reason);
  if (input.amountMinor > amount) await keepExtra(ctx, (await ctx.db.get(check._id))!, input.amountMinor - amount, actor.email, now);
  await tellPaymentChanged(ctx, booking._id);
  return { replayed: false };
}

// --- W1b-2: order obligations ---

/** Thai QR (tag 54) and our till take at most this many satang (also for bills). */
export const MAX_ORDER_TRANSFER_MINOR = MAX_TRANSFER_MINOR;

/**
 * W1b-2: a guest paying a bill by transfer. POS has admitted the online attempt (its claim holds the
 * bill) and calls this to reserve the check with the attempt's frozen amount. The same attempt key
 * returns its check. One guest has one transfer waiting (subject), across stays and bills.
 */
export async function reserveOrderTransferCheck(ctx: MutationCtx, input: {
  orderId: Id<'orders'>; attemptKey: string; amountMinor: number; currency: string; revision: number; subjectHash: string; phoneHash?: string; dueAt: number;
  /** The bill's selling branch (orderSellingBranch), when it has one. */
  branchId: Id<'branches'> | undefined;
}) {
  const existing = await ctx.db.query('guestTransferChecks').withIndex('by_orderId_and_attemptKey', q => q.eq('orderId', input.orderId).eq('attemptKey', input.attemptKey)).unique();
  if (existing) return existing;
  const setup = await transferSetup(ctx);
  if ('blocker' in setup) transferError('transfer_off', 'Bank transfer is not available for this bill.');
  // One saved account for the default branch (Wave 1): another branch's bill waits for its own account mapping.
  if (input.branchId && input.branchId !== setup.branchId) transferError('transfer_off', 'Bank transfer is not available for this bill.');
  // Before our account is shown: a guest with another transfer waiting for staff pays another way.
  await assertNoOtherWaiting(ctx, input, {});
  if (input.currency !== 'THB' || !Number.isSafeInteger(input.amountMinor) || input.amountMinor < 1 || input.amountMinor > MAX_TRANSFER_MINOR) {
    transferError('amount', 'Bank transfer is not available for this bill.');
  }
  const now = Date.now();
  const checkId = await ctx.db.insert('guestTransferChecks', {
    orderId: input.orderId, branchId: setup.branchId, attemptKey: input.attemptKey, reference: newTransferReference(),
    amountMinor: input.amountMinor, currency: input.currency, bookingRevision: input.revision, account: setup.account,
    accountKey: accountKeyOf(setup.account.accountNumber), subjectHash: input.subjectHash, phoneHash: input.phoneHash, state: 'reserved', createdAt: now, dueAt: input.dueAt,
  });
  await scheduleClose(ctx, { _id: checkId, dueAt: input.dueAt });
  await logCheck(ctx, checkId, 'system:guest', 'reserved', { orderId: input.orderId, amountMinor: input.amountMinor, dueAt: input.dueAt });
  return (await ctx.db.get(checkId))!;
}

/** W1b-2: "I've sent it" on an order check. Freezes the staff deadline once; repeats never extend it. */
export async function submitOrderTransferCheck(ctx: MutationCtx, check: TransferCheck) {
  if (check.bookingId || !check.orderId) transferError('check_missing', 'Transfer check not found.');
  if (check.state === 'submitted' || check.state === 'confirmed') return check;
  const now = Date.now();
  if (check.state !== 'reserved' || now >= check.dueAt) transferError('check_closed', 'The time to pay this bill ended. Start again, or contact the resort if you already sent the money.');
  await assertNoOtherWaiting(ctx, check, { checkId: check._id });
  const deadlineAt = now + (await readGuestPayments(ctx)).transferCheckHours * 3_600_000;
  await ctx.db.patch(check._id, { state: 'submitted', submittedAt: now, deadlineAt, dueAt: deadlineAt });
  await scheduleClose(ctx, { _id: check._id, dueAt: deadlineAt });
  await logCheck(ctx, check._id, 'system:guest', 'submitted', { orderId: check.orderId, deadlineAt });
  return (await ctx.db.get(check._id))!;
}

export type PreparedOrderTransfer =
  | { kind: 'replay'; orderId: Id<'orders'>; receiptNumber: number }
  | { kind: 'settle'; check: TransferCheck; orderId: Id<'orders'>; creditKey: string; creditReference: string; receivedAt: number; note?: string };

/**
 * W1b-2 staff "Money found" for an order check: the same checks as a stay's (exact amount, unused
 * bank credit within the account, inside the check window), against the revision staff reviewed.
 * POS then posts it once through finishPaidOrder in the same transaction.
 */
export async function prepareOrderTransferSettlement(ctx: MutationCtx, actor: StaffActor, input: TransferSettlementInput): Promise<PreparedOrderTransfer> {
  const check = await ctx.db.get(input.checkId);
  if (!check || check.bookingId || !check.orderId || !await canUseCheck(ctx, actor, check)) transferError('check_missing', 'Transfer check not found.');
  const creditKey = normalizeCreditKey(input.creditReference);
  if (check.state === 'confirmed') {
    const order = await ctx.db.get(check.orderId);
    if (check.creditKey === creditKey && check.credit?.amountMinor === input.amountMinor && order?.receiptNumber !== undefined) {
      return { kind: 'replay', orderId: order._id, receiptNumber: order.receiptNumber };
    }
    transferError('already_confirmed', 'This transfer was already confirmed with another bank credit.');
  }
  if (check.state === 'reserved') {
    transferError('not_sent', 'The guest has not said this transfer was sent. If the money arrived, close the check and record it as an exception.');
  }
  if (check.state !== 'submitted') transferError('check_closed', 'This check is closed. Record money that arrived late as an exception.');
  const note = input.note?.trim() || undefined;
  if (note && note.length > 500) transferError('invalid_note', 'Keep the note under 500 characters.');
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor !== check.amountMinor) {
    transferError('amount_mismatch', 'The credit must be the exact amount the guest was asked to send. Record any other amount as an exception.');
  }
  assertCreditTime(check, input.receivedAt, Date.now());
  if (input.receivedAt > (check.deadlineAt ?? check.dueAt)) {
    transferError('late_credit', 'This credit arrived after the check window. Close the check, then record it as late money.');
  }
  if (input.expectedBookingRevision !== check.bookingRevision) transferError('stay_changed', 'This bill changed since you opened it. Reload and check again.');
  await assertCreditUnused(ctx, check.accountKey, creditKey);
  return { kind: 'settle', check, orderId: check.orderId, creditKey, creditReference: input.creditReference.trim().slice(0, 100), receivedAt: input.receivedAt, note };
}

/** W1b-3: a guest switching away from an unsent order transfer before tapping "I've sent it". A sent one stays locked until staff decide. */
export async function cancelUnsentOrderTransferCheck(ctx: MutationCtx, check: TransferCheck) {
  if (check.bookingId || !check.orderId) transferError('check_missing', 'Transfer check not found.');
  if (check.state === 'submitted') transferError('transfer_waiting', 'We are checking your bank transfer. Other methods open again if we cannot find it.');
  if (check.state !== 'reserved') return false;
  const now = Date.now();
  await ctx.db.patch(check._id, { state: 'closed', closedAt: now, closedBy: 'system:guest', closeReason: 'card_chosen' });
  await logCheck(ctx, check._id, 'system:guest', 'closed', { reason: 'card_chosen', bookingId: null, orderId: check.orderId });
  return true;
}

/** After POS posted the bill: consume the bank credit within the account and confirm the check. */
export async function completeOrderTransferSettlement(ctx: MutationCtx, prepared: Extract<PreparedOrderTransfer, { kind: 'settle' }>, actor: string) {
  const { check, creditKey, creditReference, receivedAt, note } = prepared;
  const now = Date.now();
  await ctx.db.patch(check._id, {
    state: 'confirmed', creditKey, closedAt: now, closedBy: actor,
    credit: { reference: creditReference, amountMinor: check.amountMinor, receivedAt, recordedAt: now, recordedBy: actor, ...(note ? { note } : {}) },
  });
  await logCheck(ctx, check._id, actor, 'confirmed', { orderId: prepared.orderId, creditKey, amountMinor: check.amountMinor, receivedAt }, note);
}
