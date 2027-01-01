import { ConvexError, v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { internalMutation, publicMutation, publicQuery, requireApproval, staffMutation, staffQuery, type QueryCtx } from '../auth/model';
import { assertDeskStayReleased } from '../pos/model';
import { readGuestPayments } from '../settings/model';
import { bookingRevision } from '../shared/bookingMoney';
import { ownHoldUntil } from '../shared/stayHold';
import { formatReceiptNumber } from '../shared/orderMath';
import { acceptedTermsSnapshot, recordFirstTermsAcceptance, stayPolicyText } from './private/bookingTerms';
import { checkoutBalance, isPayable } from './private/stays';
import {
  accountKeyOf, activeCheck, assertCreditTime, assertCreditUnused, assertNoOtherWaiting, canUseCheck, canUseTransferCheck, checkPayments, clockTransferCheck, closeTransferCheck, CONFIRMED_STAY_CLAIM_MS, correctStayTransferCheck,
  creditUse, guestCheckView, logCheck, MAX_CHECKS_PER_STAY, newTransferReference, normalizeCreditKey, scheduleClose, stayChecks,
  stayTransferBlocker, TRANSFER_CREDIT_HISTORY, transferAccountForCredits, transferError, transferPhone, transferSetup, transferSubject, type TransferCheck,
} from './private/transferCheck';
import { transferCheckState, transferCloseReason } from './transferTables';
import { promptPayBlocker } from './private/stripeHostedEvents';
import { acceptedTermsInput } from './validators';
import { appendRecordHistory } from '../audit/model';
import { notifyStaff } from '../notifications/model';
import { cardOfferedTo } from './payments/config';

/**
 * W1a guest bank transfer for a stay. The guest sees our account and QR with the exact amount, pays
 * in their banking app and taps "I've sent it"; staff then find the credit and confirm it
 * (pos/commands/settleOrder settleTransferCheck), which posts it to the stay's own payments. Three clocks stay apart:
 * the date hold (send before it ends), when staff should have answered, frozen at "I've sent it", and the QR,
 * which never expires. No clock ends a sent transfer: it holds the nights until a person answers. While a check is open it holds the stay: no edit, cancel, card or desk payment.
 */

const guestCheck = v.object({
  checkId: v.id('guestTransferChecks'),
  state: transferCheckState,
  amountMinor: v.number(),
  currency: v.string(),
  reference: v.string(),
  account: v.object({ bankName: v.string(), accountName: v.string(), accountNumber: v.string(), promptPayId: v.union(v.string(), v.null()) }),
  holdUntil: v.number(),
  submittedAt: v.union(v.number(), v.null()),
  closeReason: v.union(transferCloseReason, v.null()),
  receiptNumber: v.union(v.string(), v.null()),
  receivedMinor: v.union(v.number(), v.null()),
  leftMinor: v.number(),
});

const blocker = v.union(
  v.literal('off'), v.literal('currency'), v.literal('not_payable'), v.literal('ranged'), v.literal('no_hold'),
  v.literal('hold_ended'), v.literal('card_open'), v.literal('no_branch'), v.literal('amount'),
);

function guestBooking(booking: Doc<'bookings'> | null, accessToken: string): Doc<'bookings'> {
  if (!booking?.accessToken || booking.accessToken !== accessToken) throw new ConvexError('Booking access denied');
  return booking;
}

/** The newest check the guest should see: the open one, else the last outcome. */
async function latestGuestCheck(ctx: QueryCtx, booking: Doc<'bookings'>) {
  return await activeCheck(ctx, booking) ?? (await stayChecks(ctx, booking._id))[0] ?? null;
}

const promptPayBlockerValidator = v.union(
  v.literal('off'), v.literal('currency'), v.literal('ranged'), v.literal('not_payable'), v.literal('amount'), v.literal('hold_short'), v.literal('processing'),
);

/** What the pay page may offer, and the open or last transfer check. Bank details only for the link holder. */
export const stayPayOptions = publicQuery({
  reason: 'Booking access-token capability; returns only this stay’s transfer state and the account it was told to pay.',
  args: { bookingId: v.id('bookings'), accessToken: v.string() },
  returns: v.object({
    transfer: v.object({ offered: v.boolean(), blocker: v.union(blocker, v.null()), check: v.union(guestCheck, v.null()) }),
    /**
     * W1a-2: Stripe's own page. Card is offered while its switch and proof allow it
     * (cardReadiness); Thai QR while its own switch and proof, and the stay, do. `processing`: Stripe is
     * still confirming a payment on this stay.
     */
    hosted: v.object({
      card: v.boolean(),
      promptpay: v.object({ offered: v.boolean(), blocker: v.union(promptPayBlockerValidator, v.null()) }),
      processing: v.boolean(),
    }),
    guestLocale: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const booking = guestBooking(await ctx.db.get(args.bookingId), args.accessToken);
    const latest = await latestGuestCheck(ctx, booking);
    const setup = await transferSetup(ctx);
    // eslint-disable-next-line convex-queries/no-clock -- payment: which ways to pay are open ends with the hold
    const now = Date.now();
    const reason = 'blocker' in setup ? setup.blocker : stayTransferBlocker(booking, now);
    const qr = await promptPayBlocker(ctx, booking, now);
    return {
      transfer: { offered: reason === null, blocker: reason, check: latest ? await guestCheckView(ctx, latest) : null },
      hosted: { card: await cardOfferedTo(ctx, booking.guestEmailNormalized), promptpay: { offered: qr === null, blocker: qr }, processing: Boolean(booking.stripeCheckoutProcessingAt) },
      guestLocale: booking.guestLocale ?? null,
    };
  },
});

/** Shows the transfer details: reserves the exact amount on the stay, or returns the open check. */
export const startTransfer = publicMutation({
  reason: 'Booking access-token capability; reserves a transfer check only on this payable stay while the transfer switch is on.',
  args: { bookingId: v.id('bookings'), accessToken: v.string(), acceptedTerms: v.optional(acceptedTermsInput) },
  returns: guestCheck,
  handler: async (ctx, args) => {
    let booking = guestBooking(await ctx.db.get(args.bookingId), args.accessToken);
    const open = await activeCheck(ctx, booking);
    if (open) return await guestCheckView(ctx, open);
    const setup = await transferSetup(ctx);
    if ('blocker' in setup) transferError('transfer_off', 'Bank transfer is not available for this stay. Choose another way to pay, or contact the resort.');
    const now = Date.now();
    const blocked = stayTransferBlocker(booking, now);
    if (blocked) transferError(blocked, blocked === 'card_open'
      ? 'A card payment is open for this stay. Finish it, or wait for it to expire.'
      : 'Bank transfer is not available for this stay. Choose another way to pay, or contact the resort.');
    await assertDeskStayReleased(ctx, booking);
    const checks = await stayChecks(ctx, booking._id);
    if (checks.length >= MAX_CHECKS_PER_STAY) transferError('too_many', 'Contact the resort to pay this stay by bank transfer.');
    const subjectHash = await transferSubject(booking);
    const phoneHash = await transferPhone(booking.guestPhone);
    await assertNoOtherWaiting(ctx, { subjectHash, phoneHash }, { bookingId: booking._id });
    if (args.acceptedTerms && !booking.termsAcceptance) {
      await recordFirstTermsAcceptance(ctx, booking, await acceptedTermsSnapshot(ctx, args.acceptedTerms, 'payment_link', stayPolicyText(booking)));
      booking = (await ctx.db.get(booking._id))!;
    }
    // A pending stay keeps its date hold; one that nothing lets go (confirmed, or a deposit was paid) is claimed briefly.
    const dueAt = ownHoldUntil(booking) ?? now + CONFIRMED_STAY_CLAIM_MS;
    const checkId = await ctx.db.insert('guestTransferChecks', {
      bookingId: booking._id,
      branchId: setup.branchId,
      attemptKey: String(checks.length + 1),
      // The guest quotes one reference for the stay, across retries.
      reference: booking.confirmationCode ?? checks[0]?.reference ?? newTransferReference(),
      amountMinor: checkoutBalance(booking),
      currency: booking.currency,
      bookingRevision: bookingRevision(booking),
      account: setup.account,
      accountKey: accountKeyOf(setup.account.accountNumber),
      subjectHash,
      phoneHash,
      state: 'reserved',
      createdAt: now,
      dueAt,
    });
    await ctx.db.patch(booking._id, { activeTransferCheckId: checkId });
    await scheduleClose(ctx, { _id: checkId, dueAt });
    await logCheck(ctx, checkId, 'system:guest', 'reserved', { bookingId: booking._id, amountMinor: checkoutBalance(booking), dueAt });
    return await guestCheckView(ctx, (await ctx.db.get(checkId))!);
  },
});

/** "I've sent it": staff are to answer, and the nights wait for them. Repeated taps never extend it. */
export const markTransferSent = publicMutation({
  reason: 'Booking access-token capability; marks only this stay’s own open transfer check as sent.',
  args: { bookingId: v.id('bookings'), accessToken: v.string(), checkId: v.id('guestTransferChecks') },
  returns: guestCheck,
  handler: async (ctx, args) => {
    const booking = guestBooking(await ctx.db.get(args.bookingId), args.accessToken);
    const check = await ctx.db.get(args.checkId);
    if (!check || check.bookingId !== booking._id) throw new ConvexError('Booking access denied');
    if (check.state === 'submitted' || check.state === 'confirmed') return await guestCheckView(ctx, check);
    const now = Date.now();
    if (check.state !== 'reserved' || booking.activeTransferCheckId !== check._id || now >= check.dueAt) {
      transferError('check_closed', 'The time to pay this stay ended. Start again, or contact the resort if you already sent the money.');
    }
    // The stay must still owe exactly this amount; otherwise the check closes and the guest is told.
    if (!isPayable(booking) || booking.currency !== check.currency || checkoutBalance(booking) !== check.amountMinor) {
      await closeTransferCheck(ctx, check, 'stay_changed', 'system:guest');
      return await guestCheckView(ctx, (await ctx.db.get(check._id))!);
    }
    await assertNoOtherWaiting(ctx, check, { bookingId: booking._id });
    // Turning the switch off stops new transfers only; a guest who already paid still gets checked.
    const deadlineAt = now + (await readGuestPayments(ctx)).transferCheckHours * 3_600_000;
    await ctx.db.patch(check._id, { state: 'submitted', submittedAt: now, deadlineAt, dueAt: deadlineAt });
    await scheduleClose(ctx, { _id: check._id, dueAt: deadlineAt });
    await logCheck(ctx, check._id, 'system:guest', 'submitted', { bookingId: booking._id, deadlineAt });
    await notifyStaff(ctx, { type: 'transfer', checkId: check._id });
    return await guestCheckView(ctx, (await ctx.db.get(check._id))!);
  },
});

// --- Staff ---

async function staffRow(ctx: QueryCtx, check: TransferCheck) {
  const booking = check.bookingId ? await ctx.db.get(check.bookingId) : null;
  const property = booking ? await ctx.db.get(booking.propertyId) : null;
  const order = check.orderId ? await ctx.db.get(check.orderId) : null;
  // W1b-2: an order check pays a guest's bill; its revision is the bill's frozen quote revision.
  const forOrder = !check.bookingId;
  const payer = forOrder && order?.customerId ? await ctx.db.get(order.customerId) : null;
  return {
    checkId: check._id,
    /** What this check pays: a stay, or a guest's bill (W1b-2). */
    obligation: forOrder ? 'order' as const : 'stay' as const,
    bookingId: check.bookingId ?? null,
    orderId: check.orderId ?? null,
    reference: check.reference,
    state: check.state,
    amountMinor: check.amountMinor,
    currency: check.currency,
    bank: `${check.account.bankName} · ${check.account.accountNumber}`,
    guestName: forOrder ? payer?.name ?? order?.customerSnapshot?.name ?? 'Guest bill' : booking?.guestName ?? 'Deleted stay',
    propertyName: property?.name ?? null,
    checkIn: booking?.checkIn ?? null,
    checkOut: booking?.checkOut ?? null,
    /** The revision "Money found" must send back; a changed stay (or bill) is refused. */
    bookingRevision: forOrder ? check.bookingRevision : booking ? bookingRevision(booking) : null,
    /** The stay (or bill) changed after the guest opened the transfer (the check keeps the revision it started from). */
    stayChanged: forOrder ? order?.revision !== check.bookingRevision : !booking || bookingRevision(booking) !== check.bookingRevision,
    stayStillHeld: forOrder ? check.state === 'reserved' || check.state === 'submitted' : booking?.activeTransferCheckId === check._id,
    /**
     * When the stay's date hold ends (a stay still to be paid), else null: closing the check after this
     * cancels the stay and frees its dates. The page compares it with the clock when staff press the
     * button, since a query does not re-run as time passes.
     */
    releasesStayAt: booking ? ownHoldUntil(booking) : null,
    /** What the stay owes online now; differs from the check only if refunded card money changed it. */
    owedMinor: forOrder ? order?.due ?? null : booking ? checkoutBalance(booking) : null,
    createdAt: check.createdAt,
    submittedAt: check.submittedAt ?? null,
    deadlineAt: check.deadlineAt ?? null,
    dueAt: check.dueAt,
    closedAt: check.closedAt ?? null,
    closeReason: check.closeReason ?? null,
    credit: check.credit ?? null,
    /** What this check's payment carries on a stay now, read from the payments: 0 once it was cancelled. */
    postedMinor: check.state === 'confirmed' && check.bookingId ? (await checkPayments(ctx, check)).find(row => row.status === 'recorded')?.amount ?? 0 : null,
    /** Read from the settled till order, never from the booking. */
    receiptNumber: order?.status === 'paid' && order.receiptNumber !== undefined ? formatReceiptNumber(order.receiptNumber) : null,
  };
}

async function creditRow(ctx: QueryCtx, credit: Doc<'guestTransferCredits'>) {
  const check = credit.checkId ? await ctx.db.get(credit.checkId) : null;
  const booking = credit.bookingId ? await ctx.db.get(credit.bookingId) : null;
  return {
    creditId: credit._id,
    checkId: credit.checkId ?? null,
    checkReference: check?.reference ?? null,
    checkState: check?.state ?? null,
    checkAmountMinor: check?.amountMinor ?? null,
    guestName: booking?.guestName ?? null,
    reference: credit.reference,
    amountMinor: credit.amountMinor,
    receivedAt: credit.receivedAt,
    note: credit.note,
    recordedAt: credit.recordedAt,
    recordedBy: credit.recordedBy,
  };
}

const QUEUE_LIMIT = 100;

/**
 * The till's transfer list: sent transfers to check (longest waiting first), unsent ones, recent
 * outcomes and money to resolve. Only rows for branches this staff member serves (one branch in Wave 1).
 */
export const queue = staffQuery({
  capability: 'checkout',
  args: {},
  handler: async (ctx) => {
    const open = async (state: 'reserved' | 'submitted') =>
      (await ctx.db.query('guestTransferChecks').withIndex('by_state_and_dueAt', q => q.eq('state', state)).take(QUEUE_LIMIT))
        .filter(row => canUseTransferCheck(ctx.staff, row));
    const done = async (state: 'confirmed' | 'closed') =>
      (await ctx.db.query('guestTransferChecks').withIndex('by_state_and_closedAt', q => q.eq('state', state)).order('desc').take(25))
        .filter(row => canUseTransferCheck(ctx.staff, row));
    const [waiting, notSent, confirmed, closed] = await Promise.all([open('submitted'), open('reserved'), done('confirmed'), done('closed')]);
    const credits = (await ctx.db.query('guestTransferCredits').withIndex('by_status_and_recordedAt', q => q.eq('status', 'open')).take(QUEUE_LIMIT))
      .filter(row => canUseTransferCheck(ctx.staff, row));
    const rows = (list: TransferCheck[]) => Promise.all(list.map(check => staffRow(ctx, check)));
    const recent = [...confirmed, ...closed].sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0)).slice(0, 25);
    return {
      // Who waited longest comes first; `dueAt` only says when the clock looks again.
      waiting: await rows(waiting.sort((a, b) => (a.submittedAt ?? 0) - (b.submittedAt ?? 0))),
      notSent: await rows(notSent),
      recent: await rows(recent),
      exceptions: await Promise.all(credits.map(credit => creditRow(ctx, credit))),
      /** Whether guests are offered bank transfer now (Settings › Guest payments). */
      offered: (await readGuestPayments(ctx)).stayGuestTransfer,
    };
  },
});

