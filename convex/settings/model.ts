import type { Infer } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import { internal } from '../_generated/api';
import type { ActionCtx, QueryCtx } from '../_generated/server';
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

export async function loadSettings(ctx: ActionCtx): Promise<EffectiveSettings> {
	return await ctx.runQuery(internal.settings.settings.effective, {});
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
export { resolveAppointmentIntake, resolvePropertyIntake } from './intakeProfileStore';
