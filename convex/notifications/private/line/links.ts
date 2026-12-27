/**
 * Whose LINE gets a booking's messages: a code made on the booking's own page and sent to us, and stop.
 * Light, like the webhook it serves: `model.ts` imports it.
 */
import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { sha256 } from '../../../shared/displayTokens';
import { LINK_CODE_MS } from '../../../shared/notifications/staff';
import { MESSAGE_KINDS, MESSAGES } from '../../../shared/notifications/types';
import { stopWord } from '../../../shared/notifications/stopWords';
import { LINE_ANSWERS } from '../../../shared/notifications/lineGuest';
import type { MessageLanguage } from '../../../shared/guestProfileOptions';
import { canonicalPhone } from '../../../shared/phone';
import { resolveLineAccount, resolveLineWebhookSecret } from '../../../shared/socialAccounts';
import { normalizeEmail } from '../../../shared/validation';
import { runtimeEnv } from '../../../lib/env';
import { settingsRow } from '../settingsRow';
import { newCode } from '../staff/links';
import { recordStop, stopOf } from '../stops';

type Read = Pick<QueryCtx, 'db'>;
type Contact = { guestName: string; guestPhone: string; guestEmail?: string };

/** Who a booking belongs to now, salted with the booking so that two never show they are the same person. */
export const contactMark = (subjectId: string, { guestName, guestPhone, guestEmail }: Contact) => sha256(`line-contact:v1:${JSON.stringify([
	subjectId, guestName.trim().replace(/\s+/g, ' ').toLowerCase(), normalizeEmail(guestEmail ?? ''), canonicalPhone(guestPhone) ?? guestPhone.trim(),
])}`);

const FIELDS = ['guestName', 'guestPhone', 'guestEmail'] as const;
/** History rows read for one booking. One with more is taken as changed: nothing is shown otherwise. */
const HISTORY = 200;
type Before = Partial<Record<(typeof FIELDS)[number], string | null>>;

/**
 * Whether the booking's name, email or phone is another one now than it was at `since`, by its history: the
 * old value of the first change after that moment is what it was then.
 */
export async function contactChangedSince(ctx: Read, record: Doc<'bookings'> | Doc<'appointments'>, since: number): Promise<boolean> {
	const before: Before = {};
	if ('propertyId' in record) {
		const rows = await ctx.db.query('recordChanges')
			.withIndex('by_entityType_and_entityId_and_recordedAt', (q) => q.eq('entityType', 'booking').eq('entityId', record._id).gt('recordedAt', since)).take(HISTORY);
		if (rows.length === HISTORY) return true;
		for (const row of rows) {
			const old = (row.before ?? {}) as Before;
			for (const field of FIELDS) if (!(field in before) && field in old) before[field] = old[field];
		}
	} else {
		const rows = await ctx.db.query('recordChanges').withIndex('by_appointmentId_and_at', (q) => q.eq('appointmentId', record._id).gt('at', since)).take(HISTORY);
		if (rows.length === HISTORY) return true;
		for (const change of rows.flatMap((row) => row.appointmentAudit?.changes ?? [])) {
			const field = FIELDS.find((name) => name === change.field);
			if (field && !(field in before)) before[field] = change.from === null ? null : String(change.from);
		}
	}
	const then: Contact = { guestName: record.guestName, guestPhone: record.guestPhone, guestEmail: record.guestEmail };
	for (const field of FIELDS) if (field in before) then[field] = before[field] ?? '';
	return await contactMark(record._id, then) !== await contactMark(record._id, record);
}

/** Whether this account can both push and hear: its token and the secret of its webhook. */
export function lineAccountReady(accountId: string | undefined): boolean {
	const account = resolveLineAccount(accountId, runtimeEnv());
	return account.ok && resolveLineWebhookSecret(account.accountId, runtimeEnv()).ok;
}

/** Whether the owner sends guests booking messages on LINE: sending started, LINE allowed, and in the order of a guest message that is on. */
export async function guestLineAllowed(ctx: Read): Promise<boolean> {
	const row = await settingsRow(ctx);
	if (!row?.on || !row.config.allowed.line) return false;
	const { messages, usual } = row.config;
	return MESSAGES.some((id) => MESSAGE_KINDS[id].audience === 'guest' && messages[id]?.on === true && (messages[id].plan ?? usual.guest).use.line !== 'never');
}

/** The LINE chat a guest linked to this stay now. */
export const bookingLink = (ctx: Read, bookingId: string) =>
	ctx.db.query('lineLinks').withIndex('by_owner', (q) => q.eq('ownerType', 'booking').eq('ownerId', bookingId).eq('endedAt', undefined)).first();

/** Codes made for one booking that could still be used; older rows are past it anyway. */
const RECENT = 20;

/** A new code for one stay, good once for 24 hours. Older ones stop working, and are kept to answer in their language. */
export async function createGuestCode(ctx: MutationCtx, stay: Doc<'bookings'>, locale: MessageLanguage, now = Date.now()) {
	const older = await ctx.db.query('lineLinkCodes').withIndex('by_owner', (q) => q.eq('ownerType', 'booking').eq('ownerId', stay._id)).order('desc').take(RECENT);
	for (const row of older) if (row.usedAt === undefined) await ctx.db.patch(row._id, { usedAt: now });
	const code = newCode(), expiresAt = now + LINK_CODE_MS;
	await ctx.db.insert('lineLinkCodes', {
		codeHash: await sha256(code), purpose: 'guest_link', ownerType: 'booking', ownerId: stay._id, createdBy: 'guest', createdAt: now, expiresAt,
		contact: await contactMark(stay._id, stay), locale,
	});
	return { text: `LINK-${code}`, expiresAt };
}

