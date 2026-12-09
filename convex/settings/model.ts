import type { Infer } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import type { transferAccountValidator } from './validators';
import type { EffectiveSettings } from '../shared/siteSettings';
import { mergeSiteSettings } from '../shared/siteSettings';
import { guestPolicyFrom, type GuestPolicy } from '../shared/guestPolicy';
import { appendRecordHistory } from './recordWriter';

export async function getSiteSettingsRow(ctx: QueryCtx) {
	return await ctx.db
		.query('siteSettings')
		.withIndex('by_key', (q) => q.eq('key', 'default'))
		.unique();
}

export async function getEffectiveSettings(ctx: QueryCtx): Promise<EffectiveSettings> {
	return mergeSiteSettings(await getSiteSettingsRow(ctx));
}

/** The guest policy (shared/guestPolicy) from one Settings read, with its policy revision. */
export async function getGuestPolicy(ctx: QueryCtx): Promise<GuestPolicy> {
	return guestPolicyFrom(await getEffectiveSettings(ctx));
}

/** W1a guest payment settings (settings/guestPayments.ts owns their endpoints). Every switch is off when missing. */
export type TransferAccount = Infer<typeof transferAccountValidator>;
export type GuestPaymentSettings = {
  revision: number;
  /** Guests may pay a stay by bank transfer (needs the account). */
  stayGuestTransfer: boolean;
  /** W1b-1: guests may pay an order online (pos/private/onlinePayment.ts). Off stops new attempts only. */
  guestOrderPay: boolean;
  /** W1b-3: private guest pay pages (/pay/<token>). Off stops new links and attempts; existing grants keep showing status. */
  guestPayPages: boolean;
  /** The booking form may offer to remember the guest's details on their device. */
  rememberGuestDetails: boolean;
  transferAccount: TransferAccount | null;
  /** How long staff have to find a transfer after the guest says it was sent. */
  transferCheckHours: number;
  /** W1a-2: Thai QR (PromptPay) on Stripe's hosted page. See promptPayReadiness. */
  stripeHostedPromptPay: boolean;
  stripePromptPayTrialEmail: string | null;
  stripePromptPayProof: PromptPayProof | null;
  /** W1b-2: our own Thai QR screen for bills (embedded Stripe PromptPay). See embeddedPromptPayReadiness. */
  stripeEmbeddedPromptPay: boolean;
  stripeEmbeddedPromptPayTrialEmail: string | null;
  stripeEmbeddedPromptPayProof: EmbeddedPromptPayProof | null;
};
export type EmbeddedPromptPayProof = NonNullable<NonNullable<Doc<'siteSettings'>['guestPaymentConfig']>['stripeEmbeddedPromptPayProof']>;
export type PromptPayProof = NonNullable<NonNullable<Doc<'siteSettings'>['guestPaymentConfig']>['stripePromptPayProof']>;

/**
 * The Stripe API version our own requests pin (new hosted sessions). The webhook endpoint keeps its
 * own version: the Thai QR proof records the one its events carried, see promptPayReadiness.
 */
export const STRIPE_API_VERSION = '2026-11-18.endive';

/** The server can talk to Stripe and verify its webhooks. */
export function stripeConfigured() {
  return Boolean(process.env.STRIPE_SECRET_KEY?.trim() && process.env.STRIPE_WEBHOOK_SECRET?.trim());
}

/**
 * A one-way fingerprint of the Stripe secret key: a new account, mode or rolled key needs its own
 * proof (a rolled key on the same account fails closed into trial; Settings says so).
 */
export async function stripeConfigKey(): Promise<string | null> {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key || !stripeConfigured()) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`stripe-config:v1:${key}`));
  return Array.from(new Uint8Array(digest).slice(0, 8), byte => byte.toString(16).padStart(2, '0')).join('');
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

export const TRANSFER_CHECK_HOURS = { min: 1, max: 24, fallback: 24 } as const;

export function resolveGuestPayments(row: Pick<Doc<'siteSettings'>, 'guestPaymentConfig'> | null): GuestPaymentSettings {
  const config = row?.guestPaymentConfig;
  const hours = config?.transferCheckHours;
  return {
    revision: config?.revision ?? 0,
    stayGuestTransfer: config?.stayGuestTransfer === true,
    guestOrderPay: config?.guestOrderPay === true,
    guestPayPages: config?.guestPayPages === true,
    rememberGuestDetails: config?.rememberGuestDetails === true,
    transferAccount: config?.transferAccount ?? null,
    transferCheckHours: typeof hours === 'number' && Number.isInteger(hours) && hours >= TRANSFER_CHECK_HOURS.min && hours <= TRANSFER_CHECK_HOURS.max
      ? hours : TRANSFER_CHECK_HOURS.fallback,
    stripeHostedPromptPay: config?.stripeHostedPromptPay === true,
    stripePromptPayTrialEmail: config?.stripePromptPayTrialEmail ?? null,
    stripePromptPayProof: config?.stripePromptPayProof ?? null,
    stripeEmbeddedPromptPay: config?.stripeEmbeddedPromptPay === true,
    stripeEmbeddedPromptPayTrialEmail: config?.stripeEmbeddedPromptPayTrialEmail ?? null,
    stripeEmbeddedPromptPayProof: config?.stripeEmbeddedPromptPayProof ?? null,
  };
}

/** The current guest payment settings, for other backend domains (settings/model.ts). */
export async function readGuestPayments(ctx: QueryCtx): Promise<GuestPaymentSettings> {
  return resolveGuestPayments(await getSiteSettingsRow(ctx));
}

/** Transfer is offered only with the switch on and an account saved. */
export function transferAccountReady(settings: GuestPaymentSettings): TransferAccount | null {
  return settings.stayGuestTransfer ? settings.transferAccount : null;
}

// Backend settings interface: named plain implementations, never endpoint aliases.
export { cashierRules } from './cashierPolicy';
export { configurationWriter, logConfiguration, logOtaRate, propertySnapshot, roomSnapshot, settingsSnapshot } from './configurationWriter';
export { escapeHtml, footerHtml, fromHeader, loadSettings, ownerNotificationEmail } from './emailTransport';
export { appendRecordHistory, recordAt } from './recordWriter';
export { resolveAppointmentIntake, resolvePropertyIntake } from './intakeProfileStore';