/** The rows Today shows; the count goes on to QUEUE_LIMIT. */
const WAITING_SHOWN = 3;

/** Sent transfers nobody answered yet, for Today and the menu: how many, and the ones that waited longest. */
export const waiting = staffQuery({
  capability: 'checkout',
  args: {},
  handler: async (ctx) => {
    const open = await ctx.db.query('guestTransferChecks').withIndex('by_state_and_dueAt', q => q.eq('state', 'submitted')).take(QUEUE_LIMIT + 1);
    const mine = open.filter(row => canUseTransferCheck(ctx.staff, row)).sort((a, b) => (a.submittedAt ?? a.createdAt) - (b.submittedAt ?? b.createdAt));
    const rows = await Promise.all(mine.slice(0, WAITING_SHOWN).map(async check => {
      const { guestName, propertyName } = await staffRow(ctx, check);
      return { checkId: check._id, guestName, villa: propertyName, amountMinor: check.amountMinor, submittedAt: check.submittedAt ?? check.createdAt };
    }));
    return { count: mine.length, more: open.length > QUEUE_LIMIT, rows };
  },
});

/**
 * A wrong amount was typed for a stay's confirmed transfer: the payment is replaced by the right one, once
 * (private/transferCheck). Only by who may approve, as any other change to a payment that is recorded (amendPayment).
 */