/**
 * Uses a guest's code typed in a LINE chat and says what to answer; null when it is no guest's code. It
 * links only while the booking still belongs to who it did when the code was made, and replaces any
 * other LINE linked to it.
 */
export async function redeemGuestCode(ctx: MutationCtx, code: string, chat: { lineUserId: string; accountId?: string }, now = Date.now()): Promise<string | null> {
	const hash = await sha256(code);
	const row = await ctx.db.query('lineLinkCodes').withIndex('by_codeHash', (q) => q.eq('codeHash', hash)).unique();
	if (row?.purpose !== 'guest_link') return null;
	const words = LINE_ANSWERS[row.locale ?? 'en'];
	const id = ctx.db.normalizeId('bookings', row.ownerId), stay = id ? await ctx.db.get(id) : null;
	if (row.usedAt !== undefined || row.expiresAt <= now || !stay || stay.status === 'cancelled' || row.contact !== await contactMark(row.ownerId, stay)) return words.refused;
	await ctx.db.patch(row._id, { usedAt: now });
	for (let link = await bookingLink(ctx, row.ownerId); link; link = await bookingLink(ctx, row.ownerId)) await ctx.db.patch(link._id, { endedAt: now });
	await ctx.db.insert('lineLinks', {
		ownerType: 'booking', ownerId: row.ownerId, lineUserId: chat.lineUserId, ...(chat.accountId ? { accountId: chat.accountId } : {}),
		linkedAt: now, contact: row.contact, locale: row.locale,
	});
	return words.linked;
}

/** A deleted booking keeps no chat and no code. */
export async function removeGuestLine(ctx: MutationCtx, bookingId: string) {
	const links = await ctx.db.query('lineLinks').withIndex('by_owner', (q) => q.eq('ownerType', 'booking').eq('ownerId', bookingId)).take(100);
	const codes = await ctx.db.query('lineLinkCodes').withIndex('by_owner', (q) => q.eq('ownerType', 'booking').eq('ownerId', bookingId)).take(200);
	for (const row of [...links, ...codes]) await ctx.db.delete(row._id);
}

/** The booking link of a LINE chat that gets messages, or a yes when it booked in this conversation. Null: nothing of ours goes there. */
async function lineGuest(ctx: Read, lineUserId: string, sessionIds: Id<'conversations'>[]): Promise<{ locale?: MessageLanguage } | null> {
	const links = await ctx.db.query('lineLinks').withIndex('by_lineUserId', (q) => q.eq('lineUserId', lineUserId).eq('endedAt', undefined)).order('desc').take(20);
	const own = links.find((link) => link.ownerType === 'booking');
	if (own) return { locale: own.locale };
	for (const sessionId of sessionIds) {
		if (await ctx.db.query('bookings').withIndex('by_chatSession', (q) => q.eq('chatSessionId', sessionId)).first()) return {};
		if (await ctx.db.query('appointments').withIndex('by_chatSession', (q) => q.eq('chatSessionId', sessionId)).first()) return {};
	}
	return null;
}

/** How long one "you get no more" answers every further stop. */
const ANSWERED_MS = 24 * 60 * 60_000;

/**
 * A LINE message that is nothing but STOP, from a chat that gets booking messages. Null: the chat goes on
 * as always (also while guests get nothing on LINE; the stop is noted all the same). Otherwise the chat must
 * not answer it; `reply` is the one short answer, unless they had it already.
 */
export async function lineStop(ctx: MutationCtx, message: { text?: string; lineUserId: string; sessionId: Id<'conversations'> }, now = Date.now()): Promise<{ reply: string | null } | null> {
	const said = stopWord(message.text);
	if (!said || !await settingsRow(ctx)) return null;
	const guest = await lineGuest(ctx, message.lineUserId, [message.sessionId]);
	if (!guest) return null;
	await recordStop(ctx, 'line', message.lineUserId, now, 'asked');
	if (!await guestLineAllowed(ctx)) return null;
	const stop = await stopOf(ctx, 'line', message.lineUserId);
	if (!stop || (stop.answeredAt !== undefined && now - stop.answeredAt < ANSWERED_MS)) return { reply: null };
	await ctx.db.patch(stop._id, { answeredAt: now });
	return { reply: LINE_ANSWERS[said.language ?? guest.locale ?? 'en'].stopped };
}

/** They blocked our account: LINE ends, until they link again or book in the chat again. */
export async function lineBlocked(ctx: MutationCtx, { lineUserId, accountId, at }: { lineUserId: string; accountId?: string; at: number }) {
	if (!await settingsRow(ctx)) return;
	const chats = accountId ? await ctx.db.query('conversations')
		.withIndex('by_channel_and_channelAccountId_and_channelRecipientId', (q) => q.eq('channel', 'line').eq('channelAccountId', accountId).eq('channelRecipientId', lineUserId)).take(5) : [];
	if (await lineGuest(ctx, lineUserId, chats.map((chat) => chat._id))) await recordStop(ctx, 'line', lineUserId, at, 'asked');
}
