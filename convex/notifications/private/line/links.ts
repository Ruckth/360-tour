/**
 * Whose LINE gets a booking's messages: a code made on the booking's own page and sent to us, and stop.
 * Light, like the webhook it serves: `model.ts` imports it.
 */
import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { sha256 } from '../../../shared/displayTokens';
import { LINK_CODE_MS } from '../../../shared/notifications/staff';
import { MAX_DAYS, MESSAGE_KINDS, MESSAGES } from '../../../shared/notifications/types';
import { stopWord } from '../../../shared/notifications/stopWords';
import { LINE_ANSWERS } from '../../../shared/notifications/lineGuest';
import type { MessageLanguage } from '../../../shared/guestProfileOptions';
import { canonicalPhone } from '../../../shared/phone';
import { resolveLineAccount, resolveLineWebhookSecret } from '../../../shared/socialAccounts';
import { addDaysIso } from '../../../shared/dates';
import { DAY_MS, resortTodayIso } from '../../../shared/time';
import { normalizeEmail } from '../../../shared/validation';
import { runtimeEnv } from '../../../lib/env';
import { settingsRow } from '../settingsRow';
import { newCode } from '../staff/links';
import { customerIdSet } from '../../../pos/model';
import { recordStop, stopOf } from '../stops';

type Read = Pick<QueryCtx, 'db'>;

type Contact = { guestPhone: string; guestEmail?: string; customerId?: string; attendeeId?: string };

/** Who a booking belongs to, each part hashed with the booking so that two never show they share one. */
export async function contactMark(subjectId: string, { guestPhone, guestEmail, customerId, attendeeId }: Contact): Promise<string> {
	const parts = [canonicalPhone(guestPhone) ?? guestPhone.trim(), normalizeEmail(guestEmail ?? ''), customerId ?? attendeeId ?? ''];
	return (await Promise.all(parts.map((part) => part && sha256(`line-contact:v2:${JSON.stringify([subjectId, part])}`)))).join(':');
}

/**
 * Whether the booking is still that person's: the phone or the email is the same as when marked, and the
 * customer is not another one (a profile merged into theirs is them). A new name, or a field that was empty
 * then, ends nothing.
 */
export async function sameContact(ctx: Read, mark: string, record: Contact & { _id: string }): Promise<boolean> {
	const [phone, email, customer] = mark.split(':'), [nowPhone, nowEmail, nowCustomer] = (await contactMark(record._id, record)).split(':');
	if (customer && nowCustomer && customer !== nowCustomer && !await mergedFrom(ctx, record, customer)) return false;
	return Boolean(phone && phone === nowPhone || email && email === nowEmail);
}

/** Whether the marked customer is a profile that has since been merged into the record's one. */
async function mergedFrom(ctx: Read, record: Contact & { _id: string }, marked: string) {
	const id = ctx.db.normalizeId('customers', record.customerId ?? record.attendeeId ?? '');
	for (const other of id ? await customerIdSet(ctx, id) : []) {
		if ((await contactMark(record._id, { guestPhone: '', customerId: other })).split(':')[2] === marked) return true;
	}
	return false;
}

const FIELDS = ['guestPhone', 'guestEmail'] as const;
/** History rows read for one booking. One with more is taken as changed: nothing is shown otherwise. */
const HISTORY = 200;
type Before = Partial<Record<(typeof FIELDS)[number], string | null>>;

/**
 * Whether the booking is another person's now than it was at `since`, by its history: the old value of the
 * first change after that moment is what it was then.
 */
