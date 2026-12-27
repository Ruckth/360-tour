/** What the LINE webhook needs of linking, staff's and guests'. */
import { internal } from '../../../_generated/api';
import type { MutationCtx } from '../../../_generated/server';
import { redeemGuestCode } from '../line/links';
import { endCode, linkCodeIn, redeemLinkCode } from './links';

/**
 * Takes a message that carries a link code, before the chat and the AI see it: links a valid one and
 * answers once. In a group chat others have read it: the code ends and nothing is said. False for every
 * other message.
 */
export async function answerLinkCode(ctx: MutationCtx, event: { text?: string; sourceType?: string; lineUserId?: string; accountId?: string; replyToken?: string }) {
	const code = linkCodeIn(event.text ?? '');
	if (!code) return false;
	if (!event.lineUserId || (event.sourceType && event.sourceType !== 'user')) {
		await endCode(ctx, code);
		return true;
	}
	const chat = { lineUserId: event.lineUserId, ...(event.accountId ? { accountId: event.accountId } : {}) };
	// A code from a booking page: the guest is answered in the language of that page.
	const guest = await redeemGuestCode(ctx, code, chat);
	if (guest !== null) {
		if (event.replyToken) await ctx.scheduler.runAfter(0, internal.notifications.lineGuest.answer, { replyToken: event.replyToken, text: guest.text, ...(event.accountId ? { accountId: event.accountId } : {}) });
		if (guest.moved) await ctx.scheduler.runAfter(0, internal.notifications.lineGuest.moved, guest.moved);
		return true;
	}
	const linkId = await redeemLinkCode(ctx, code, chat);
	if (event.replyToken) {
		await ctx.scheduler.runAfter(0, internal.notifications.lineLinks.answer, {
			replyToken: event.replyToken, ...(event.accountId ? { accountId: event.accountId } : {}), ...(linkId ? { linkId } : {}),
		});
	}
	return true;
}
