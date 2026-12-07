import type { Infer } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import type { transferAccountValidator } from './validators';
import type { EffectiveSettings } from '../shared/siteSettings';
import { mergeSiteSettings } from '../shared/siteSettings';
import { guestPolicyFrom, type GuestPolicy } from '../shared/guestPolicy';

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
  /** The booking form may offer to remember the guest's details on their device. */
  rememberGuestDetails: boolean;
  transferAccount: TransferAccount | null;
  /** How long staff have to find a transfer after the guest says it was sent. */
  transferCheckHours: number;
  /** W1a-2: Thai QR (PromptPay) on Stripe's hosted page. See promptPayReadiness. */
  stripeHostedPromptPay: boolean;
  stripePromptPayTrialEmail: string | null;
  stripePromptPayProof: PromptPayProof | null;
};
export type PromptPayProof = NonNullable<NonNullable<Doc<'siteSettings'>['guestPaymentConfig']>['stripePromptPayProof']>;

/**
 * W1a-2: the Stripe API version every Stripe request pins (Stripe-Version header). Webhook payloads
 * follow the endpoint's own version, which Stripe sends as the event's `api_version`; hosted
 * PromptPay turns on only when the proof payment's event used this same version.
 */
export const STRIPE_API_VERSION = '2026-11-18.endive';

/** The server can talk to Stripe and verify its webhooks. */
export function stripeConfigured() {
  return Boolean(process.env.STRIPE_SECRET_KEY?.trim() && process.env.STRIPE_WEBHOOK_SECRET?.trim());
}

/** A one-way fingerprint of the Stripe account keys: a new account or mode needs its own proof. */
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
 * - `trial`: switched on but not yet proven on this account; only the owner's own test stay sees it.
 * - `on`: one real bank-app payment and its refund were recorded and the owner confirmed them.
 */
export type PromptPayReadiness = 'needs_stripe' | 'off' | 'trial' | 'on';

export function promptPayReadiness(settings: GuestPaymentSettings, configKey: string | null): PromptPayReadiness {
  if (!configKey) return 'needs_stripe';
  if (!settings.stripeHostedPromptPay) return 'off';
  const proof = settings.stripePromptPayProof;
  return proof?.confirmedAt && proof.configKey === configKey && proof.apiVersion === STRIPE_API_VERSION ? 'on' : 'trial';
}

/**
 * Called by the bookings domain when a trial stay's PromptPay refund succeeded. Keeps only proof for
 * the current account; the owner still confirms it (closed-browser confirmation is their check).
 */
export async function notePromptPayProof(ctx: MutationCtx, evidence: { guestEmail: string | undefined; paymentIntentId: string; apiVersion: string }) {
  const row = await getSiteSettingsRow(ctx);
  const settings = resolveGuestPayments(row);
  const configKey = await stripeConfigKey();
  if (!row?.guestPaymentConfig || !configKey || promptPayReadiness(settings, configKey) !== 'trial') return false;
  if (!evidence.guestEmail || evidence.guestEmail !== settings.stripePromptPayTrialEmail) return false;
  if (settings.stripePromptPayProof?.configKey === configKey && settings.stripePromptPayProof.apiVersion === evidence.apiVersion) return false;
  await ctx.db.patch(row._id, {
    guestPaymentConfig: {
      ...row.guestPaymentConfig,
      stripePromptPayProof: { configKey, paymentIntentId: evidence.paymentIntentId, apiVersion: evidence.apiVersion, provedAt: Date.now() },
    },
  });
  return true;
}

export const TRANSFER_CHECK_HOURS = { min: 1, max: 24, fallback: 24 } as const;

export function resolveGuestPayments(row: Pick<Doc<'siteSettings'>, 'guestPaymentConfig'> | null): GuestPaymentSettings {
  const config = row?.guestPaymentConfig;
  const hours = config?.transferCheckHours;
  return {
    revision: config?.revision ?? 0,
    stayGuestTransfer: config?.stayGuestTransfer === true,
    rememberGuestDetails: config?.rememberGuestDetails === true,
    transferAccount: config?.transferAccount ?? null,
    transferCheckHours: typeof hours === 'number' && Number.isInteger(hours) && hours >= TRANSFER_CHECK_HOURS.min && hours <= TRANSFER_CHECK_HOURS.max
      ? hours : TRANSFER_CHECK_HOURS.fallback,
    stripeHostedPromptPay: config?.stripeHostedPromptPay === true,
    stripePromptPayTrialEmail: config?.stripePromptPayTrialEmail ?? null,
    stripePromptPayProof: config?.stripePromptPayProof ?? null,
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
