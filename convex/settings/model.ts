import type { Infer } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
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
};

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
