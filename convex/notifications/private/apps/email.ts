import type { Doc } from '../../../_generated/dataModel';
import type { QueryCtx } from '../../../_generated/server';
import { queueNotificationEmail, renderEmail } from '../../../bookings/model';
import { fromHeader } from '../../../lib/email';
import { flags, readEnv, runtimeEnv } from '../../../lib/env';
import { inboundEmailAddress } from '../../../messaging/model';
import { getEffectiveSettings } from '../../../settings/model';
import { TELLS } from '../../../shared/notifications/types';
import type { EffectiveSettings } from '../../../shared/siteSettings';
import { emailStopped } from '../stops';
import type { Content } from '../content';
import { forgetStaffSends, startStaffEmail } from '../staff/send';
import type { AppAdapter } from './adapter';

/** Where an answer to our email goes: the inbox when it takes email, else the contact address in Settings. */
const replyTo = (settings: EffectiveSettings) => (flags.emailChannelInbound() ? inboundEmailAddress(runtimeEnv()) : undefined) ?? (settings.contactEmail.trim() || undefined);

/** One message in the look of every guest email; null when email is not set up. */
export async function writeEmail(ctx: QueryCtx, to: string, content: Content, settings?: EffectiveSettings): Promise<NonNullable<Doc<'guestEmailDeliveries'>['envelope']> | null> {
	const from = readEnv('EMAIL_FROM');
	if (!from || !readEnv('RESEND_API_KEY')) return null;
	const site = settings ?? await getEffectiveSettings(ctx), { locale, subject, title, blocks, preview } = content;
	return { from: fromHeader(from, site), to, ...renderEmail({ lang: locale, subject, title, blocks, preview, settings: site }), replyTo: replyTo(site) };
}

/** Email goes through the outbox (`guestEmailDeliveries`): its own key, retries and sweep keep one try from being sent twice. */
export const email: AppAdapter = {
	id: 'email',
	tells: TELLS.email,
	ready: async () => {
		const keys = (['RESEND_API_KEY', 'EMAIL_FROM'] as const).filter((name) => !readEnv(name));
		return keys.length ? { ok: false, code: 'not_set_up', keys } : { ok: true };
	},
	reach: async (ctx, _job, person) => {
		if (!person.email) return { ok: false, code: 'no_address' };
		return await emailStopped(ctx, person.email) ? { ok: false, code: 'address_dead' } : { ok: true, to: person.email };
	},
	// Staff have their own sends; the guest outbox and its lists stay the guests'.
	forget: forgetStaffSends,
	start: async (ctx, job, to, content) => {
		const envelope = await writeEmail(ctx, to, content);
		// No sender or key any more: the next app.
		if (job.audience === 'staff') return envelope ? await startStaffEmail(ctx, job, to, envelope) : { code: 'not_set_up' };
		if (envelope) await queueNotificationEmail(ctx, { jobId: job._id, tryIndex: job.tries.length - 1, message: job.message, sourceId: job.subjectId, locale: content.locale, envelope });
	},
};