export const correctAmount = staffMutation({
  capability: 'checkout',
  args: { checkId: v.id('guestTransferChecks'), expectedBookingRevision: v.number(), amountMinor: v.number(), reason: v.string() },
  handler: async (ctx, args) => {
    requireApproval(ctx.staff, 'Only someone who approves refunds can correct a confirmed transfer. Ask a manager.');
    return await correctStayTransferCheck(ctx, ctx.staff, args);
  },
});

/** "Not found": staff could not find the money, or end an unsent check. Closes once; repeats do nothing. */
export const release = staffMutation({
  capability: 'checkout',
  args: { checkId: v.id('guestTransferChecks'), note: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const check = await ctx.db.get(args.checkId);
    if (!check || !await canUseCheck(ctx, ctx.staff, check)) throw new ConvexError('Transfer check not found.');
    const note = args.note?.trim().slice(0, 500) || undefined;
    const before = check.bookingId ? await ctx.db.get(check.bookingId) : null;
    // An unsent check keeps "not sent" (it tells a guest who paid anyway to contact us); a sent one whose
    // amount no longer matches the stay closes as a stay change, not "we couldn't find it".
    const reason = check.state === 'reserved' ? 'not_sent'
      : before && checkoutBalance(before) !== check.amountMinor ? 'stay_changed' : 'not_found';
    const released = await closeTransferCheck(ctx, check, reason, ctx.staff.email, note);
    const after = check.bookingId ? await ctx.db.get(check.bookingId) : null;
    // What closing actually did to the stay, so the page reports the outcome rather than its warning.
    return { released, stayCancelled: before?.status !== 'cancelled' && after?.status === 'cancelled' };
  },
});

