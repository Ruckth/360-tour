/** W1a-2 stay refund statuses and the Thai QR refund ledger: notes for staff, early refunds, refund recording/linking, the staff list's rows. */
import { ConvexError } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../auth/model';
import { assertBookingRevision } from '../../shared/bookingMoney';
import { roundMoney } from '../../shared/orderMath';
import { keepStayRefund } from '../../pos/model';
import { stayMoney } from '../../shared/stayMoney';
import { resortDateLabel, resortTodayIso } from '../../shared/time';
import { writeBooking } from '../private/money';
import { THAI_QR_STRIPE_REFUND } from '../private/stayCorrections';
import {
  closesByItself, findGatewayEvent, latestRefunds, newerRefundStatus, promptPayRefundTarget, recordGatewayEvent,
  refundKind, supersedeRefundRows, versionHold, versionHoldNote, type GatewayEvent, type HostedMethod, type StripeEventRef,
} from '../private/stripeHostedEvents';
import { recordOrphan } from './stripeSessions';
import { refuse } from '../../shared/refuse';
import { notifyStay } from '../../notifications/model';
import { noteCardProof, notePromptPayProof } from './config';

/** Stripe ids: cards use `ch_`/`re_`; local methods such as PromptPay may use `py_`/`pyr_`. */
export const CHARGE_ID = /^(ch|py)_[A-Za-z0-9]+$/;
export const REFUND_ID = /^(re|pyr)_[A-Za-z0-9]+$/;

/** Stripe retries a webhook for up to three days: an early refund row waits a week for its payment. */
const UNCLAIMED_REFUND_MS = 7 * 24 * 60 * 60_000;

/**
 * Refund statuses Stripe sent before this payment was recorded (kept without a stay) join the stay
 * now. Each refund's newest status gets what it would have had on time: waiting with a check date,
 * failed in front of staff, a Thai QR one held after a webhook version change. A Thai QR refund that
 * already succeeded reaches the ledger, and its row goes to staff if the ledger cannot count it.
 */
export async function adoptEarlyRefunds(ctx: MutationCtx, paymentIntentId: string) {
  const early = (await ctx.db.query('stayGatewayEvents').withIndex('by_paymentIntentId', q => q.eq('paymentIntentId', paymentIntentId)).take(200))
    .filter(row => row.kind.startsWith('refund_') && !row.bookingId);
  if (!early.length) return;
  const payment = await ctx.db.query('bookingPayments').withIndex('by_providerPaymentIntentId', q => q.eq('providerPaymentIntentId', paymentIntentId)).unique();
  if (!payment) return;
  const { tender } = payment;
  for (const row of early) await ctx.db.patch(row._id, { bookingId: payment.bookingId, ...(tender ? { tender } : {}) });
  const newest = new Set((await latestRefunds(ctx, paymentIntentId)).map(row => row._id));
  const adopted = early.filter(row => newest.has(row._id));
  for (const row of adopted) {
    const refund = { refundId: row.objectId, paymentIntentId, chargeId: row.chargeId, amount: row.amountMinor ?? 0, currency: row.currency ?? payment.currency.toLowerCase() };
    const facts = await refundStatusFacts(ctx, refund, row.kind, tender, undefined, row.eventCreated);
    const note = facts.note ? `${EARLY_NOTE} ${facts.note}` : EARLY_NOTE;
    const hold = await versionHold(ctx, row.apiVersion, tender, note);
    await ctx.db.patch(row._id, { ...facts, note, ...hold, ...(hold ? { nextCheckAt: undefined } : {}) });
  }
  if (tender !== 'promptpay') return; // card refunds reach the ledger from charge.refunded, which Stripe retries
  const source = adopted.filter(row => row.kind === 'refund_succeeded' && row.chargeId).sort((a, b) => b.eventCreated - a.eventCreated)[0];
  if (source?.chargeId) await reconcilePromptPayLedger(ctx, payment, source.chargeId, { eventId: source.eventId, created: source.eventCreated, type: source.type }, source._id);
}

export const EARLY_NOTE = 'Arrived before its payment was recorded.';

/** A refund Stripe has emailed the guest about waits up to 45 days; one on its way, about two weeks. */
const REFUND_WAIT_MS = { refund_requires_action: 46 * 24 * 60 * 60_000, refund_pending: 14 * 24 * 60 * 60_000 } as const;

