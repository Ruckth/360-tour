import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { appendRecordHistory } from '../../audit/model';
import { getSiteSettingsRow, readGuestPayments, resolveGuestPayments, type EmbeddedPromptPayProof, type GuestPaymentSettings } from '../../settings/model';
import { readEnv } from '../../lib/env';

// Stripe and Thai QR (PromptPay) configuration: the pinned API version, the server's Stripe keys and
// the owner's PromptPay proofs. The switches themselves are guest payment settings (settings/guestPayments.ts).
/**
 * The Stripe API version our own requests pin (new hosted sessions). The webhook endpoint keeps its
 * own version: the Thai QR proof records the one its events carried, see promptPayReadiness.
 */
export const STRIPE_API_VERSION = '2026-11-18.endive';

/** The server can talk to Stripe and verify its webhooks. */
export function stripeConfigured() {
  return Boolean(readEnv('STRIPE_SECRET_KEY')?.trim() && readEnv('STRIPE_WEBHOOK_SECRET')?.trim());
}

/**
 * A one-way fingerprint of the Stripe secret key: a new account, mode or rolled key needs its own
 * proof (a rolled key on the same account fails closed into trial; Settings says so).
 */
export async function stripeConfigKey(): Promise<string | null> {
  const key = readEnv('STRIPE_SECRET_KEY')?.trim();
  if (!key || !stripeConfigured()) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`stripe-config:v1:${key}`));
  return Array.from(new Uint8Array(digest).slice(0, 8), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** A Stripe test key takes cards that move no money. */
export function stripeTestMode() {
  return /^(sk|rk)_test_/.test(readEnv('STRIPE_SECRET_KEY')?.trim() ?? '');
}

/**
 * False only when SITE_URL is a place no real guest can reach: this computer, or a name kept for
 * examples and tests (RFC 2606). Anything else, a missing address too, counts as the live site.
 */
export function onLiveSite() {
  const url = readEnv('SITE_URL')?.trim();
  if (!url || !URL.canParse(url)) return true;
  const host = new URL(url).hostname;
  return !(host === '[::1]' || /^127\./.test(host) || /(^|\.)(localhost|test|example|invalid|example\.(com|net|org))$/.test(host));
}

/**
 * The key guests may pay with: `stripeConfigKey`, except that a test key on the live site offers
 * guests nothing, the owner's own trial included, since anyone could book with the owner's email.
 */
export async function guestStripeKey(): Promise<string | null> {
  return stripeTestMode() && onLiveSite() ? null : await stripeConfigKey();
}

/**
 * Card on Stripe's page for guests, like Thai QR below: off until the owner switches it on, then only
 * the owner's own stays see it until one real card payment and its full refund on this key are confirmed.
 */
export function cardReadiness(settings: GuestPaymentSettings, configKey: string | null): PromptPayReadiness {
  if (!configKey) return 'needs_stripe';
  if (!settings.stripeHostedCard) return 'off';
  return currentCardProof(settings, configKey)?.confirmedAt ? 'on' : 'trial';
}

/** The card proof for the current Stripe key, if any. */
export function currentCardProof(settings: GuestPaymentSettings, configKey: string | null) {
  const proof = settings.stripeCardProof;
  return proof && configKey && proof.configKey === configKey ? proof : null;
}

/** Whether the guest with this (normalized) email is offered card now: a stay, an appointment or a bill. */
export async function cardOfferedTo(ctx: QueryCtx, email: string | null | undefined) {
  const settings = await readGuestPayments(ctx);
  const readiness = cardReadiness(settings, await guestStripeKey());
  return readiness === 'on' || (readiness === 'trial' && Boolean(email) && email === settings.stripeCardTrialEmail);
}

/** A trial stay's card payment was refunded in full: kept for this key until the owner confirms it. */
export async function noteCardProof(ctx: MutationCtx, evidence: { guestEmail: string | undefined; paymentIntentId: string; amountMinor: number }) {
  const row = await getSiteSettingsRow(ctx);
  const settings = resolveGuestPayments(row);
  const configKey = await guestStripeKey();
  if (!row?.guestPaymentConfig || !configKey || cardReadiness(settings, configKey) !== 'trial' || currentCardProof(settings, configKey)) return;
  if (!evidence.guestEmail || evidence.guestEmail !== settings.stripeCardTrialEmail) return;
  const guestPaymentConfig = { ...row.guestPaymentConfig, revision: settings.revision + 1,
    stripeCardProof: { configKey, paymentIntentId: evidence.paymentIntentId, amountMinor: evidence.amountMinor, provedAt: Date.now() } };
  await ctx.db.patch(row._id, { guestPaymentConfig });
  await appendRecordHistory(ctx, { entityType: 'guestPayments', entityId: 'default', actor: 'system:stripe', kind: 'card_proof_recorded', before: settings, after: resolveGuestPayments({ guestPaymentConfig }) });
}

/**
 * Hosted Thai QR for guests:
 * - `needs_stripe`: no Stripe keys on the server.
 * - `off`: the owner's switch is off (the default).
 * - `trial`: switched on but not proven on this key and webhook version; only the owner's own test
 *   stay sees it. A stay event at a webhook version other than the proven one also returns here.
 * - `on`: one real bank-app payment and its full refund were recorded and the owner confirmed them.
 * Switching off keeps the proof: switching on again with a proof still valid for this key and
 * webhook version goes straight back to `on`.
 */
export type PromptPayReadiness = 'needs_stripe' | 'off' | 'trial' | 'on';

/** The proof for the current Stripe key, if any (a proof for another key counts as none). */
export function currentPromptPayProof(settings: GuestPaymentSettings, configKey: string | null) {
  const proof = settings.stripePromptPayProof;
  return proof && configKey && proof.configKey === configKey ? proof : null;
}

export function promptPayReadiness(settings: GuestPaymentSettings, configKey: string | null): PromptPayReadiness {
  if (!configKey) return 'needs_stripe';
  if (!settings.stripeHostedPromptPay) return 'off';
  const proof = currentPromptPayProof(settings, configKey);
  return proof?.confirmedAt && !proof.staleVersion ? 'on' : 'trial';
}

/**
 * Called by the bookings domain when a trial stay's PromptPay payment was refunded in full. Keeps
 * proof only for the current key and the webhook version its events came with; the owner still
 * confirms it (the closed-browser check is theirs). A proof already valid for both is kept.
 */
export async function notePromptPayProof(ctx: MutationCtx, evidence: {
  guestEmail: string | undefined; paymentIntentId: string; apiVersion: string | undefined; paidMinor: number; refundedMinor: number;
}) {
  const row = await getSiteSettingsRow(ctx);
  const settings = resolveGuestPayments(row);
  const configKey = await stripeConfigKey();
  if (!row?.guestPaymentConfig || !configKey || promptPayReadiness(settings, configKey) !== 'trial') return false;
  if (!evidence.guestEmail || evidence.guestEmail !== settings.stripePromptPayTrialEmail) return false;
  if (!evidence.apiVersion || evidence.paidMinor <= 0 || evidence.refundedMinor !== evidence.paidMinor) return false;
  const current = currentPromptPayProof(settings, configKey);
  if (current && !current.staleVersion && current.apiVersion === evidence.apiVersion) return false;
  const proof = { configKey, paymentIntentId: evidence.paymentIntentId, apiVersion: evidence.apiVersion, amountMinor: evidence.paidMinor, provedAt: Date.now() };
  const guestPaymentConfig = { ...row.guestPaymentConfig, revision: settings.revision + 1, stripePromptPayProof: proof };
  await ctx.db.patch(row._id, { guestPaymentConfig });
  await appendRecordHistory(ctx, { entityType: 'guestPayments', entityId: 'default', actor: 'system:stripe', kind: 'promptpay_proof_recorded', before: settings, after: resolveGuestPayments({ guestPaymentConfig }) });
  return true;
}

/**
 * Every signed stay event checks the webhook version Thai QR was proven with. Another version fails
 * closed: Thai QR goes back to trial (once, with history) and the caller sends the event to review.
 * Returns the proven version when this event differs from it, else null. Off or unproven: null.
 */
export async function checkPromptPayEventVersion(ctx: MutationCtx, apiVersion: string | undefined) {
  if (!apiVersion) return null;
  const row = await getSiteSettingsRow(ctx);
  const settings = resolveGuestPayments(row);
  const proof = currentPromptPayProof(settings, await stripeConfigKey());
  if (!row?.guestPaymentConfig || !settings.stripeHostedPromptPay || !proof || proof.apiVersion === apiVersion) return null;
  if (proof.staleVersion !== apiVersion) {
    const guestPaymentConfig = { ...row.guestPaymentConfig, revision: settings.revision + 1, stripePromptPayProof: { ...proof, staleVersion: apiVersion, staleAt: Date.now() } };
    await ctx.db.patch(row._id, { guestPaymentConfig });
    await appendRecordHistory(ctx, { entityType: 'guestPayments', entityId: 'default', actor: 'system:stripe', kind: 'promptpay_webhook_version_changed', before: settings, after: resolveGuestPayments({ guestPaymentConfig }) });
  }
  return proof.apiVersion;
}

/**
 * W1b-2: readiness of our own (embedded) Thai QR screen, apart from Stripe's hosted page: its own
 * switch and its own proof (one real bank-app payment on this Stripe key, confirmed by the owner).
 * `trial`: switched on, unproven; only the switching owner's own bills see it.
 */
export function embeddedPromptPayReadiness(settings: GuestPaymentSettings, configKey: string | null): PromptPayReadiness {
  if (!configKey) return 'needs_stripe';
  if (!settings.stripeEmbeddedPromptPay) return 'off';
  return settings.stripeEmbeddedPromptPayProof?.configKey === configKey ? 'on' : 'trial';
}

/**
 * W1b-2: the owner confirms the embedded Thai QR proof. POS checks the payment (pos/onlinePayments.ts);
 * this keeps it for the current Stripe key, with history. Off or another key: refused by the caller.
 */
export async function recordEmbeddedPromptPayProof(ctx: MutationCtx, proof: Omit<EmbeddedPromptPayProof, 'configKey' | 'provedAt'>) {
  const row = await getSiteSettingsRow(ctx);
  const settings = resolveGuestPayments(row);
  const configKey = await stripeConfigKey();
  if (!row?.guestPaymentConfig || !configKey || embeddedPromptPayReadiness(settings, configKey) !== 'trial') return false;
  const guestPaymentConfig = { ...row.guestPaymentConfig, revision: settings.revision + 1, stripeEmbeddedPromptPayProof: { ...proof, configKey, provedAt: Date.now() } };
  await ctx.db.patch(row._id, { guestPaymentConfig });
  await appendRecordHistory(ctx, { entityType: 'guestPayments', entityId: 'default', actor: proof.confirmedBy, kind: 'embedded_promptpay_proof_confirmed', before: settings, after: resolveGuestPayments({ guestPaymentConfig }) });
  return true;
}
