import type { Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { canAccessResortDesk, type StaffAccess } from '../../auth/model';
import { refuse } from '../../shared/refuse';

/** The chat a booking was agreed in, to keep with it: for who may answer chats, and while that chat is still there. */
export async function agreedChat(ctx: MutationCtx & { operationsAccess: StaffAccess }, sessionId: Id<'conversations'> | undefined) {
	if (sessionId && !(await canAccessResortDesk(ctx, 'chats'))) refuse('not_authorized', 'Chat desk access required');
	return sessionId && (await ctx.db.get(sessionId)) ? sessionId : undefined;
}