/**
 * Money no check posted: late, unsent, wrong-amount or extra payments for a check, or a credit with
 * no check at all. It consumes the bank reference so it is never matched to a stay, and stays on the
 * list until staff refund or honour it. The same credit again is a no-op.
 */
export const recordException = staffMutation({
  capability: 'bookings',
  args: {
    checkId: v.optional(v.id('guestTransferChecks')), creditReference: v.string(), amountMinor: v.number(), receivedAt: v.number(), note: v.string(),
  },
  handler: async (ctx, args) => {
    const check = args.checkId ? await ctx.db.get(args.checkId) : null;
    if (args.checkId && (!check || !await canUseCheck(ctx, ctx.staff, check))) throw new ConvexError('Transfer check not found.');
    if (check?.state === 'reserved' || check?.state === 'submitted') {
      transferError('check_open', 'This transfer is still open. Confirm it in the till, or close it first.');
    }
    let target: { branchId: Id<'branches'>; accountKey: string };
    if (check) target = check;
    else {
      const setup = await transferAccountForCredits(ctx);
      if (!setup) transferError('no_account', 'Save the bank account under payment settings first.');
      if (!canUseTransferCheck(ctx.staff, setup)) throw new ConvexError('Transfer check not found.');
      target = setup;
    }
    const creditKey = normalizeCreditKey(args.creditReference);
    if (!Number.isSafeInteger(args.amountMinor) || args.amountMinor < 1) transferError('invalid_amount', 'Enter the amount that arrived.');
    const note = args.note.trim();
    if (note.length < 3 || note.length > 500) transferError('invalid_note', 'Say what happened in 3–500 characters.');
    const now = Date.now();
    if (check) assertCreditTime(check, args.receivedAt, now);
    else if (!Number.isSafeInteger(args.receivedAt) || args.receivedAt > now + 5 * 60_000) transferError('invalid_credit_time', 'Enter when the money arrived; it cannot be in the future.');
    const { credit: same } = await creditUse(ctx, target.accountKey, creditKey);
    if (same && same.checkId === args.checkId && same.amountMinor === args.amountMinor) return { recorded: false, creditId: same._id };
    await assertCreditUnused(ctx, target.accountKey, creditKey);
    const creditId = await ctx.db.insert('guestTransferCredits', {
      branchId: target.branchId, accountKey: target.accountKey, creditKey, reference: args.creditReference.trim().slice(0, 100),
      amountMinor: args.amountMinor, receivedAt: args.receivedAt, ...(check ? { checkId: check._id } : {}), ...(check?.bookingId ? { bookingId: check.bookingId } : {}),
      note, recordedAt: now, recordedBy: ctx.staff.email, status: 'open',
    });
    const entry = { creditId, creditKey, amountMinor: args.amountMinor, receivedAt: args.receivedAt };
    if (check) await logCheck(ctx, check._id, ctx.staff.email, 'credit_recorded', entry, note);
    else await appendRecordHistory(ctx, { entityType: TRANSFER_CREDIT_HISTORY, entityId: creditId, actor: ctx.staff.email, kind: 'recorded', after: entry, reason: note });
    return { recorded: true, creditId };
  },
});