export async function contactChangedSince(ctx: Read, record: Doc<'bookings'> | Doc<'appointments'>, since: number): Promise<boolean> {
	const before: Before = {};
	let customer: { customerId?: string } | null = null;
	if ('propertyId' in record) {
		const since_ = (entityType: 'booking' | 'bookingCustomer') => ctx.db.query('recordChanges')
			.withIndex('by_entityType_and_entityId_and_recordedAt', (q) => q.eq('entityType', entityType).eq('entityId', record._id).gt('recordedAt', since)).take(HISTORY);
		const [rows, links] = [await since_('booking'), await since_('bookingCustomer')];
		if (rows.length === HISTORY || links.length === HISTORY) return true;
		for (const row of rows) {
			const old = (row.before ?? {}) as Before;
			for (const field of FIELDS) if (!(field in before) && field in old) before[field] = old[field];
		}
		customer = links.length ? (links[0].before ?? {}) as { customerId?: string } : null;
	} else {
		const rows = await ctx.db.query('recordChanges').withIndex('by_appointmentId_and_at', (q) => q.eq('appointmentId', record._id).gt('at', since)).take(HISTORY);
		if (rows.length === HISTORY) return true;
		for (const change of rows.flatMap((row) => row.appointmentAudit?.changes ?? [])) {
			const field = FIELDS.find((name) => name === change.field);
			if (field && !(field in before)) before[field] = change.from === null ? null : String(change.from);
		}
	}
	const then: Contact = { ...record, ...(customer ? { customerId: customer.customerId } : {}) };
	for (const field of FIELDS) if (field in before) then[field] = before[field] ?? '';
	return !await sameContact(ctx, await contactMark(record._id, then), record);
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

export type Redeemed = { text: string; moved?: { to: string; accountId?: string; text: string } };

/** The LINE a stay's messages went to until now: the linked one, else the chat it was booked in. */
export async function holderOf(ctx: Read, stay: Doc<'bookings'>) {
	const link = await bookingLink(ctx, stay._id);
	if (link) return { lineUserId: link.lineUserId, accountId: link.accountId, yes: link.linkedAt, locale: link.locale };
	const chat = stay.source === 'line' && stay.chatSessionId ? await ctx.db.get(stay.chatSessionId) : null;
	return chat?.channel === 'line' && chat.channelRecipientId ? { lineUserId: chat.channelRecipientId, accountId: chat.channelAccountId, yes: stay.createdAt, locale: undefined } : null;
}

/** Whether messages about this stay can go out at all. */
async function messagesGo(ctx: Read, stay: Doc<'bookings'>) {
	if (stay.guestEmailsOff || stay.checkOut < resortTodayIso() || !await guestLineAllowed(ctx)) return false;
	const customer = stay.customerId ? await ctx.db.get(stay.customerId) : null;
	return customer?.erasingAt === undefined && customer?.erasedAt === undefined;
}

/**
 * Uses a guest's code typed in a LINE chat and says what to answer; null when it is no guest's code. It
 * links only while the booking still belongs to who it did when the code was made, and replaces any
 * other LINE linked to it, which is told once.
 */
export async function redeemGuestCode(ctx: MutationCtx, code: string, chat: { lineUserId: string; accountId?: string }, now = Date.now()): Promise<Redeemed | null> {
	const hash = await sha256(code);
	const row = await ctx.db.query('lineLinkCodes').withIndex('by_codeHash', (q) => q.eq('codeHash', hash)).unique();
	if (row?.purpose !== 'guest_link') return null;
	const words = LINE_ANSWERS[row.locale ?? 'en'];
	const id = ctx.db.normalizeId('bookings', row.ownerId), stay = id ? await ctx.db.get(id) : null;
	if (row.usedAt !== undefined || row.expiresAt <= now || !stay || stay.status === 'cancelled' || !await sameContact(ctx, row.contact ?? '', stay)) return { text: words.refused };
	await ctx.db.patch(row._id, { usedAt: now });
	if (!await messagesGo(ctx, stay)) return { text: words.off };
	const holder = await holderOf(ctx, stay);
	// Links of the last day, this one included: whether the LINE before was already told.
	const lately = [await bookingLink(ctx, row.ownerId), ...await ctx.db.query('lineLinks').withIndex('by_owner', (q) => q.eq('ownerType', 'booking').eq('ownerId', row.ownerId).gt('endedAt', now - DAY_MS)).take(RECENT)];
	for (let link = await bookingLink(ctx, row.ownerId); link; link = await bookingLink(ctx, row.ownerId)) await ctx.db.patch(link._id, { endedAt: now });
	const linkId = await ctx.db.insert('lineLinks', {
		ownerType: 'booking', ownerId: row.ownerId, lineUserId: chat.lineUserId, ...(chat.accountId ? { accountId: chat.accountId } : {}),
		linkedAt: now, contact: row.contact, locale: row.locale,
	});
	// Their next STOP is answered again.
	const stop = await stopOf(ctx, 'line', chat.lineUserId);
	if (stop?.answeredAt !== undefined) await ctx.db.patch(stop._id, { answeredAt: undefined });
	// The page they asked from says which language they read.
	if (!stay.guestLocale && row.locale) await ctx.db.patch(stay._id, { guestLocale: row.locale });
	if (!holder || holder.lineUserId === chat.lineUserId) return { text: words.linked };
	const stopped = await stopOf(ctx, 'line', holder.lineUserId);
	if (stopped && stopped.at >= holder.yes) return { text: words.linked };
	// Told once a day at most: whoever takes turns with two LINE accounts can't use up the month's messages.
	if (lately.some((link) => (link?.movedNoticeAt ?? 0) > now - DAY_MS)) return { text: words.linked };
	await ctx.db.patch(linkId, { movedNoticeAt: now });
	const text = LINE_ANSWERS[holder.locale ?? stay.guestLocale ?? row.locale ?? 'en'].moved;
	return { text: words.linked, moved: { to: holder.lineUserId, ...(holder.accountId ? { accountId: holder.accountId } : {}), text } };
}

/** A deleted booking keeps no chat and no code. */
export async function removeGuestLine(ctx: MutationCtx, bookingId: string) {
	const links = await ctx.db.query('lineLinks').withIndex('by_owner', (q) => q.eq('ownerType', 'booking').eq('ownerId', bookingId)).take(100);
	const codes = await ctx.db.query('lineLinkCodes').withIndex('by_owner', (q) => q.eq('ownerType', 'booking').eq('ownerId', bookingId)).take(200);
	for (const row of [...links, ...codes]) await ctx.db.delete(row._id);
}

/** Whether a booking could still get a message: not cancelled, and not over for longer than any message comes after. */
/** Not long over. A cancelled one too: its cancellation may still be on its way, and staff may restore it. */
const recent = (record: Doc<'bookings'> | Doc<'appointments'>, now: number) =>
	'propertyId' in record ? record.checkOut >= addDaysIso(resortTodayIso(), -MAX_DAYS) : record.end >= now - MAX_DAYS * DAY_MS;
/** Bookings of one chat looked at. */
const BOOKED = 20;

/**
 * The booking link of a LINE chat that gets messages, or a yes when it booked in this conversation; either way
 * for a booking that is not long over. Null: nothing of ours goes there. `cancelled`: all of them are.
 */
async function lineGuest(ctx: Read, lineUserId: string, sessionIds: Id<'conversations'>[], now: number): Promise<{ locale?: MessageLanguage; cancelled?: true } | null> {
	let found: { cancelled: true } | null = null;
	const links = await ctx.db.query('lineLinks').withIndex('by_lineUserId', (q) => q.eq('lineUserId', lineUserId).eq('endedAt', undefined)).order('desc').take(BOOKED);
	for (const link of links) {
		const id = link.ownerType === 'booking' ? ctx.db.normalizeId('bookings', link.ownerId) : null, stay = id ? await ctx.db.get(id) : null;
		if (!stay || !recent(stay, now)) continue;
		if (stay.status !== 'cancelled') return { locale: link.locale };
		found = { cancelled: true };
	}
	for (const sessionId of sessionIds) {
		const stays = await ctx.db.query('bookings').withIndex('by_chatSession', (q) => q.eq('chatSessionId', sessionId)).order('desc').take(BOOKED);
		const appointments = await ctx.db.query('appointments').withIndex('by_chatSession', (q) => q.eq('chatSessionId', sessionId)).order('desc').take(BOOKED);
		for (const record of [...stays, ...appointments].filter((row) => recent(row, now))) {
			if (record.status !== 'cancelled') return {};
			found = { cancelled: true };
		}
	}
	return found;
}

/**
 * A guest was erased: their LINE id is not kept among the stops. One that another booking is still linked to
 * stays stopped, as somebody else uses it too. `except`: the link being erased.
 */
export async function forgetLine(ctx: MutationCtx, lineUserId: string, except?: string) {
	const links = await ctx.db.query('lineLinks').withIndex('by_lineUserId', (q) => q.eq('lineUserId', lineUserId).eq('endedAt', undefined)).take(BOOKED);
	if (links.some((link) => link._id !== except)) return;
	const stop = await stopOf(ctx, 'line', lineUserId);
	if (stop) await ctx.db.delete(stop._id);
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
	const guest = await lineGuest(ctx, message.lineUserId, [message.sessionId], now);
	if (!guest) return null;
	await recordStop(ctx, 'line', message.lineUserId, now, 'asked');
	// With everything cancelled the chat answers, but nothing more goes there: not the cancellation, not a restore.
	if (guest.cancelled) return null;
	if (!await guestLineAllowed(ctx)) return null;
	const stop = await stopOf(ctx, 'line', message.lineUserId);
	if (!stop || (stop.answeredAt !== undefined && now - stop.answeredAt < ANSWERED_MS)) return { reply: null };
	await ctx.db.patch(stop._id, { answeredAt: now });
	return { reply: LINE_ANSWERS[said.language ?? guest.locale ?? 'en'].stopped };
}

/**
 * They blocked our account: LINE ends, until they link again or book in the chat again. Noted also before the
 * owner has saved any settings, so that a block made then still counts once sending starts.
 */
export async function lineBlocked(ctx: MutationCtx, { lineUserId, accountId, at }: { lineUserId: string; accountId?: string; at: number }) {
	// Also a chat that was saved without the account's id.
	const chats = (await Promise.all([...new Set([accountId, undefined])].map((account) => ctx.db.query('conversations')
		.withIndex('by_channel_and_channelAccountId_and_channelRecipientId', (q) => q.eq('channel', 'line').eq('channelAccountId', account).eq('channelRecipientId', lineUserId)).take(5)))).flat();
	if (await lineGuest(ctx, lineUserId, chats.map((chat) => chat._id), at)) await recordStop(ctx, 'line', lineUserId, at, 'asked');
}
