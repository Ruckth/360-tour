/** Link LINE, on Settings → Team and on a service person: a one-time code, and Unlink. */
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { QueryCtx } from '../_generated/server';
import { internalAction, internalMutation, staffMutation, staffQuery } from '../auth/model';
import { runtimeEnv } from '../lib/env';
import { getEffectiveSettings } from '../settings/model';
import { resolveLineAccount } from '../shared/socialAccounts';
import { lineCodeUrl, staffOwnerType } from '../shared/notifications/staff';
import { refuse } from '../shared/refuse';
import { createLinkCode, newestLink, samePerson, unlinkOwner } from './private/staff/links';

const owner = { ownerType: staffOwnerType, ownerId: v.string() };

/** Somebody of the team, or an active service person. */
async function requireOwnerRecord(ctx: QueryCtx, ownerType: 'staffGrant' | 'staff', ownerId: string) {
	if (ownerType === 'staffGrant') {
		const id = ctx.db.normalizeId('staffGrants', ownerId);
		if (!id || !await ctx.db.get(id)) refuse('not_found', 'This person is no longer on the team.');
		return;
	}
	const id = ctx.db.normalizeId('staff', ownerId), staff = id ? await ctx.db.get(id) : null;
	if (staff?.status !== 'active') refuse('not_found', 'This person is not active in Therapists.');
}

/** Whether their LINE is linked, and whether this deployment can send on LINE at all. Never their LINE id. */
export const status = staffQuery({
	capability: 'manageTeam', args: owner,
	returns: v.object({ linkedAt: v.union(v.number(), v.null()), ready: v.boolean() }),
	handler: async (ctx, args) => ({
		linkedAt: (await newestLink(ctx, await samePerson(ctx, args)))?.linkedAt ?? null,
		ready: resolveLineAccount(undefined, runtimeEnv()).ok,
	}),
});

/** A new code, good once for 24 hours, and the link that opens our LINE chat with it typed. Older codes stop working. */
export const create = staffMutation({
	capability: 'manageTeam', args: owner,
	returns: v.object({ url: v.string(), expiresAt: v.number() }),
	handler: async (ctx, { ownerType, ownerId }) => {
		await requireOwnerRecord(ctx, ownerType, ownerId);
		const lineId = (await getEffectiveSettings(ctx)).lineId.trim();
		if (!lineId) refuse('refused', 'Add the resort’s LINE ID in Settings first.');
		const { text, expiresAt } = await createLinkCode(ctx, { ownerType, ownerId }, 'staff_link', ctx.staff.email);
		return { url: lineCodeUrl(lineId, text), expiresAt };
	},
});

export const unlink = staffMutation({
	capability: 'manageTeam', args: owner, returns: v.null(),
	handler: async (ctx, args) => {
		await unlinkOwner(ctx, args);
		return null;
	},
});

export const setLanguage = internalMutation({
	args: { linkId: v.id('lineLinks'), language: v.union(v.literal('en'), v.literal('th')) },
	returns: v.null(),
	handler: async (ctx, { linkId, language }) => {
		if (await ctx.db.get(linkId)) await ctx.db.patch(linkId, { language });
		return null;
	},
});

export const linkedChat = internalMutation({
	args: { linkId: v.id('lineLinks') },
	handler: async (ctx, { linkId }) => (await ctx.db.get(linkId))?.lineUserId ?? null,
});

const ANSWERS = {
	linked: 'Done. Work messages will come to this chat.\nเรียบร้อยแล้ว ข้อความเรื่องงานจะส่งมาที่แชตนี้',
	refused: 'This code doesn’t work. Check it, or get a new one where you got this one.\nโค้ดนี้ใช้ไม่ได้ กรุณาตรวจสอบ หรือขอโค้ดใหม่จากที่เดิม',
};

/**
 * One reply to a chat that sent a code (free of the monthly quota), and, once linked, the language of their
 * LINE, to write to them in.
 */
export const answer = internalAction({
	args: { replyToken: v.string(), accountId: v.optional(v.string()), linkId: v.optional(v.id('lineLinks')) },
	returns: v.null(),
	handler: async (ctx, { replyToken, accountId, linkId }) => {
		const account = resolveLineAccount(accountId, runtimeEnv());
		if (!account.ok) return null;
		const headers = { authorization: `Bearer ${account.token}`, 'content-type': 'application/json' };
		try {
			const response = await fetch('https://api.line.me/v2/bot/message/reply', {
				method: 'POST', headers, signal: AbortSignal.timeout(15_000),
				body: JSON.stringify({ replyToken, messages: [{ type: 'text', text: linkId ? ANSWERS.linked : ANSWERS.refused }] }),
			});
			if (!response.ok) console.warn('LINE did not take the answer to a link code:', response.status);
			const lineUserId = linkId ? await ctx.runMutation(internal.notifications.lineLinks.linkedChat, { linkId }) : null;
			if (!linkId || !lineUserId) return null;
			const profile = await fetch(`https://api.line.me/v2/bot/profile/${encodeURIComponent(lineUserId)}`, { headers, signal: AbortSignal.timeout(8_000) });
			// LINE gives the language only of people who agreed to share it.
			const language = profile.ok ? (await profile.json() as { language?: unknown }).language : undefined;
			if (typeof language === 'string') await ctx.runMutation(internal.notifications.lineLinks.setLanguage, { linkId, language: language.startsWith('th') ? 'th' : 'en' });
		} catch {
			console.warn('Could not answer a link code in LINE');
		}
		return null;
	},
});
