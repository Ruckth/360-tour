import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { sha256 } from '../../../shared/displayTokens';
import { LINK_CODE_ALPHABET, LINK_CODE_LENGTH, LINK_CODE_MS, LINK_CODE_PATTERN, type LineOwnerType } from '../../../shared/notifications/staff';

type Read = Pick<QueryCtx, 'db'>;
type Owner = { ownerType: LineOwnerType; ownerId: string };

/** The LINE chat linked to this record now. */
const activeLink = (ctx: Read, { ownerType, ownerId }: Owner) =>
	ctx.db.query('lineLinks').withIndex('by_owner', (q) => q.eq('ownerType', ownerType).eq('ownerId', ownerId).eq('endedAt', undefined)).first();

/**
 * Every record of the person behind this one: a team member who is also a service person has two, and one
 * LINE. Read each time, so records connected later count at once.
 */
export async function samePerson(ctx: Read, owner: Owner): Promise<Owner[]> {
	if (owner.ownerType === 'staffGrant') {
		const id = ctx.db.normalizeId('staffGrants', owner.ownerId), token = id ? (await ctx.db.get(id))?.tokenIdentifier : undefined;
		if (!token) return [owner];
		const identities = await ctx.db.query('serviceStaffIdentities').withIndex('by_tokenIdentifier', (q) => q.eq('tokenIdentifier', token)).take(5);
		return [owner, ...identities.map((row): Owner => ({ ownerType: 'staff', ownerId: row.staffId }))];
	}
	if (owner.ownerType !== 'staff') return [owner];
	const id = ctx.db.normalizeId('staff', owner.ownerId);
	const identities = id ? await ctx.db.query('serviceStaffIdentities').withIndex('by_staffId', (q) => q.eq('staffId', id)).take(5) : [];
	const grants = await Promise.all(identities.map((row) => ctx.db.query('staffGrants').withIndex('by_tokenIdentifier', (q) => q.eq('tokenIdentifier', row.tokenIdentifier)).first()));
	return [owner, ...grants.flatMap((grant): Owner[] => grant ? [{ ownerType: 'staffGrant', ownerId: grant._id }] : [])];
}

/** The newest link among these records: it replaced any other. */
export async function newestLink(ctx: Read, owners: readonly Owner[]) {
	const links = await Promise.all(owners.map((owner) => activeLink(ctx, owner)));
	return links.flatMap((link) => link ? [link] : []).sort((a, b) => b.linkedAt - a.linkedAt)[0];
}

async function endLinks(ctx: MutationCtx, owner: Owner, now: number) {
	for (let link = await activeLink(ctx, owner); link; link = await activeLink(ctx, owner)) await ctx.db.patch(link._id, { endedAt: now });
}

/** Unused codes of this owner stop working: there is only ever one. */
async function dropCodes(ctx: MutationCtx, { ownerType, ownerId }: Owner) {
	const rows = await ctx.db.query('lineLinkCodes').withIndex('by_owner', (q) => q.eq('ownerType', ownerType).eq('ownerId', ownerId)).take(50);
	for (const row of rows) await ctx.db.delete(row._id);
}

export async function unlinkOwner(ctx: MutationCtx, owner: Owner) {
	const now = Date.now();
	for (const record of await samePerson(ctx, owner)) {
		await dropCodes(ctx, record);
		await endLinks(ctx, record, now);
	}
}

export function newCode() {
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
	for (const record of await samePerson(ctx, owner)) await dropCodes(ctx, record);
	const code = newCode(), expiresAt = now + LINK_CODE_MS;
	await ctx.db.insert('lineLinkCodes', { codeHash: await sha256(code), purpose, ...owner, createdBy: by, createdAt: now, expiresAt });
	return { text: `LINK-${code}`, expiresAt };
}

export const linkCodeIn = (text: string) => LINK_CODE_PATTERN.exec(text)?.[1];

const usable = async (ctx: Read, code: string, now: number) => {
	const hash = await sha256(code);
	const row = await ctx.db.query('lineLinkCodes').withIndex('by_codeHash', (q) => q.eq('codeHash', hash)).unique();
	return row && row.usedAt === undefined && row.expiresAt > now ? row : null;
};

/** A code others have now seen: it links nobody any more. */
export async function endCode(ctx: MutationCtx, code: string, now = Date.now()) {
	const row = await usable(ctx, code, now);
	if (row) await ctx.db.patch(row._id, { usedAt: now });
}

/**
 * Uses a code typed in a LINE chat. Read and marked used in one transaction, so of two chats sending it
 * at once exactly one links. Null when it is wrong, used or old.
 */
export async function redeemLinkCode(ctx: MutationCtx, code: string, chat: { lineUserId: string; accountId?: string }, now = Date.now()) {
	const row = await usable(ctx, code, now);
	if (!row) return null;
	await ctx.db.patch(row._id, { usedAt: now });
	const owner = { ownerType: row.ownerType, ownerId: row.ownerId };
	for (const record of await samePerson(ctx, owner)) await endLinks(ctx, record, now);
	return await ctx.db.insert('lineLinks', { ...owner, lineUserId: chat.lineUserId, ...(chat.accountId ? { accountId: chat.accountId } : {}), linkedAt: now });
}
