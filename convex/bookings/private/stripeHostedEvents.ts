import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readGuestPayments } from '../../settings/model';
import type { GatewayTender } from '../../shared/financeValidators';
import { MESSAGE_LANGUAGES, type MessageLanguage } from '../../shared/guestProfileOptions';
import { ownHoldUntil } from '../../shared/stayHold';
import { checkoutBalance, isPayable } from './stays';
import { checkPromptPayEventVersion, guestStripeKey, promptPayReadiness } from '../payments/config';

/**
 * W1a-2: Thai QR (PromptPay) and card on Stripe's own hosted page, for stays. Plain helpers for
 * bookings/payments/stripe.ts (sessions and webhooks) and bookings/transferChecks.ts (what the pay
 * page offers). Three clocks stay apart: our date hold, the Stripe session (30 min–24 h from its
 * creation) and the QR inside it, whose lifetime Stripe does not document.
 */

export type HostedMethod = GatewayTender;

/** Stripe PromptPay: ฿10 to ฿999,999.99 for a Thai account. The payer's bank app may allow less. */
export const PROMPTPAY_MIN_MINOR = 1_000;
export const PROMPTPAY_MAX_MINOR = 99_999_999;
/** Stripe needs a session to live at least 30 minutes; keep two more for the request's trip. */
const MIN_SESSION_MS = 32 * 60_000;
/** Our card sessions have always lasted one hour. */
export const HOSTED_SESSION_MS = 60 * 60_000;
/** A completed-but-unpaid session keeps the stay this long: Stripe retries webhooks for three days. */
export const PROCESSING_CLAIM_MS = 72 * 60 * 60_000;

/** Stripe's Checkout locales for the site's 11 languages. Stripe has no Hindi page, so English. */
const STRIPE_LOCALES: Record<MessageLanguage, string> = {
  en: 'en', th: 'th', 'zh-CN': 'zh', ja: 'ja', ko: 'ko', ru: 'ru', de: 'de', fr: 'fr', es: 'es', it: 'it', hi: 'en',
};
export function stripeLocale(locale: MessageLanguage) {
  return STRIPE_LOCALES[locale];
}

/** The page language the guest asked for, else the one they booked in, else English. */
export function checkoutLocale(requested: string | undefined, booking: Doc<'bookings'>): MessageLanguage {
  return MESSAGE_LANGUAGES.find(language => language === requested) ?? booking.guestLocale ?? 'en';
}

/** A site link in the guest's language (English has no prefix, like the site's own links). */
export function localizedUrl(siteUrl: string, locale: MessageLanguage | undefined, path: string) {
  return new URL(!locale || locale === 'en' ? path : `/${locale}${path}`, siteUrl);
}

/** Our reference for a checkout attempt, sent to Stripe as metadata and kept on gateway events. */
export function attemptKeyOf(bookingId: Id<'bookings'> | string, attempt: number) {
  return `${bookingId}:${attempt}`;
}

/** The stay's own date hold, without the extension an open card session gives it. */
function baseHoldEnd(booking: Doc<'bookings'>) {
  return booking.unpaidHoldExpiresAt ?? booking.createdAt + 24 * 60 * 60_000;
}

/** An unpaid guest stay's QR session ends with its date hold: a QR never extends the hold. Once a deposit is paid there is no hold to end. */
function holdBound(booking: Doc<'bookings'>) {
  return ownHoldUntil(booking) === null ? null : baseHoldEnd(booking);
}

/** When a new hosted session for this method should expire. Card keeps its one-hour session. */
export function hostedSessionExpiry(booking: Doc<'bookings'>, method: HostedMethod, now: number) {
  const hour = now + HOSTED_SESSION_MS;
  const bound = method === 'promptpay' ? holdBound(booking) : null;
  return Math.floor((bound === null ? hour : Math.min(hour, bound)) / 1000) * 1000;
}

export type PromptPayBlocker = 'off' | 'currency' | 'ranged' | 'not_payable' | 'amount' | 'hold_short' | 'processing';

/**
 * Why Thai QR is not offered on this stay now, or null. The owner's switch and the account's proof
 * come first (a trial offers it only on the owner's own stay); then the PromptPay limits and our hold.
 * Card checkout, open transfer checks and desk claims are checked where checkout starts.
 */
export async function promptPayBlocker(ctx: QueryCtx, booking: Doc<'bookings'>, now: number): Promise<PromptPayBlocker | null> {
  const settings = await readGuestPayments(ctx);
  const readiness = promptPayReadiness(settings, await guestStripeKey());
  if (readiness === 'needs_stripe' || readiness === 'off') return 'off';
  if (readiness === 'trial' && (!booking.guestEmailNormalized || booking.guestEmailNormalized !== settings.stripePromptPayTrialEmail)) return 'off';
  if (booking.currency !== 'THB') return 'currency';
  if (booking.rangeOffer) return 'ranged';
  if (!isPayable(booking)) return 'not_payable';
  const due = checkoutBalance(booking);
  if (!Number.isSafeInteger(due) || due < PROMPTPAY_MIN_MINOR || due > PROMPTPAY_MAX_MINOR) return 'amount';
  if (booking.stripeCheckoutProcessingAt) return 'processing';
  const bound = holdBound(booking);
  if (bound !== null && bound - now < MIN_SESSION_MS) return 'hold_short';
  return null;
}

// ── Gateway events ─────────────────────────────────────────────────────────────────────────────

