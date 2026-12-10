// HTML emails use Resend's fetch API and can run in the default Convex runtime.
import { Resend } from 'resend';
import { v } from 'convex/values';
import { adminAction } from '../auth/model';
import { footerHtml, fromHeader, ownerNotificationEmail } from '../lib/email';
import { loadSettings } from './model';
import { readEnv } from '../lib/env';

/** Sends a short test email to the owner notification address (or the signed-in admin). */
export const sendTestEmail = adminAction({
	args: { expectedRecipient: v.optional(v.string()) },
	handler: async (ctx, { expectedRecipient }): Promise<{ ok: boolean; to: string; message: string }> => {
		const admin = ctx.admin;
		const settings = await loadSettings(ctx);
		const to = ownerNotificationEmail(settings)?.trim() || admin.email;
		if (expectedRecipient !== undefined && expectedRecipient !== to) {
			return { ok: false, to: expectedRecipient, message: 'The saved test recipient changed. Review the address and send again.' };
		}
		const apiKey = readEnv('RESEND_API_KEY');
		const from = readEnv('EMAIL_FROM');
		if (!apiKey || !from) return { ok: false, to, message: 'Set RESEND_API_KEY and EMAIL_FROM in Convex first.' };
		try {
			const { error } = await new Resend(apiKey).emails.send({
				from: fromHeader(from, settings),
				to,
				subject: `Test email from ${settings.businessName}`,
				html: `<p>Email is working. Booking confirmations and staff alerts will be sent from this address.</p>${footerHtml(settings)}`
			});
			if (error) return { ok: false, to, message: error.message };
			return { ok: true, to, message: `Sent to ${to}. Check the inbox (and spam folder).` };
		} catch (error) {
			return { ok: false, to, message: error instanceof Error ? error.message : 'Could not send the email.' };
		}
	}
});