function money(minor: number, currency: string) {
  const amount = (minor / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency.toLowerCase() === 'thb' ? `฿${amount}` : `${currency.toUpperCase()} ${amount}`;
}

/** Refunds that still stand at Stripe for the ledger's purpose: PromptPay counts succeeded only, card as Stripe does (not failed or cancelled). */
function standsAtStripe(tender: HostedMethod | undefined, kind: GatewayEvent['kind']) {
  return tender === 'promptpay' ? kind === 'refund_succeeded' : kind !== 'refund_failed' && kind !== 'refund_canceled';
}

/**
 * What the stay's ledger counts as refunded on this charge beyond the refunds that still stand at
 * Stripe, and not yet put down to another refund: money Stripe holds again (a returned or failed
 * refund) that the stay still shows as sent. `leaving` is this refund's amount when it stops standing
 * with the event being recorded.
 */
async function countedBeyondStripe(ctx: MutationCtx, refund: { refundId: string; paymentIntentId: string; chargeId?: string }, tender: HostedMethod | undefined, leaving: number) {
  if (!refund.chargeId) return 0;
  const checkpoint = await ctx.db.query('stripeRefundCharges').withIndex('by_chargeId', q => q.eq('chargeId', refund.chargeId!)).unique();
  if (!checkpoint) return 0;
  const rows = (await latestRefunds(ctx, refund.paymentIntentId)).filter(row => !row.chargeId || row.chargeId === refund.chargeId);
  const standing = rows.filter(row => standsAtStripe(tender, row.kind)).reduce((sum, row) => sum + (row.amountMinor ?? 0), 0);
  const elsewhere = rows.filter(row => row.objectId !== refund.refundId && !standsAtStripe(tender, row.kind)).reduce((sum, row) => sum + (row.countedMinor ?? 0), 0);
  return Math.max(0, checkpoint.cumulative - (standing - leaving) - elsewhere);
}

/** What staff read on a refund that is not (or no longer) on its way, so nobody refunds twice. */
function refundNote(kind: GatewayEvent['kind'], amount: number, counted: number, currency: string, tender: HostedMethod | undefined) {
  const sum = money(amount, currency);
  if (kind === 'refund_requires_action') {
    return counted > 0
      ? `The guest's bank returned Stripe's refund of ${sum}, and Stripe has emailed the guest for another bank account. The stay already counts ${money(counted, currency)} of it as refunded: do not refund again unless Stripe reports it failed.`
      : tender === 'promptpay' ? `Stripe has emailed the guest for the bank account to send this refund of ${sum} to.` : undefined;
  }
  if (kind !== 'refund_failed' && kind !== 'refund_canceled') return undefined;
  const what = kind === 'refund_failed' ? `Stripe could not send this refund of ${sum}` : `This refund of ${sum} was cancelled in Stripe`;
  if (counted <= 0) {
    return kind === 'refund_failed'
      ? `${what}; the money is back in the Stripe balance and the stay does not count it as refunded. Refund the guest another way and record that refund on the stay.`
      : `${what} and never sent; the stay does not count it as refunded. Close this once you have checked that was intended.`;
  }
  const rest = amount - counted;
  return `${what}; the money is back in the Stripe balance, but the stay already counts ${money(counted, currency)} as refunded. Send that to the guest another way, not through a new Stripe refund, and do not record another refund for it.`
    + (rest > 0 ? ` Record a refund only for the other ${money(rest, currency)}, if you send it.` : '');
}

const appendNote = (note: string | undefined, more: string) => note ? `${note} ${more}` : more;

/** A day in Thailand (UTC+7, no daylight saving), for staff notes. */
const bangkokDay = (ms: number) => resortDateLabel(resortTodayIso(ms));

/** What staff can do when Stripe refunded a Thai QR payment that the stay's refunds could not count yet. */
async function ledgerBehindNote(ctx: MutationCtx, bookingId: Id<'bookings'>, error: unknown, chargeId: string) {
  const message = error instanceof Error ? error.message : 'unknown error';
  if (message.startsWith('Link manually recorded')) {
    const unlinked = (await ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', bookingId)).take(200))
      .filter(r => r.method === 'stripe' && !r.providerEventId && (!r.providerChargeId || !r.providerRefundId));
    const named = unlinked.map(r => `${money(r.amount, r.currency)} recorded ${bangkokDay(r.effectiveAt)}`).join(', ');
    return `Stripe refunded this, but the stay has a Stripe refund typed in by hand that is not linked to its Stripe charge and refund ids (${named}). Link it on the stay's refunds; the stay counts this refund by itself when you do.`;
  }
  if (message.startsWith('Snapshot lacks the linked manual refund ID')) {
    return `Stripe refunded this, but a Stripe refund typed in by hand on this stay is linked to a refund on charge ${chargeId} that Stripe has not reported as succeeded. Thai QR refunds are never typed in by hand: check the stay's refunds against Stripe before recording anything, and ask a developer to correct the hand-entered refund.`;
  }
  if (message.startsWith('Linked manual refund differs')) {
    return `Stripe refunded this, but a Stripe refund typed in by hand on this stay is linked to a refund on charge ${chargeId} that Stripe reports with a different amount or status. A link cannot be changed here, so the stay will not count Stripe's refunds on this charge by itself. Check the stay's refunds against Stripe before recording anything, and ask a developer to correct the link.`;
  }
  return `Stripe refunded this, but the stay's refunds were not updated (${message}). Check the stay's refunds against Stripe before recording anything.`;
}

/**
 * Brings a Thai QR charge's ledger up to its target (promptPayRefundTarget), with the refunds Stripe
 * reported succeeded as the evidence a hand-entered Stripe refund linked to one of them needs. Rows
 * that waited for the ledger close once it catches up; a failure puts `rowId` in front of staff with
 * what they can do. Returns what Stripe sent (succeeded refunds only), which the trial's proof needs.
 */
export async function reconcilePromptPayLedger(ctx: MutationCtx, payment: Doc<'bookingPayments'>, chargeId: string, source: { eventId: string; created: number; type: string }, rowId?: Id<'stayGatewayEvents'>) {
  const paymentIntentId = payment.providerPaymentIntentId!;
  const succeeded = (await latestRefunds(ctx, paymentIntentId)).filter(row => row.kind === 'refund_succeeded' && (!row.chargeId || row.chargeId === chargeId));
  const sent = succeeded.reduce((sum, row) => sum + (row.amountMinor ?? 0), 0);
  try {
    await ctx.runMutation(internal.bookings.payments.stripe.recordRefund, {
      paymentIntentId, chargeId, eventId: source.eventId, eventCreated: source.created, eventType: source.type,
      amount: payment.amount, amountRefunded: await promptPayRefundTarget(ctx, paymentIntentId, chargeId), currency: payment.currency,
      refunds: succeeded.map(row => ({ id: row.objectId, amount: row.amountMinor ?? 0, currency: row.currency ?? payment.currency, status: 'succeeded' })),
    });
  } catch (error) {
    const row = rowId ? await ctx.db.get(rowId) : null;
    if (row) await ctx.db.patch(row._id, { state: 'review', ledgerBehind: true, nextCheckAt: undefined, note: appendNote(row.note, await ledgerBehindNote(ctx, payment.bookingId, error, chargeId)) });
    return { sent, counted: false };
  }
  const behind = (await ctx.db.query('stayGatewayEvents').withIndex('by_paymentIntentId', q => q.eq('paymentIntentId', paymentIntentId)).take(200)).filter(row => row.ledgerBehind);
  for (const row of behind) {
    await ctx.db.patch(row._id, { ledgerBehind: undefined, note: appendNote(row.note, "The stay's refunds have caught up."), ...(closesByItself(row) ? { state: 'done' as const } : {}) });
  }
  return { sent, counted: true };
}

/**
 * Refunds on a charge that Stripe no longer stands behind, re-read after the ledger's count rose.
 * One the ledger has not counted yet may be counted now. Once the ledger kept part of one
 * (`countedMinor`), that count stays: a Thai QR charge's target keeps it, so its note never changes.
 * A card charge's count comes from Stripe's `amount_refunded`, and Stripe does not say whether that
 * still includes a refund that failed after it was counted. Rather than guess, the row goes (back)
 * to staff with what to check, in one paragraph that later raises update.
 * Known card gap, accepted for Wave 1: a later card refund that leaves Stripe's total at or below the
 * ledger's high-water mark never gets here (recordRefund returns first), so if Stripe drops a failed
 * refund from `amount_refunded`, a smaller later refund is absorbed without a note. Whether it does
 * is the owner's test-mode check with `pm_card_refundFail`.
 */
export async function refreshRefundNotes(ctx: MutationCtx, tender: HostedMethod | undefined, paymentIntentId: string, chargeId: string, cumulative: number) {
  const rows = (await latestRefunds(ctx, paymentIntentId))
    .filter(row => (!row.chargeId || row.chargeId === chargeId) && !standsAtStripe(tender, row.kind))
    .sort((a, b) => a.eventCreated - b.eventCreated);
  for (const row of rows) {
    const amount = row.amountMinor ?? 0, currency = row.currency ?? 'thb', kept = row.countedMinor ?? 0;
    if (kept > 0) {
      if (tender !== 'promptpay') {
        const paragraph = `${CARD_TOTAL_NOTE}${money(cumulative, currency)} refunded in total on charge ${chargeId}, and does not say whether that total still includes this failed refund.`
          + ` If the charge's refunded total in Stripe leaves it out, the stay no longer counts the ${money(kept, currency)} you were told to send another way:`
          + ` record that as a refund on the stay, by the way you sent it and not as a Stripe refund.${CARD_TOTAL_END}`;
        // Replace only our own paragraph at the end; a staff note that quotes it stays whole.
        const at = row.note?.endsWith(CARD_TOTAL_END) ? row.note.lastIndexOf(CARD_TOTAL_NOTE) : -1;
        await ctx.db.patch(row._id, { state: 'review', nextCheckAt: undefined, note: at >= 0 ? `${row.note!.slice(0, at)}${paragraph}` : appendNote(row.note, paragraph) });
      }
      continue;
    }
    if (row.state === 'done') continue;
    const counted = Math.min(amount, await countedBeyondStripe(ctx, { refundId: row.objectId, paymentIntentId, chargeId }, tender, 0));
    if (counted <= 0) continue;
    const note = refundNote(row.kind, amount, counted, currency, tender);
    const held = row.apiVersionExpected ? versionHoldNote(row.apiVersion, row.apiVersionExpected) : undefined;
    await ctx.db.patch(row._id, { countedMinor: counted, note: held ? appendNote(held, note ?? '') : note });
  }
}

const CARD_TOTAL_NOTE = 'Stripe has since reported ';
const CARD_TOTAL_END = ' If the total still includes it, there is nothing to record.';

/** The state, check date, kept count and note a refund status gets (see recordRefundState). */
export async function refundStatusFacts(ctx: MutationCtx, refund: { refundId: string; paymentIntentId: string; chargeId?: string; amount: number; currency: string },
  kind: GatewayEvent['kind'], tender: HostedMethod | undefined, before: GatewayEvent | undefined, created: number) {
  // A refund Stripe no longer stands behind: how much of it the ledger already counts as sent.
  const stands = standsAtStripe(tender, kind);
  const leaving = !stands && before && standsAtStripe(tender, before.kind) ? before.amountMinor ?? 0 : 0;
  const counted = stands ? 0 : Math.min(refund.amount, await countedBeyondStripe(ctx, refund, tender, leaving));
  const waiting = kind === 'refund_requires_action' || kind === 'refund_pending';
  const note = refundNote(kind, refund.amount, counted, refund.currency, tender);
  return {
    state: waiting ? 'waiting' as const : kind === 'refund_succeeded' ? 'done' as const : 'review' as const,
    ...(waiting ? { nextCheckAt: created * 1000 + REFUND_WAIT_MS[kind] } : {}),
    ...(counted > 0 ? { countedMinor: counted } : {}), ...(note ? { note } : {}),
  };
}

export const gatewayIssue = (row: Doc<'stayGatewayEvents'>) => ({
  id: row._id, kind: row.kind, state: row.state, bookingId: row.bookingId ?? null, objectId: row.objectId, paymentIntentId: row.paymentIntentId ?? null,
  amountMinor: row.amountMinor ?? null, currency: row.currency ?? null, tender: row.tender ?? null, receivedAt: row.receivedAt,
  nextCheckAt: row.nextCheckAt ?? null, note: row.note ?? null,
  /** Money the stay already counts as refunded that Stripe holds again (the note says what to do). */
  countedInLedger: row.countedMinor ?? null,
});

/** Staff may close a row in review, or a waiting row once Stripe has had its time (see nextCheckAt). */
export const closableAt = (row: Pick<Doc<'stayGatewayEvents'>, 'state' | 'nextCheckAt'>, now: number) =>
  row.state === 'review' || (row.state === 'waiting' && row.nextCheckAt !== undefined && row.nextCheckAt <= now);

export type RecordRefundSnapshot = {
  paymentIntentId: string;
  chargeId: string;
  eventId: string;
  eventCreated: number;
  eventType?: string;
  amountRefunded: number;
  amount: number;
  currency: string;
  refunds: { id: string; amount: number; currency: string; status?: string }[];
};

export async function applyRecordRefund(ctx: MutationCtx, snapshot: RecordRefundSnapshot) {
  if (!CHARGE_ID.test(snapshot.chargeId)) throw new Error('Invalid provider refund amount or identifiers'); // invariant-only: Stripe webhook reconciliation
  const source = await ctx.db.query('bookingPayments').withIndex('by_providerPaymentIntentId', q => q.eq('providerPaymentIntentId', snapshot.paymentIntentId)).unique();
  const args = source?.tender === 'promptpay' && Number.isSafeInteger(snapshot.amountRefunded)
    ? { ...snapshot, amountRefunded: Math.min(snapshot.amountRefunded, await promptPayRefundTarget(ctx, snapshot.paymentIntentId, snapshot.chargeId)) }
    : snapshot;
  if (!args.eventId.startsWith('evt_') || !Number.isSafeInteger(args.eventCreated * 1000) || args.eventCreated <= 0 || args.eventCreated * 1000 > Date.now() + 5 * 60_000 ||
    !Number.isSafeInteger(args.amount) || args.amount <= 0 || !Number.isSafeInteger(args.amountRefunded) || args.amountRefunded < 0 || args.amountRefunded > args.amount) throw new Error('Invalid provider refund amount or identifiers'); // invariant-only: Stripe webhook reconciliation
  const booking = source ? await ctx.db.get(source.bookingId)
    : await ctx.db.query('bookings').withIndex('by_stripePaymentIntentId', q => q.eq('stripePaymentIntentId', args.paymentIntentId)).unique();
  if (!booking) { await recordOrphan(ctx, args.eventId, { paymentIntentId: args.paymentIntentId, type: 'refund', amount: args.amountRefunded, currency: args.currency }); return { orphaned: true as const }; }
  if (booking.currency.toLowerCase() !== args.currency.toLowerCase()) throw new Error('Refund currency mismatch'); // invariant-only: Stripe webhook reconciliation
  const checkpoint = await ctx.db.query('stripeRefundCharges').withIndex('by_chargeId', q => q.eq('chargeId', args.chargeId)).unique();
  if (checkpoint && (checkpoint.bookingId !== booking._id || checkpoint.amount !== args.amount || checkpoint.paymentIntentId !== args.paymentIntentId || checkpoint.currency !== args.currency.toLowerCase())) throw new Error('Charge identity mismatch'); // invariant-only: Stripe webhook reconciliation
  if (checkpoint && checkpoint.cumulative >= args.amountRefunded) return;
  if (source?.tender === 'promptpay' && args.amountRefunded === 0) return; // nothing succeeded yet
  const payments = await ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(201);
  const refunds = await ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(201);
  if (payments.length > 200 || refunds.length > 200) throw new Error('Financial entries need a complete reconciliation'); // invariant-only: Stripe webhook reconciliation
  const payment = payments.find(p => p.providerPaymentIntentId === args.paymentIntentId && p.origin === 'online' && p.status === 'recorded');
  const moneyState = stayMoney(booking);
  const providerGross = payment?.amount ?? 0;
  if (providerGross !== args.amount) throw new Error('Provider charge does not match recorded provider money'); // invariant-only: Stripe webhook reconciliation
  if (payment && !payment.providerPaymentIntentId) await ctx.db.patch(payment._id, { providerPaymentIntentId: args.paymentIntentId });
  // Never guess that a hand-entered refund is this provider refund because the amounts match.
  const manual = refunds.filter(r => r.method === 'stripe' && !r.providerEventId);
  if (manual.some(r => !r.providerChargeId || !r.providerRefundId)) throw new Error('Link manually recorded Stripe refunds to their actual charge/refund IDs before replaying this event'); // invariant-only: Stripe webhook reconciliation
  const linked = manual.filter(r => r.providerChargeId === args.chargeId);
  if (!checkpoint) for (const recorded of linked) {
    const evidence = args.refunds.find(r => r.id === recorded.providerRefundId);
    if (!evidence) throw new Error('Snapshot lacks the linked manual refund ID; reconcile using a complete later charge snapshot'); // invariant-only: Stripe webhook reconciliation
    if (!Number.isSafeInteger(evidence.amount) || evidence.amount !== recorded.amount || evidence.currency.toLowerCase() !== recorded.currency.toLowerCase() || (evidence.status && evidence.status !== 'succeeded')) throw new Error('Linked manual refund differs from actual provider refund evidence'); // invariant-only: Stripe webhook reconciliation
  }
  const linkedAmount = checkpoint ? 0 : linked.reduce((sum, r) => sum + r.amount, 0);
  const deltaMinor = args.amountRefunded - (checkpoint?.cumulative ?? 0) - linkedAmount;
  if (deltaMinor < 0) throw new Error('Provider cumulative amount is less than explicitly linked manual refunds'); // invariant-only: Stripe webhook reconciliation
  const delta = deltaMinor;

  const applied = delta;
  const linkedSourceAmount = checkpoint || !payment ? 0 : roundMoney(linked.filter(r => r.paymentId !== payment._id).reduce((sum, r) => sum + r.amount, 0));
  if (payment && roundMoney(payment.refunded + applied + linkedSourceAmount) > payment.amount) throw new Error('Provider refund exceeds remaining source payment money'); // invariant-only: Stripe webhook reconciliation
  if (applied > moneyState.net) throw new Error('Provider refund exceeds remaining recorded money'); // invariant-only: Stripe webhook reconciliation
  const effectiveAt = args.eventCreated * 1000;
  const refundId = delta > 0 ? await ctx.db.insert('bookingRefunds', {
    bookingId: booking._id, amount: delta, currency: booking.currency, method: 'stripe',
    reason: `Refund confirmed by Stripe ${args.eventType ?? 'charge.refunded'}`,
    context: booking.status === 'cancelled' ? 'cancellation' : 'credit', ...(payment ? { paymentId: payment._id } : {}),
    providerChargeId: args.chargeId, providerEventId: args.eventId, providerCumulative: args.amountRefunded,
    effectiveAt, recordedAt: Date.now(), recordedBy: 'system:stripe', idempotencyKey: `stripe:${args.chargeId}:${args.amountRefunded}`,
    netBefore: moneyState.net, netAfter: roundMoney(moneyState.net - applied)
  }) : null;
  if (payment && (applied || linkedSourceAmount)) {
    const refunded = roundMoney(payment.refunded + applied + linkedSourceAmount);
    const refund = payment.rangeRefund;
    const rangeRefund = refund && refunded >= refund.refundedBefore + refund.amount ? { ...refund, status: 'succeeded' as const } : refund;
    await ctx.db.patch(payment._id, { refunded, rangeRefund });
    if (booking.status === 'cancelled' && (booking.cancelledBy === 'system:expiry' || booking.cancelledBy === 'system:stripe') && !booking.cancellationEmailQueuedAt && rangeRefund?.status === 'succeeded') {
      const told = await notifyStay(ctx, booking._id, 'cancelled');
      if (told || booking.guestEmail) await ctx.db.patch(booking._id, { cancellationEmailQueuedAt: Date.now() });
      if (!told && booking.guestEmail) await ctx.scheduler.runAfter(0, internal.bookings.emails.sendCancellation, { bookingId: booking._id });
    }
  }
  const netAfter = roundMoney(moneyState.net - applied);
  // A cancelled stay with nothing left becomes refunded. A live stay keeps an ordinary money state
  // (as reopen and payment reversal do: paid while money is held, otherwise pending), so it stays
  // editable and can still collect any unwaived balance, such as a later extension.
  const emptied = netAfter === 0 && moneyState.gross > 0;
  const statusPatch = !emptied ? {}
    : booking.status === 'cancelled' ? { paymentStatus: 'refunded' as const, refundedAt: booking.refundedAt ?? effectiveAt }
    : booking.paymentStatus === 'paid' ? { paymentStatus: 'pending' as const } : {};
  await writeBooking(ctx, booking, {
    amountRefunded: roundMoney(moneyState.refunded + applied),
    providerRefundWaived: roundMoney((booking.providerRefundWaived ?? 0) + delta + linkedAmount),
    ...statusPatch
  }, { actor: 'system:stripe', kind: 'provider_refund', effectiveAt, details: { chargeId: args.chargeId, eventId: args.eventId, cumulativeMinor: args.amountRefunded, amount: delta, applied } },
  { providerRefund: true, ...(payment?.rangeRefund?.quiet && payment.rangeRefund.status !== 'succeeded' ? { tell: false } : {}) });
  const state = { bookingId: booking._id, chargeId: args.chargeId, paymentIntentId: args.paymentIntentId, amount: args.amount, currency: args.currency.toLowerCase(), cumulative: args.amountRefunded, eventId: args.eventId };
  if (checkpoint) await ctx.db.patch(checkpoint._id, state);
  else await ctx.db.insert('stripeRefundCharges', state);
  // W1a-2: a failed or returned refund this count now covers tells staff so (Stripe sends events in any order).
  await refreshRefundNotes(ctx, source?.tender, args.paymentIntentId, args.chargeId, args.amountRefunded);
  if (refundId) await keepStayRefund(ctx, refundId);
  // The owner's card trial: its full refund arriving completes the proof they confirm in Settings.
  if (payment && source?.tender !== 'promptpay' && args.amountRefunded === args.amount) {
    await noteCardProof(ctx, { guestEmail: booking.guestEmailNormalized, paymentIntentId: args.paymentIntentId, amountMinor: args.amount });
  }
}

export async function applyRecordRefundState(
  ctx: MutationCtx,
  { event, ...refund }: { event: StripeEventRef; refundId: string; paymentIntentId: string; chargeId?: string; amount: number; currency: string; status: string },
): Promise<boolean> {
  if (await findGatewayEvent(ctx, event.eventId)) return true;
  const kind = refundKind(refund.status);
  const valid = REFUND_ID.test(refund.refundId) && (refund.chargeId === undefined || CHARGE_ID.test(refund.chargeId)) && Number.isSafeInteger(refund.amount) && refund.amount > 0;
  const currency = refund.currency.toLowerCase();
  const payment = await ctx.db.query('bookingPayments').withIndex('by_providerPaymentIntentId', q => q.eq('providerPaymentIntentId', refund.paymentIntentId)).unique();
  if (!payment) {
    // Possibly a stay payment Stripe's capture event has not reached us for yet: keep the status
    // without a stay, so the capture picks it up (a Thai QR refund's ledger count comes from these rows).
    if (kind && valid) {
      const id = await recordGatewayEvent(ctx, event, {
        kind, objectId: refund.refundId, paymentIntentId: refund.paymentIntentId, amountMinor: refund.amount, currency, state: 'done',
        ...(refund.chargeId ? { chargeId: refund.chargeId } : {}), note: `${EARLY_NOTE} It joins the stay when the payment does.`,
      });
      await ctx.scheduler.runAfter(UNCLAIMED_REFUND_MS, internal.bookings.payments.stripe.dropUnclaimedRefund, { id });
    }
    return false;
  }
  if (!kind) return true; // a status Stripe added later: charge.refunded still carries the money
  if (!valid) throw new Error('Invalid provider refund'); // invariant-only: Stripe webhook reconciliation
  const before = (await latestRefunds(ctx, refund.paymentIntentId)).find(row => row.objectId === refund.refundId);
  const current = !before || newerRefundStatus({ kind, eventCreated: event.created }, before);
  // Events can arrive out of order: only the newest status of a refund stays open for staff.
  if (!current) {
    await recordGatewayEvent(ctx, event, {
      kind, objectId: refund.refundId, bookingId: payment.bookingId, paymentIntentId: refund.paymentIntentId, amountMinor: refund.amount, currency,
      ...(refund.chargeId ? { chargeId: refund.chargeId } : {}), ...(payment.tender ? { tender: payment.tender } : {}), state: 'done', note: 'Older than a status already recorded.',
    });
    return true;
  }
  const facts = await refundStatusFacts(ctx, { ...refund, currency }, kind, payment.tender, before, event.created);
  const rowId = await recordGatewayEvent(ctx, event, {
    kind, objectId: refund.refundId, bookingId: payment.bookingId, paymentIntentId: refund.paymentIntentId, amountMinor: refund.amount, currency,
    ...(refund.chargeId ? { chargeId: refund.chargeId } : {}), ...(payment.tender ? { tender: payment.tender } : {}), ...facts,
  });
  await supersedeRefundRows(ctx, refund.refundId, rowId);
  if (kind !== 'refund_succeeded' || payment.tender !== 'promptpay' || !refund.chargeId) return true;
  const { sent } = await reconcilePromptPayLedger(ctx, payment, refund.chargeId, event, rowId);
  // The owner's Thai QR trial: its full refund arriving completes the proof they confirm in Settings.
  // The proof keeps the webhook version the trial payment's own events came with.
  const booking = await ctx.db.get(payment.bookingId);
  const captured = (await ctx.db.query('stayGatewayEvents').withIndex('by_paymentIntentId', q => q.eq('paymentIntentId', refund.paymentIntentId)).take(50))
    .find(row => row.kind === 'captured');
  await notePromptPayProof(ctx, {
    guestEmail: booking?.guestEmailNormalized, paymentIntentId: refund.paymentIntentId, paidMinor: payment.amount, refundedMinor: sent,
    apiVersion: captured?.apiVersion && captured.apiVersion === event.apiVersion ? captured.apiVersion : undefined,
  });
  return true;
}

export async function applyLinkRecordedStripeRefund(
  ctx: MutationCtx,
  adminEmail: string,
  args: { bookingId: Id<'bookings'>; refundId: Id<'bookingRefunds'>; expectedRevision: number; chargeId: string; providerRefundId: string },
) {
  const booking = await ctx.db.get(args.bookingId);
  if (!booking) refuse('not_found', 'Booking not found');
  const refund = await ctx.db.get(args.refundId);
  if (!refund || refund.bookingId !== booking._id || refund.method !== 'stripe' || refund.providerEventId) refuse('refused', 'Choose a manually recorded Stripe refund');
  if (!CHARGE_ID.test(args.chargeId) || !REFUND_ID.test(args.providerRefundId)) refuse('refused', 'Use actual Stripe charge and refund identifiers');
  // W1a-2: a Thai QR refund reaches the stay from Stripe's refund events, so no hand entry stands for one.
  const promptPayRefund = (await ctx.db.query('stayGatewayEvents').withIndex('by_objectId', q => q.eq('objectId', args.providerRefundId)).first())?.tender === 'promptpay';
  if (args.chargeId.startsWith('py_') || args.providerRefundId.startsWith('pyr_') || promptPayRefund) throw new ConvexError(THAI_QR_STRIPE_REFUND);
  if (refund.providerChargeId === args.chargeId && refund.providerRefundId === args.providerRefundId) return;
  assertBookingRevision(booking, args.expectedRevision);
  if (refund.providerRefundId) refuse('refused', 'This refund is already linked');
  if (refund.orderId) refuse('refused', 'This refund came from the till, so it can’t be linked here. Open its receipt.');
  if (refund.paymentId) {
    const payment = await ctx.db.get(refund.paymentId);
    if (!payment || payment.origin !== 'online') refuse('refused', 'This refund references a manual or POS payment, not a provider payment');
  }
  if (await ctx.db.query('stripeRefundCharges').withIndex('by_chargeId', q => q.eq('chargeId', args.chargeId)).first()) refuse('refused', 'This charge was already reconciled; ask support to reconcile its manual entries');
  const duplicates = await ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(201);
  const duplicateId = await ctx.db.query('bookingRefunds').withIndex('by_providerRefundId', q => q.eq('providerRefundId', args.providerRefundId)).first();
  if (duplicates.length > 200 || duplicateId) refuse('refused', 'Refund identifier already linked or full review required');
  await ctx.db.patch(refund._id, { providerChargeId: args.chargeId, providerRefundId: args.providerRefundId });
  await writeBooking(ctx, booking, {}, { actor: adminEmail, kind: 'stripe_refund_linked', details: { refundId: refund._id, chargeId: args.chargeId, providerRefundId: args.providerRefundId } });
  // W1a-2: a hand-entered Stripe refund from before the stay's Thai QR payment (another charge) holds
  // back every Thai QR refund on the stay until linked. Each Thai QR charge with a refund Stripe
  // reported succeeded counts now.
  const payments = await ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(200);
  for (const payment of payments) {
    if (payment.tender !== 'promptpay' || !payment.providerPaymentIntentId) continue;
    const newest = new Map<string, GatewayEvent>();
    for (const row of await latestRefunds(ctx, payment.providerPaymentIntentId)) {
      if (row.kind !== 'refund_succeeded' || !row.chargeId) continue;
      const seen = newest.get(row.chargeId);
      if (!seen || row.eventCreated > seen.eventCreated) newest.set(row.chargeId, row);
    }
    for (const [chargeId, source] of newest) await reconcilePromptPayLedger(ctx, payment, chargeId, { eventId: source.eventId, created: source.eventCreated, type: source.type });
  }
}
