/** W1a-2 stay refund statuses and the Thai QR refund ledger: notes for staff, early refunds, the staff list's rows. */
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../auth/model';
import { closesByItself, latestRefunds, promptPayRefundTarget, versionHold, versionHoldNote, type GatewayEvent, type HostedMethod } from '../private/stripeHostedEvents';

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
const bangkokDay = (ms: number) => new Date(ms + 7 * 60 * 60_000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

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
