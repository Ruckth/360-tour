import { v } from 'convex/values';
import { internalAction } from '../auth/model';
import { loadSettings } from '../settings/model';
import { channelDisplayName } from '../shared/socialAccounts';
import { escapeHtml, ownerNotificationEmail } from '../lib/email';
import { helpAlertLine } from '../shared/guestIntent';
import { pushStaffLine, sendStaffEmail, staffLink } from './staffNotify';

export const sendStaffAlert = internalAction({
	args: {
		sessionId: v.id('conversations'),
		channel: v.string(),
		guestName: v.string(),
		lastMessage: v.string()
	},
	handler: async (ctx, args) => {
		const settings = await loadSettings(ctx);
		const link = staffLink(`/admin/chats?session=${encodeURIComponent(args.sessionId)}`);
		const owner = ownerNotificationEmail(settings);
		const channelLabel = channelDisplayName(args.channel);
		// The guest's own words stay in the app: these leave it, and show on a lock screen.
		const asked = helpAlertLine(args.guestName, args.lastMessage, 'en');
		if (!link) console.warn('SITE_URL not configured, staff alert will not include an admin link');
		if (!owner) {
			console.warn('OWNER_NOTIFICATION_EMAIL not configured, skipping staff alert email');
		} else {
			await sendStaffEmail(settings, {
				to: owner,
				subject: `Guest needs help on ${channelLabel}`,
				html: `<p><strong>Channel:</strong> ${escapeHtml(channelLabel)}</p><p>${escapeHtml(asked)}</p>${link ? `<p><a href="${escapeHtml(link)}">Open this chat in admin</a></p>` : ''}`
			}, 'staff alert email');
		}
		await pushStaffLine(`Guest needs help (${channelLabel})\n${asked}${link ? `\n${link}` : ''}`, 'staff LINE alert');
	}
});
