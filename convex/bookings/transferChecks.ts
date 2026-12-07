import { ConvexError, v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { internalMutation, publicMutation, publicQuery, staffMutation, staffQuery, type QueryCtx } from '../auth/model';
import { assertDeskStayReleased } from '../pos/model';
import { readGuestPayments } from '../settings/model';
import { bookingRevision } from '../shared/bookingMoney';
import { bookingHoldExpiresAt } from '../shared/siteSettings';
import { formatReceiptNumber } from '../shared/orderMath';
import { acceptedTermsSnapshot, recordFirstTermsAcceptance, stayPolicyText } from './private/bookingTerms';
import { checkoutBalance } from './private/stays';
import {
  accountKeyOf, activeCheck, assertCreditTime, assertCreditUnused, canUseTransferCheck, closeTransferCheck, CONFIRMED_STAY_CLAIM_MS,
  guestCheckView, logCheck, MAX_CHECKS_PER_STAY, newTransferReference, normalizeCreditKey, scheduleClose, stayChecks,
  stayTransferBlocker, transferError, transferSetup, transferSubject, transferTillReady, type TransferCheck,
} from './private/transferCheck';
import { transferCheckState, transferCloseReason } from './transferTables';
import { acceptedTermsInput } from './validators';

/**
 * W1a guest bank transfer for a stay. The guest sees our account and QR with the exact amount, pays
 * in their banking app and taps "I've sent it"; staff then find the credit and confirm it in the till
 * (pos/commands/settleOrder settleTransferCheck), which issues the receipt. Three clocks stay apart:
 * the date hold (send before it ends), the check window frozen at "I've sent it", and the QR, which
 * never expires. While a check is open it holds the stay: no edit, cancel, card or desk payment.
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
});

const blocker = v.union(
  v.literal('off'), v.literal('till_mode'), v.literal('currency'), v.literal('not_payable'), v.literal('ranged'), v.literal('no_hold'),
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

/** Another stay of the same guest already has a transfer waiting for staff. */
async function otherWaiting(ctx: QueryCtx, subjectHash: string, bookingId: Id<'bookings'>) {
  const rows = await ctx.db.query('guestTransferChecks').withIndex('by_subjectHash_and_state', q => q.eq('subjectHash', subjectHash).eq('state', 'submitted')).take(2);
  return rows.some(row => row.bookingId !== bookingId);
}

const ANOTHER_WAITING = 'We are still checking another bank transfer from you. Pay this stay by card, or wait until that check finishes.';

/** What the pay page may offer, and the open or last transfer check. Bank details only for the link holder. */
export const stayPayOptions = publicQuery({
  reason: 'Booking access-token capability; returns only this stay’s transfer state and the account it was told to pay.',
  args: { bookingId: v.id('bookings'), accessToken: v.string() },
  returns: v.object({
    transfer: v.object({ offered: v.boolean(), blocker: v.union(blocker, v.null()), check: v.union(guestCheck, v.null()) }),
    guestLocale: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const booking = guestBooking(await ctx.db.get(args.bookingId), args.accessToken);
    const latest = await latestGuestCheck(ctx, booking);
    const setup = await transferSetup(ctx);
    const reason = 'blocker' in setup ? setup.blocker : stayTransferBlocker(booking, Date.now());
    return {
      transfer: { offered: reason === null, blocker: reason, check: latest ? await guestCheckView(ctx, latest) : null },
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
    if ('blocker' in setup) transferError('transfer_off', 'Bank transfer is not available for this stay. Pay by card or contact the resort.');
    const now = Date.now();
    const blocked = stayTransferBlocker(booking, now);
    if (blocked) transferError(blocked, blocked === 'card_open'
      ? 'A card payment is open for this stay. Finish it, or wait for it to expire.'
      : 'Bank transfer is not available for this stay. Pay by card or contact the resort.');
    await assertDeskStayReleased(ctx, booking);
    const checks = await stayChecks(ctx, booking._id);
    if (checks.length >= MAX_CHECKS_PER_STAY) transferError('too_many', 'Contact the resort to pay this stay by bank transfer.');
    const subjectHash = await transferSubject(booking);
    if (await otherWaiting(ctx, subjectHash, booking._id)) transferError('another_waiting', ANOTHER_WAITING);
    if (args.acceptedTerms && !booking.termsAcceptance) {
      await recordFirstTermsAcceptance(ctx, booking, await acceptedTermsSnapshot(ctx, args.acceptedTerms, 'payment_link', stayPolicyText(booking)));
      booking = (await ctx.db.get(booking._id))!;
    }
    // A pending stay keeps its date hold; a confirmed stay with a balance is claimed briefly.
    const dueAt = booking.status === 'pending' ? bookingHoldExpiresAt(booking) : now + CONFIRMED_STAY_CLAIM_MS;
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

/** "I've sent it": starts the staff check window once. Repeated taps never extend it. */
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
    if (await otherWaiting(ctx, check.subjectHash, booking._id)) transferError('another_waiting', ANOTHER_WAITING);
    // Turning the switch off stops new transfers only; a guest who already paid still gets checked.
    const deadlineAt = now + (await readGuestPayments(ctx)).transferCheckHours * 3_600_000;
    await ctx.db.patch(check._id, { state: 'submitted', submittedAt: now, deadlineAt, dueAt: deadlineAt });
    await scheduleClose(ctx, { _id: check._id, dueAt: deadlineAt });
    await logCheck(ctx, check._id, 'system:guest', 'submitted', { bookingId: booking._id, deadlineAt });
    return await guestCheckView(ctx, (await ctx.db.get(check._id))!);
  },
});

// --- Staff ---

async function staffRow(ctx: QueryCtx, check: TransferCheck) {
  const booking = await ctx.db.get(check.bookingId);
  const property = booking ? await ctx.db.get(booking.propertyId) : null;
  const order = check.orderId ? await ctx.db.get(check.orderId) : null;
  return {
    checkId: check._id,
    bookingId: check.bookingId,
    reference: check.reference,
    state: check.state,
    amountMinor: check.amountMinor,
    currency: check.currency,
    bank: `${check.account.bankName} · ${check.account.accountNumber}`,
    guestName: booking?.guestName ?? 'Deleted stay',
    propertyName: property?.name ?? null,
    checkIn: booking?.checkIn ?? null,
    checkOut: booking?.checkOut ?? null,
    /** The revision "Money found" must send back; a changed stay is refused. */
    bookingRevision: booking ? bookingRevision(booking) : null,
    stayStillHeld: booking?.activeTransferCheckId === check._id,
    createdAt: check.createdAt,
    submittedAt: check.submittedAt ?? null,
    deadlineAt: check.deadlineAt ?? null,
    dueAt: check.dueAt,
    closedAt: check.closedAt ?? null,
    closeReason: check.closeReason ?? null,
    credit: check.credit ?? null,
    /** Read from the settled till order, never from the booking. */
    receiptNumber: order?.status === 'paid' && order.receiptNumber !== undefined ? formatReceiptNumber(order.receiptNumber) : null,
    exceptionStatus: check.exceptionStatus ?? null,
    exceptionResolution: check.exceptionResolution ?? null,
  };
}

const QUEUE_LIMIT = 100;

/**
 * The till's transfer list: sent transfers to check (deadline soonest first), unsent ones, recent
 * outcomes and money found for closed checks. Only checks for branches this staff member serves.
 */
export const queue = staffQuery({
  capability: 'checkout',
  args: {},
  handler: async (ctx) => {
    const byState = async (state: TransferCheck['state'], order: 'asc' | 'desc', limit: number) => {
      const rows = await ctx.db.query('guestTransferChecks').withIndex('by_state_and_dueAt', q => q.eq('state', state)).order(order).take(limit);
      return rows.filter(row => canUseTransferCheck(ctx.staff, row));
    };
    const [waiting, notSent, confirmed, closed] = await Promise.all([
      byState('submitted', 'asc', QUEUE_LIMIT), byState('reserved', 'asc', QUEUE_LIMIT), byState('confirmed', 'desc', 25), byState('closed', 'desc', 25),
    ]);
    const exceptions = (await ctx.db.query('guestTransferChecks').withIndex('by_exceptionStatus_and_closedAt', q => q.eq('exceptionStatus', 'open')).order('asc').take(QUEUE_LIMIT))
      .filter(row => canUseTransferCheck(ctx.staff, row));
    const rows = (list: TransferCheck[]) => Promise.all(list.map(check => staffRow(ctx, check)));
    const recent = [...confirmed, ...closed].sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0)).slice(0, 25);
    return {
      waiting: await rows(waiting),
      notSent: await rows(notSent),
      recent: await rows(recent),
      exceptions: await rows(exceptions),
      tillReady: await transferTillReady(ctx),
    };
  },
});

/** "Not found": staff could not find the money, or end an unsent check. Closes once; repeats do nothing. */
export const release = staffMutation({
  capability: 'checkout',
  args: { checkId: v.id('guestTransferChecks'), note: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const check = await ctx.db.get(args.checkId);
    if (!check || !canUseTransferCheck(ctx.staff, check)) throw new ConvexError('Transfer check not found.');
    const note = args.note?.trim().slice(0, 500) || undefined;
    const released = await closeTransferCheck(ctx, check, check.state === 'reserved' ? 'not_sent' : 'not_found', ctx.staff.email, note);
    return { released };
  },
});

/**
 * Money that arrived for a closed check (late, unsent, wrong amount): consume the bank credit so it is
 * never matched twice, and keep it open on the exception list until staff refund or honour it.
 */
export const recordException = staffMutation({
  capability: 'bookings',
  args: { checkId: v.id('guestTransferChecks'), creditReference: v.string(), amountMinor: v.number(), receivedAt: v.number(), note: v.string() },
  handler: async (ctx, args) => {
    const check = await ctx.db.get(args.checkId);
    if (!check || !canUseTransferCheck(ctx.staff, check)) throw new ConvexError('Transfer check not found.');
    if (check.state !== 'closed') transferError('check_open', 'Close this check first. An open check is confirmed in the till.');
    const creditKey = normalizeCreditKey(args.creditReference);
    if (check.creditKey) {
      if (check.creditKey === creditKey) return { recorded: false };
      transferError('credit_recorded', 'Another bank credit is already recorded on this check.');
    }
    if (!Number.isSafeInteger(args.amountMinor) || args.amountMinor < 1) transferError('invalid_amount', 'Enter the amount that arrived.');
    const note = args.note.trim();
    if (note.length < 3 || note.length > 500) transferError('invalid_note', 'Say what happened in 3–500 characters.');
    const now = Date.now();
    assertCreditTime(check, args.receivedAt, now);
    await assertCreditUnused(ctx, check.accountKey, creditKey);
    await ctx.db.patch(check._id, {
      creditKey, exceptionStatus: 'open',
      credit: { reference: args.creditReference.trim().slice(0, 100), amountMinor: args.amountMinor, receivedAt: args.receivedAt, recordedAt: now, recordedBy: ctx.staff.email, note },
    });
    await logCheck(ctx, check._id, ctx.staff.email, 'exception_recorded', { creditKey, amountMinor: args.amountMinor, receivedAt: args.receivedAt }, note);
    return { recorded: true };
  },
});

/** The exception was refunded or honoured outside this record; the note says how. */
export const resolveException = staffMutation({
  capability: 'bookings',
  args: { checkId: v.id('guestTransferChecks'), note: v.string() },
  handler: async (ctx, args) => {
    const check = await ctx.db.get(args.checkId);
    if (!check || !canUseTransferCheck(ctx.staff, check)) throw new ConvexError('Transfer check not found.');
    if (check.exceptionStatus === 'resolved') return { resolved: false };
    if (check.exceptionStatus !== 'open') transferError('no_exception', 'This check has no money to resolve.');
    const note = args.note.trim();
    if (note.length < 3 || note.length > 500) transferError('invalid_note', 'Say how it was resolved in 3–500 characters.');
    await ctx.db.patch(check._id, { exceptionStatus: 'resolved', exceptionResolution: { note, by: ctx.staff.email, at: Date.now() } });
    await logCheck(ctx, check._id, ctx.staff.email, 'exception_resolved', {}, note);
    return { resolved: true };
  },
});

// --- Clocks ---

async function closeWhenDue(ctx: Parameters<typeof closeTransferCheck>[0], check: TransferCheck | null, now: number) {
  if (!check || (check.state !== 'reserved' && check.state !== 'submitted') || check.dueAt > now) return false;
  return await closeTransferCheck(ctx, check, check.state === 'reserved' ? 'not_sent' : 'deadline', 'system:transfer-clock');
}

/** Scheduled at each check's due time (reserve, then again at the frozen deadline). */
export const closeIfDue = internalMutation({
  args: { checkId: v.id('guestTransferChecks') },
  handler: async (ctx, args) => {
    await closeWhenDue(ctx, await ctx.db.get(args.checkId), Date.now());
  },
});

const SWEEP_BATCH = 50;

/** Fallback sweep for a lost schedule (its cron is wired in WIRE-1). Bounded; continues itself. */
export const closeDueChecks = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    let closed = 0;
    let more = false;
    for (const state of ['reserved', 'submitted'] as const) {
      const due = await ctx.db.query('guestTransferChecks').withIndex('by_state_and_dueAt', q => q.eq('state', state).lte('dueAt', now)).take(SWEEP_BATCH + 1);
      more ||= due.length > SWEEP_BATCH;
      for (const check of due.slice(0, SWEEP_BATCH)) if (await closeWhenDue(ctx, check, now)) closed += 1;
    }
    if (more) await ctx.scheduler.runAfter(0, internal.bookings.transferChecks.closeDueChecks, {});
    return { closed };
  },
});
