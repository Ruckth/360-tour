import type { Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { recordedPagePath, recordedReferrer } from '../shared/secretLinks';
import { refuse } from '../shared/refuse';
import { clipText } from '../shared/clipText';
import { asciiPhoneText, looksLikePhone, phoneEndingQuery, phoneLast4, phoneLookupDigits } from '../shared/phone';

type SearchableSession = {
	_id?: Id<'conversations'>;
	propertySlug?: string;
	channel?: 'web' | 'whatsapp' | 'line' | 'facebook' | 'instagram' | 'email' | 'sms';
	visitorId?: string;
	visitorName?: string;
	visitorEmail?: string;
	visitorPhone?: string;
	visitorContactApp?: 'whatsapp' | 'line' | 'facebook' | 'instagram';
	visitorContactHandle?: string;
	visitorUsername?: string;
	currentPath?: string;
	referrer?: string;
	timeZone?: string;
	browserLanguage?: string;
};

type SortableSession = {
	createdAt: number;
	lastSeenAt?: number;
	latestMessageAt?: number;
};

export type AdminChatMetadataPatch = {
	messageCount?: number;
	latestMessageAt?: number;
	adminSortAt: number;
    lastActivityAt: number;
	adminSearchText: string;
	visitorPhoneDigits?: string;
	visitorPhoneLast4?: string;
};

export function normalizeAdminSearchText(value?: string) {
	return (value ?? '')
		.normalize('NFKC')
		.trim()
		.toLocaleLowerCase()
		.replace(/['’`]/g, '')
		.replace(/[^\p{L}\p{N}@._:/?&=+-]+/gu, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

export function buildAdminSearchText(session: SearchableSession) {
	return normalizeAdminSearchText(
		[
			session.visitorName,
			session.visitorEmail,
			session.visitorPhone,
			session.visitorContactApp,
			session.visitorContactHandle,
			session.propertySlug,
			// Applied again here, so a row saved before the rule never puts a full address in the index.
			recordedPagePath(session.currentPath),
			recordedReferrer(session.referrer),
			session.visitorId,
			session.channel,
			session.timeZone,
			session.browserLanguage,
		]
			.filter((value): value is string => Boolean(value?.trim()))
			.join(' ')
	).slice(0, 8000);
}

/** The forms a chat's number is found by (indexes): its digits as typed and the last four. */
export function chatPhoneFields({ visitorPhone, visitorContactHandle }: SearchableSession) {
	const phone = /\d/.test(visitorPhone ?? '') ? visitorPhone
		: visitorContactHandle && looksLikePhone(visitorContactHandle) ? visitorContactHandle : undefined;
	const digits = phone?.replace(/\D/g, '');
	return { visitorPhoneDigits: digits, visitorPhoneLast4: phoneLast4(digits) };
}

/** Everything a chat is searched by. Writers that change a contact save all of it together. */
export function adminSearchFields(session: SearchableSession) {
	return { adminSearchText: buildAdminSearchText(session), ...chatPhoneFields(session) };
}

/** What typos are forgiven in: who the guest is and how to reach them, never their browser. */
export function contactSearchText(session: SearchableSession) {
	return normalizeAdminSearchText([session.visitorName, session.visitorEmail, session.visitorPhone, session.visitorContactHandle,
		session.visitorUsername, session.visitorContactApp, session.propertySlug, session.channel].filter(Boolean).join(' '));
}

/** A search that is a phone number or part of one. Null when it holds anything else. */
export function numberSearch(query: string) {
	// A number copied from a phone's contacts can carry hidden marks.
	const text = asciiPhoneText(query.replace(/\p{Cf}/gu, '')).trim();
	const digits = text.replace(/\D/g, '');
	if (!looksLikePhone(text) || digits.length < 2) return null;
	// Every shape the same number is written in: 081…, 66 81…, +66 (0)81….
	return { digits, forms: phoneLookupDigits(text), ending: phoneEndingQuery(text) };
}
export type NumberSearch = NonNullable<ReturnType<typeof numberSearch>>;

function holdsNumber(raw: string | undefined, { digits, forms }: NumberSearch) {
	const value = raw?.replace(/\p{Cf}/gu, '');
	if (!value) return false;
	if (!looksLikePhone(value)) return value.includes(digits);
	const stored = value.replace(/\D/g, '');
	return forms.includes(stored) || [stored, ...phoneLookupDigits(value)].some(form => form.includes(digits));
}

/** The line shown under a chat found by number: the phone or contact that holds it. */
export function numberContactLine(session: SearchableSession, search: NumberSearch) {
	if (holdsNumber(session.visitorPhone, search)) return `Phone ${session.visitorPhone}`;
	return [session.visitorContactHandle, session.visitorEmail].find(value => holdsNumber(value, search));
}

export function messageHoldsNumber(content: string, { digits, forms }: NumberSearch) {
	// Digits written apart ("081-234 4821") read as one number.
	const joined = asciiPhoneText(content.replace(/\p{Cf}/gu, '')).replace(/(?<=\d)[\s()./-]+(?=\d)/g, '');
	return [digits, ...forms].some(form => joined.includes(form));
}

/** The part of a message around what was searched for, on one line. */
export function matchingLine(content: string, terms: readonly string[]) {
	const line = content.replace(/\s+/g, ' ').trim();
	const lower = line.toLocaleLowerCase();
	const found = terms.map(term => lower.indexOf(term)).filter(at => at >= 0);
	const start = found.length ? Math.max(0, Math.min(...found) - 40) : 0;
	return clipText(start ? `…${line.slice(start)}` : line, 120);
}

/** A web chat's heartbeat row (`touchSession`), or null before its first. */
export async function presenceOf(ctx: QueryCtx, sessionId: Id<'conversations'>) {
	return await ctx.db.query('chatPresence').withIndex('by_sessionId', q => q.eq('sessionId', sessionId)).unique();
}

export function getAdminChatSortAt(session: SortableSession) {
	return session.latestMessageAt ?? session.lastSeenAt ?? session.createdAt;
}

export function getAdminChatMessageCount(session: { messageCount?: number }) {
	return Math.max(0, Math.floor(session.messageCount ?? 0));
}

export function buildAdminChatMetadataPatch(
	session: SearchableSession & SortableSession & { messageCount?: number },
	overrides: Partial<SearchableSession & SortableSession & { messageCount?: number }> = {}
): AdminChatMetadataPatch {
	const nextSession = { ...session, ...overrides };
	const messageCount =
		typeof nextSession.messageCount === 'number'
			? Math.max(0, Math.floor(nextSession.messageCount))
			: undefined;

	return {
		...(typeof messageCount === 'number' ? { messageCount } : {}),
		...(typeof nextSession.latestMessageAt === 'number'
			? { latestMessageAt: nextSession.latestMessageAt }
			: {}),
		adminSortAt: getAdminChatSortAt(nextSession),
        lastActivityAt: getAdminChatSortAt(nextSession),
		...adminSearchFields(nextSession),
	};
}

export async function patchSessionAfterMessages(
	ctx: MutationCtx,
	sessionId: Id<'conversations'>,
	options: {
		addedMessages: number;
		latestMessageAt: number;
		lastSeenAt?: number;
		/** Admin replies don't reopen a resolved/archived chat; guest turns (and the bot reply to them) do. */
		fromAdmin?: boolean;
	}
) {
	const session = await ctx.db.get(sessionId);
	if (!session) refuse('not_found', 'Session not found');

	const nextLatestMessageAt = Math.max(
		session.latestMessageAt ?? 0,
		options.latestMessageAt
	);
	const nextMessageCount = getAdminChatMessageCount(session) + options.addedMessages;
	const nextLastSeenAt = options.lastSeenAt ?? session.lastSeenAt;

	const lastMessagePreview = await ctx.db.query('messages').withIndex('by_session', q => q.eq('sessionId', sessionId)).order('desc').first();
    await ctx.db.patch(sessionId, {
        lastMessagePreview,
		...buildAdminChatMetadataPatch(session, {
			messageCount: nextMessageCount,
			latestMessageAt: nextLatestMessageAt,
			lastSeenAt: nextLastSeenAt,
		}),
		...(typeof nextLastSeenAt === 'number' ? { lastSeenAt: nextLastSeenAt } : {}),
	});
}
