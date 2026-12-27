/** What the LINE webhook needs of staff linking. */
import { internal } from '../../../_generated/api';
import type { MutationCtx } from '../../../_generated/server';
import { linkCodeIn, redeemLinkCode } from './links';

/**
 * Takes a message that carries a link code, before the chat and the AI see it: links a valid one and
 * answers once. False for every other message.
 */
export async function answerLinkCode(ctx: MutationCtx, event: { text?: string; lineUserId?: string; accountId?: string; replyToken?: string }) {
	const code = linkCodeIn(event.text ?? '');
	if (!code || !event.lineUserId) return false;
	const linkId = await redeemLinkCode(ctx, code, { lineUserId: event.lineUserId, ...(event.accountId ? { accountId: event.accountId } : {}) });
	if (event.replyToken) {
		await ctx.scheduler.runAfter(0, internal.notifications.lineLinks.answer, {
			replyToken: event.replyToken, ...(event.accountId ? { accountId: event.accountId } : {}), ...(linkId ? { linkId } : {}),
		});
	}
	return true;
}
