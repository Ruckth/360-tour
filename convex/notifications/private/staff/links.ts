import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { sha256 } from '../../../shared/displayTokens';
import { LINK_CODE_ALPHABET, LINK_CODE_LENGTH, LINK_CODE_MS, LINK_CODE_PATTERN, type LineOwnerType } from '../../../shared/notifications/staff';

type Read = Pick<QueryCtx, 'db'>;
type Owner = { ownerType: LineOwnerType; ownerId: string };

/** The LINE chat linked to this record now. */
export const activeLink = (ctx: Read, { ownerType, ownerId }: Owner) =>
	ctx.db.query('lineLinks').withIndex('by_owner', (q) => q.eq('ownerType', ownerType).eq('ownerId', ownerId).eq('endedAt', undefined)).first();

export async function endLinks(ctx: MutationCtx, owner: Owner, now = Date.now()) {
	for (let link = await activeLink(ctx, owner); link; link = await activeLink(ctx, owner)) await ctx.db.patch(link._id, { endedAt: now });
}

/** Unused codes of this owner stop working: there is only ever one. */
async function dropCodes(ctx: MutationCtx, { ownerType, ownerId }: Owner) {
	const rows = await ctx.db.query('lineLinkCodes').withIndex('by_owner', (q) => q.eq('ownerType', ownerType).eq('ownerId', ownerId)).take(50);
	for (const row of rows) await ctx.db.delete(row._id);
}

export async function unlinkOwner(ctx: MutationCtx, owner: Owner) {
	await dropCodes(ctx, owner);
	await endLinks(ctx, owner);
}

function newCode() {
	// A byte maps to a letter only below a whole multiple of the alphabet, so each letter is as likely.
	const limit = 256 - (256 % LINK_CODE_ALPHABET.length);
	let code = '';
	while (code.length < LINK_CODE_LENGTH) {
		for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
			if (byte < limit && code.length < LINK_CODE_LENGTH) code += LINK_CODE_ALPHABET[byte % LINK_CODE_ALPHABET.length];
		}
	}
	return code;
}

/** A new single-use code for this person, good for 24 hours. Only its hash is stored. */
export async function createLinkCode(ctx: MutationCtx, owner: Owner, purpose: 'staff_link' | 'guest_link', by: string, now = Date.now()) {
	await dropCodes(ctx, owner);
	const code = newCode(), expiresAt = now + LINK_CODE_MS;
	await ctx.db.insert('lineLinkCodes', { codeHash: await sha256(code), purpose, ...owner, createdBy: by, createdAt: now, expiresAt });
	return { text: `LINK-${code}`, expiresAt };
}

export const linkCodeIn = (text: string) => LINK_CODE_PATTERN.exec(text)?.[1]?.toUpperCase();

/**
 * Uses a code typed in a LINE chat. Read and marked used in one transaction, so of two chats sending it
 * at once exactly one links. Null when it is wrong, used or old.
 */
export async function redeemLinkCode(ctx: MutationCtx, code: string, chat: { lineUserId: string; accountId?: string }, now = Date.now()) {
	const hash = await sha256(code);
	const row = await ctx.db.query('lineLinkCodes').withIndex('by_codeHash', (q) => q.eq('codeHash', hash)).unique();
	if (!row || row.usedAt !== undefined || row.expiresAt <= now) return null;
	await ctx.db.patch(row._id, { usedAt: now });
	const owner = { ownerType: row.ownerType, ownerId: row.ownerId };
	await endLinks(ctx, owner, now);
	return await ctx.db.insert('lineLinks', { ...owner, lineUserId: chat.lineUserId, ...(chat.accountId ? { accountId: chat.accountId } : {}), linkedAt: now });
}
