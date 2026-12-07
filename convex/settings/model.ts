import type { QueryCtx } from '../_generated/server';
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

// Backend settings interface: named plain implementations, never endpoint aliases.
export { cashierRules } from './cashierPolicy';
export { configurationWriter, logConfiguration, logOtaRate, propertySnapshot, roomSnapshot, settingsSnapshot } from './configurationWriter';
export { escapeHtml, footerHtml, fromHeader, loadSettings, ownerNotificationEmail } from './emailTransport';
export { appendRecordHistory, recordAt } from './recordWriter';
export { resolveAppointmentIntake, resolvePropertyIntake } from './intakeProfileStore';