export type GatewayEvent = Doc<'stayGatewayEvents'>;
export type StripeEventRef = { eventId: string; type: string; created: number; apiVersion?: string };
type EventFacts = Omit<GatewayEvent, '_id' | '_creationTime' | 'provider' | 'eventId' | 'type' | 'eventCreated' | 'receivedAt' | 'apiVersion'>;

export async function findGatewayEvent(ctx: QueryCtx, eventId: string) {
  return await ctx.db.query('stayGatewayEvents').withIndex('by_provider_and_eventId', q => q.eq('provider', 'stripe').eq('eventId', eventId)).unique();
}

/** Why a Thai QR event at an unproven webhook version waits for staff. */
export function versionHoldNote(seen: string | undefined, proven: string) {
  return `Stripe sent this with webhook API version ${seen ?? 'unknown'}, but Thai QR was proven with ${proven}. Check it in Stripe, then mark it done. Thai QR is back in test until the owner repeats the test payment.`;
}

/**
 * With Thai QR on, any stay event at a webhook version other than the proven one puts Thai QR back
 * in trial; a Thai QR event also goes to staff, since its payload may not read the way the proof
 * did. Card events read the same fields at any version and carry on. Returns the hold, or null.
 */
export async function versionHold(ctx: MutationCtx, apiVersion: string | undefined, tender: HostedMethod | undefined, note: string | undefined) {
  const proven = await checkPromptPayEventVersion(ctx, apiVersion);
  if (proven === null || tender !== 'promptpay') return null;
  return { state: 'review' as const, apiVersionExpected: proven, note: `${versionHoldNote(apiVersion, proven)}${note ? ` ${note}` : ''}` };
}

/** Stores one signed event once (a redelivery finds the first row and replays its result). Money is always handled. */
export async function recordGatewayEvent(ctx: MutationCtx, event: StripeEventRef, facts: EventFacts) {
  const hold = await versionHold(ctx, event.apiVersion, facts.tender, facts.note);
  const row: EventFacts = { ...facts, ...hold };
  if (hold) delete row.nextCheckAt;
  return await ctx.db.insert('stayGatewayEvents', {
    provider: 'stripe', eventId: event.eventId, type: event.type, eventCreated: event.created, receivedAt: Date.now(),
    ...(event.apiVersion ? { apiVersion: event.apiVersion } : {}), ...row,
  });
}

/** Rows held for a webhook version change close only by staff. */
export function closesByItself(row: GatewayEvent) {
  return row.apiVersionExpected === undefined;
}

/** Within one second, a final refund status outranks `pending`, which outranks `requires_action`. */
const REFUND_RANK: Partial<Record<GatewayEvent['kind'], number>> = {
  refund_requires_action: 1, refund_pending: 2, refund_succeeded: 3, refund_failed: 3, refund_canceled: 3,
};

/** Whether status `a` is at least as new as `b` in Stripe's order (a later arrival wins a full tie). */
export function newerRefundStatus(a: Pick<GatewayEvent, 'kind' | 'eventCreated'>, b: Pick<GatewayEvent, 'kind' | 'eventCreated'>) {
  if (a.eventCreated !== b.eventCreated) return a.eventCreated > b.eventCreated;
  return (REFUND_RANK[a.kind] ?? 0) >= (REFUND_RANK[b.kind] ?? 0);
}

/** The newest status of each refund on a payment, in Stripe's event order. Rows are read in arrival order. */
export async function latestRefunds(ctx: QueryCtx, paymentIntentId: string) {
  const rows = await ctx.db.query('stayGatewayEvents').withIndex('by_paymentIntentId', q => q.eq('paymentIntentId', paymentIntentId)).take(200);
  const latest = new Map<string, GatewayEvent>();
  for (const row of rows) {
    if (!row.kind.startsWith('refund_')) continue;
    const seen = latest.get(row.objectId);
    if (!seen || newerRefundStatus(row, seen)) latest.set(row.objectId, row);
  }
  return [...latest.values()];
}

/**
 * What a PromptPay charge's ledger should count as refunded: the refunds Stripe reports succeeded
 * (one still waiting for the guest's bank account has not left), plus what the ledger already kept
 * for a refund that came back or failed after it counted (`countedMinor`; staff send that money
 * another way). Without the kept part, the next refund on the charge would absorb it.
 */
export async function promptPayRefundTarget(ctx: QueryCtx, paymentIntentId: string, chargeId: string) {
  return (await latestRefunds(ctx, paymentIntentId))
    .filter(row => !row.chargeId || row.chargeId === chargeId)
    .reduce((sum, row) => sum + (row.kind === 'refund_succeeded' ? row.amountMinor ?? 0 : row.countedMinor ?? 0), 0);
}

/** Older rows of the same refund no longer need staff once a newer status arrived. */
export async function supersedeRefundRows(ctx: MutationCtx, refundId: string, keep: Id<'stayGatewayEvents'>) {
  const rows = await ctx.db.query('stayGatewayEvents').withIndex('by_objectId', q => q.eq('objectId', refundId)).take(50);
  for (const row of rows) if (row._id !== keep && row.state !== 'done' && closesByItself(row)) await ctx.db.patch(row._id, { state: 'done', nextCheckAt: undefined });
}

export function refundKind(status: string | undefined): GatewayEvent['kind'] | null {
  switch (status) {
    case 'requires_action': return 'refund_requires_action';
    case 'pending': return 'refund_pending';
    case 'succeeded': return 'refund_succeeded';
    case 'failed': return 'refund_failed';
    case 'canceled': return 'refund_canceled';
    default: return null;
  }
}
