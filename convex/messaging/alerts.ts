import { v } from 'convex/values';
import { internalAction } from '../auth/model';
import { loadSettings } from '../settings/model';
import { channelDisplayName } from '../shared/socialAccounts';
import { escapeHtml, ownerNotificationEmail } from '../lib/email';
import { readEnv } from '../lib/env';
import { pushStaffLine, sendStaffEmail } from './staffNotify';

export const sendStaffAlert = internalAction({
	args: {
		sessionId: v.id('conversations'),
		channel: v.string(),
		guestName: v.string(),
		lastMessage: v.string()
	},
	handler: async (ctx, args) => {
		const settings = await loadSettings(ctx);
		const siteUrl = readEnv('SITE_URL')?.replace(/\/+$/, '');
		const link = siteUrl ? `${siteUrl}/admin/chats?session=${encodeURIComponent(args.sessionId)}` : undefined;
		const owner = ownerNotificationEmail(settings);
		const channelLabel = channelDisplayName(args.channel);
		if (!link) console.warn('SITE_URL not configured, staff alert will not include an admin link');
		if (!owner) {
			console.warn('OWNER_NOTIFICATION_EMAIL not configured, skipping staff alert email');
		} else {
			await sendStaffEmail(settings, {
				to: owner,
				subject: `Guest needs help on ${channelLabel}`,
				html: `<p><strong>Channel:</strong> ${escapeHtml(channelLabel)}</p><p><strong>Guest:</strong> ${escapeHtml(args.guestName)}</p><p><strong>Last message:</strong></p><p style="white-space: pre-wrap;">${escapeHtml(args.lastMessage)}</p>${link ? `<p><a href="${escapeHtml(link)}">Open this chat in admin</a></p>` : ''}`
			}, 'staff alert email');
		}
		await pushStaffLine(`Guest needs help (${channelLabel})\n${args.guestName}: ${args.lastMessage}${link ? `\n${link}` : ''}`, 'staff LINE alert');
	}
});