/** The money was refunded or honoured outside this record; the note says how. */
export const resolveException = staffMutation({
  capability: 'bookings',
  args: { creditId: v.id('guestTransferCredits'), note: v.string() },
  handler: async (ctx, args) => {
    const credit = await ctx.db.get(args.creditId);
    if (!credit || !canUseTransferCheck(ctx.staff, credit)) throw new ConvexError('Recorded money not found.');
    if (credit.status === 'resolved') return { resolved: false };
    const note = args.note.trim();
    if (note.length < 3 || note.length > 500) transferError('invalid_note', 'Say how it was resolved in 3–500 characters.');
    await ctx.db.patch(credit._id, { status: 'resolved', resolution: { note, by: ctx.staff.email, at: Date.now() } });
    await appendRecordHistory(ctx, { entityType: TRANSFER_CREDIT_HISTORY, entityId: credit._id, actor: ctx.staff.email, kind: 'resolved', after: { checkId: credit.checkId ?? null }, reason: note });
    return { resolved: true };
  },
});

// --- Clocks ---

/** Scheduled at each check's due time (reserve, then again at the frozen deadline). */
export const closeIfDue = internalMutation({
  args: { checkId: v.id('guestTransferChecks') },
  handler: async (ctx, args) => {
    await clockTransferCheck(ctx, await ctx.db.get(args.checkId), Date.now());
  },
});

const SWEEP_BATCH = 50;

/** Fallback sweep for a lost schedule (crons.ts, every 15 minutes). Bounded; continues itself. */
export const closeDueChecks = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    let closed = 0;
    let more = false;
    for (const state of ['reserved', 'submitted'] as const) {
      const due = await ctx.db.query('guestTransferChecks').withIndex('by_state_and_dueAt', q => q.eq('state', state).lte('dueAt', now)).take(SWEEP_BATCH + 1);
      more ||= due.length > SWEEP_BATCH;
      for (const check of due.slice(0, SWEEP_BATCH)) if (await clockTransferCheck(ctx, check, now)) closed += 1;
    }
    if (more) await ctx.scheduler.runAfter(0, internal.bookings.transferChecks.closeDueChecks, {});
    return { closed };
  },
});
