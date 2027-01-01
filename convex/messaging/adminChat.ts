import { channelAiOn } from '../settings/model';
import { deleteSessionChildrenBatch } from './sessionDeletion';
import { readChatQuality } from './chatQuality';
import { readChatLinkedStay } from '../bookings/model';
import { aboutBooking } from '../notifications/model';
import { PRIMARY_BRANCH, readBranchByKey } from '../branches/model';
import { paginationOptsValidator } from 'convex/server';
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { adminMutation, adminQuery, internalMutation, eligibleChatAssignee, listChatAssignees, findStaffGrantByEmail, canAccessResortDesk, validStaffEmail, type QueryCtx } from '../auth/model';
import { isChatSessionActive, withLastSeen } from '../shared/chatPresence';
import { recordedPagePath, recordedReferrer } from '../shared/secretLinks';
import { buildAdminSearchText, contactSearchText, getAdminChatMessageCount, getAdminChatSortAt, matchingLine, messageHoldsNumber, normalizeAdminSearchText, numberContactLine, presenceOf,
	numberSearch, type NumberSearch } from './adminChatMetadata';
import { getChannelReplyWindow } from './channelReplyWindow';
import { sessionWithLiveSmsConsent } from './channels/smsConsent';
import { answerAccepted, assertNoPendingStaffSend, changeStaffOwnership, finishWithoutReply, inboxNeedsStaff, latestGuestId } from './inboxState';
import { deliverySummary } from './inboxProjection';
import { refuse } from '../shared/refuse';

const PAGE_SIZE = 10;

const SEARCH_SESSION_LIMIT = 50;

const SEARCH_MESSAGE_LIMIT = 100;

const FUZZY_SCAN_LIMIT = 200;

/** Chats read among those sharing the last four digits of a longer ending. */
const ENDING_READ_LIMIT = 200;

const FILTER_SOURCE_PAGE_SIZE = 100;

const DETAIL_CHANNEL_EVENT_LIMIT = 1;

type FilterCursor = {
	sourceCursor: string | null;
	sourceDone: boolean;
	overflowIds: Id<'conversations'>[];
    sourceIndex?: 'inbox' | 'activity';
};

const sessionStatusValidator = v.union(
	v.literal('all'),
	v.literal('active'),
	v.literal('inactive'),
	v.literal('needs_reply'), v.literal('in_progress')
);

const adminStatusValidator = v.union(
	v.literal('open'),
	v.literal('resolved'),
	v.literal('archived')
);

const adminStatusFilterValidator = v.union(v.literal('all'), v.literal('done'), adminStatusValidator);

const emptyFilterValidator = v.union(
	v.literal('all'),
	v.literal('empty'),
	v.literal('non_empty')
);

const channelFilterValidator = v.union(
	v.literal('all'),
	v.literal('web'),
	v.literal('line'),
	v.literal('facebook'),
	v.literal('whatsapp'),
	v.literal('instagram'),
	v.literal('email'),
	v.literal('sms')
);

const assignmentFilterValidator = v.union(v.literal('mine'), v.literal('unassigned'));

type SessionStatus = 'all' | 'active' | 'inactive' | 'needs_reply' | 'in_progress';

type AdminStatusFilter = 'all' | 'open' | 'done' | 'resolved' | 'archived';

type EmptyFilter = 'all' | 'empty' | 'non_empty';

type ChannelFilter = 'all' | 'web' | 'line' | 'facebook' | 'whatsapp' | 'instagram' | 'email' | 'sms';

function parseSearchCursor(cursor: string | null) {
	if (!cursor) return 0;
	try {
		const parsed = JSON.parse(cursor) as { offset?: unknown };
		return typeof parsed.offset === 'number' && parsed.offset > 0
			? Math.floor(parsed.offset)
			: 0;
	} catch {
		return 0;
	}
}

function searchCursor(offset: number) {
	return JSON.stringify({ offset });
}

function parseFilterCursor(cursor: string | null): FilterCursor {
	if (!cursor) return { sourceCursor: null, sourceDone: false, overflowIds: [] };
	try {
		const parsed = JSON.parse(cursor) as {
			type?: unknown;
			sourceCursor?: unknown;
			sourceDone?: unknown;
			overflowIds?: unknown;
            sourceIndex?: unknown;
		};
		if (parsed.type !== 'filtered') {
			return { sourceCursor: cursor, sourceDone: false, overflowIds: [] };
		}
		return {
			sourceCursor: typeof parsed.sourceCursor === 'string' ? parsed.sourceCursor : null,
			sourceDone: typeof parsed.sourceDone === 'boolean' ? parsed.sourceDone : false,
            sourceIndex: parsed.sourceIndex === 'inbox' ? 'inbox' : 'activity',
			overflowIds: Array.isArray(parsed.overflowIds)
				? parsed.overflowIds.filter((id): id is Id<'conversations'> => typeof id === 'string')
				: []
		};
	} catch {
		return { sourceCursor: cursor, sourceDone: false, overflowIds: [] };
	}
}

function filterCursor(cursor: FilterCursor) {
	return JSON.stringify({
		type: 'filtered',
		sourceCursor: cursor.sourceCursor,
		sourceDone: cursor.sourceDone,
		overflowIds: cursor.overflowIds,
        sourceIndex: cursor.sourceIndex
	});
}

function boundedEditDistance(a: string, b: string, maxDistance: number) {
	if (Math.abs(a.length - b.length) > maxDistance) return maxDistance + 1;

	const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
	const current = Array.from({ length: b.length + 1 }, () => 0);

	for (let i = 1; i <= a.length; i++) {
		current[0] = i;
		let rowMin = current[0];

		for (let j = 1; j <= b.length; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			current[j] = Math.min(
				previous[j] + 1,
				current[j - 1] + 1,
				previous[j - 1] + cost
			);
			rowMin = Math.min(rowMin, current[j]);
		}

		if (rowMin > maxDistance) return maxDistance + 1;
		for (let j = 0; j <= b.length; j++) previous[j] = current[j];
	}

	return previous[b.length];
}

function typoTolerantContactScore(query: string, contact: string) {
	if (!query || !contact) return 0;
	if (contact.includes(query)) return 70;

	const queryTokens = query.split(' ').filter(Boolean);
	const contactTokens = contact.split(' ').filter(Boolean);
	if (queryTokens.length === 0 || contactTokens.length === 0) return 0;

	let matched = 0;
	for (const queryToken of queryTokens) {
		const maxDistance = queryToken.length >= 4 ? 2 : 1;
		// Digits are never "nearly right": another number is another guest.
		const exactOnly = /^\+?\d+$/.test(queryToken);
		if (
			contactTokens.some((candidate) => {
				if (candidate.includes(queryToken)) return true;
				if (exactOnly || Math.min(candidate.length, queryToken.length) < 4) return false;
				return boundedEditDistance(queryToken, candidate, maxDistance) <= maxDistance;
			})
		) {
			matched++;
		}
	}

	return matched === queryTokens.length ? 55 + matched : 0;
}

function getSessionLatestMessageSortAt(session: Doc<'conversations'>) {
	return session.latestMessageAt ?? Number.NEGATIVE_INFINITY;
}

/**
 * Reads shared by the filter and decoration steps of one list call: each session's latest message
 * and each villa are fetched once, however many filters and rows use them.
 */
type SessionLookups = {
	latestMessage: (sessionId: Id<'conversations'>) => Promise<Doc<'messages'> | null>;
	property: (propertyId: Id<'properties'>) => Promise<Doc<'properties'> | null>;
	heartbeat: (sessionId: Id<'conversations'>) => Promise<Doc<'chatPresence'> | null>;
};

function createSessionLookups(ctx: QueryCtx): SessionLookups {
	const latestMessages = new Map<Id<'conversations'>, Promise<Doc<'messages'> | null>>();
	const properties = new Map<Id<'properties'>, Promise<Doc<'properties'> | null>>();
	return {
		heartbeat: (sessionId) => presenceOf(ctx, sessionId),
		latestMessage(sessionId) {
			let latest = latestMessages.get(sessionId);
			if (!latest) {
				latest = ctx.db
					.query('messages')
					.withIndex('by_session', (q) => q.eq('sessionId', sessionId))
					.order('desc')
					.first();
				latestMessages.set(sessionId, latest);
			}
			return latest;
		},
		property(propertyId) {
			let property = properties.get(propertyId);
			if (!property) {
				property = ctx.db.get(propertyId);
				properties.set(propertyId, property);
			}
			return property;
		}
	};
}

function latestSessionMessage(lookups: SessionLookups, session: Doc<'conversations'>) {
  return session.lastMessagePreview !== undefined
    ? Promise.resolve(session.lastMessagePreview)
    : lookups.latestMessage(session._id);
}

async function sessionHasStoredMessages(lookups: SessionLookups, session: Doc<'conversations'>) {
	return Boolean(await latestSessionMessage(lookups, session));
}

async function getSessionLatestMessageAt(lookups: SessionLookups, session: Doc<'conversations'>) {
	const latestStoredMessage = await latestSessionMessage(lookups, session);
 return latestStoredMessage?.timestamp ?? session.latestMessageAt;
}

/** The guest wrote last and no admin marked that message as settled. */
function sessionNeedsReply(
	session: Doc<'conversations'>,
	latestMessage: Doc<'messages'> | null
) {
	return inboxNeedsStaff(session, latestMessage);
}

async function sessionMatchesFilters(
	lookups: SessionLookups,
	session: Doc<'conversations'>,
	options: {
		status: SessionStatus;
		adminStatus: AdminStatusFilter;
		empty: EmptyFilter;
		channel: ChannelFilter;
		assignedTo?: string | null;
		messageStartAt?: number;
		messageEndAt?: number;
		now: number;
	}
) {
	if (options.assignedTo !== undefined && (session.assignedAdminEmail ?? null) !== options.assignedTo) return false;
	// Heartbeats are read only for the two filters that ask about them, so other lists don't re-run with them.
	if (options.status === 'active' || options.status === 'inactive') {
		const active = isChatSessionActive(withLastSeen(session, (await lookups.heartbeat(session._id))?.lastSeenAt), options.now);
		if (active !== (options.status === 'active')) return false;
	}
	if (options.channel !== 'all' && session.channel !== options.channel) return false;
	const adminStatus = session.adminStatus ?? 'open';
	if (options.status === 'in_progress' && (session.inboxState ? session.inboxState !== 'processing' :
		sessionNeedsReply(session, await latestSessionMessage(lookups, session)))) return false;
	if (options.adminStatus === 'done' ? adminStatus === 'open' : options.adminStatus !== 'all' && adminStatus !== options.adminStatus) {
		return false;
	}
	if (
		options.status === 'needs_reply' &&
		!sessionNeedsReply(session, await latestSessionMessage(lookups, session))
	) {
		return false;
	}

	const messageCount = getAdminChatMessageCount(session);
	if (options.empty === 'empty') {
		if (messageCount !== 0) return false;
		if (await sessionHasStoredMessages(lookups, session)) return false;
	}
	if (options.empty === 'non_empty') {
		if (messageCount === 0 && !(await sessionHasStoredMessages(lookups, session))) {
			return false;
		}
	}

	if (
		typeof options.messageStartAt === 'number' ||
		typeof options.messageEndAt === 'number'
	) {
		const latestMessageAt = await getSessionLatestMessageAt(lookups, session);
		if (typeof latestMessageAt !== 'number') return false;
		if (
			typeof options.messageStartAt === 'number' &&
			latestMessageAt < options.messageStartAt
		) {
			return false;
		}
		if (
			typeof options.messageEndAt === 'number' &&
			latestMessageAt > options.messageEndAt
		) {
			return false;
		}
	}

	return true;
}

/**
 * Checks a bounded batch of sessions concurrently and returns the matches in input order. The
 * shared lookups memoize each read, so the documents read are the same as checking one at a time.
 */
async function filterMatchingSessions(
	lookups: SessionLookups,
	sessions: Doc<'conversations'>[],
	options: Parameters<typeof sessionMatchesFilters>[2]
) {
	const matches = await Promise.all(
		sessions.map((session) => sessionMatchesFilters(lookups, session, options))
	);
	return sessions.filter((_, index) => matches[index]);
}

/**
 * Cached heads are internal storage, never additional browser response fields. A chat's customer link
 * (who linked it and when) is Customers data for company-wide staff only (pos/customerLinks), never Chats'.
 * `emailThread` holds the private Reply-To capability token and is used only server-side by the email
 * transport. The SMS consent snapshot is consent routing data: only the detail view's SMS composer needs it,
 * and there it comes from the live per-resort consent ledger, never the cached copy.
 */
function adminSessionMetadata(session: Doc<'conversations'>) {
  const { pendingBookingQuote, pendingCancellation, pendingServiceQuote, pendingServiceQuotes, pendingServiceCancellation, confirmedServiceContact, serviceWhatsapp,
    guestTokenHash, customerId, customerLink, emailThread, emailFollowUpConsent, smsConsent, ...metadata } = session;
  void pendingBookingQuote; void pendingCancellation; void pendingServiceQuote; void pendingServiceQuotes; void serviceWhatsapp; void emailThread; void emailFollowUpConsent; void smsConsent;
  void pendingServiceCancellation; void confirmedServiceContact; void guestTokenHash; void customerId; void customerLink;
  delete metadata.lastMessagePreview;
  delete metadata.lastDeliveryStatus;
  delete metadata.lastActivityAt;
  // Search storage only.
  delete metadata.visitorPhoneDigits;
  delete metadata.visitorPhoneLast4;
  // A row saved before the secret-link rule may hold a full address: staff see the same reduced form.
  const currentPath = recordedPagePath(session.currentPath);
  const referrer = recordedReferrer(session.referrer);
  if (currentPath) metadata.currentPath = currentPath;
  else delete metadata.currentPath;
  if (referrer) metadata.referrer = referrer;
  else delete metadata.referrer;
  return metadata;
}

/** The list sends the slim summary only, also for rows still holding a pre-P2-4 full event. */
async function latestSessionDelivery(ctx: QueryCtx, session: Doc<'conversations'>, channel: Doc<'channelEvents'>['channel']) {
  if (session.channel !== channel || channel === 'web') return null;
  const event = session.lastDeliveryStatus !== undefined ? session.lastDeliveryStatus
    : await ctx.db.query('channelEvents').withIndex('by_channel_and_sessionId', q => q.eq('channel', channel).eq('sessionId', session._id)).order('desc').first();
  return event && deliverySummary(event);
}

async function decorateSession(
	ctx: QueryCtx,
	lookups: SessionLookups,
	session: Doc<'conversations'>,
	now: number
) {
	const [
		latestMessage,
		latestLineEvent,
		latestFacebookEvent,
		latestWhatsAppEvent,
		latestInstagramEvent,
		property
	] = await Promise.all([
		latestSessionMessage(lookups, session),
        latestSessionDelivery(ctx, session, 'line'),
        latestSessionDelivery(ctx, session, 'facebook'),
        latestSessionDelivery(ctx, session, 'whatsapp'),
        latestSessionDelivery(ctx, session, 'instagram'),
		session.propertyId ? lookups.property(session.propertyId) : null
	]);

	return {
		...adminSessionMetadata(session),
		messageCount: Math.max(getAdminChatMessageCount(session), latestMessage ? 1 : 0),
		latestMessageAt: latestMessage?.timestamp ?? session.latestMessageAt,
		adminSortAt: getAdminChatSortAt(session),
		propertyName: property?.name,
		latestMessage,
		needsReply: sessionNeedsReply(session, latestMessage),
		latestLineEvent,
		latestFacebookEvent,
		latestWhatsAppEvent,
		latestInstagramEvent,
		isActive: isChatSessionActive(session, now)
	};
}

async function decorateSessions(
	ctx: QueryCtx,
	lookups: SessionLookups,
	sessions: Doc<'conversations'>[],
	now: number
) {
	return await Promise.all(sessions.map((session) => decorateSession(ctx, lookups, session, now)));
}

async function searchSessions(
	ctx: QueryCtx,
	options: {
		query: string;
		cursor: string | null;
		status: SessionStatus;
		adminStatus: AdminStatusFilter;
		empty: EmptyFilter;
		channel: ChannelFilter;
		assignedTo?: string | null;
		messageStartAt?: number;
		messageEndAt?: number;
		propertySlug?: string;
		now: number;
	}
) {
	const normalizedQuery = normalizeAdminSearchText(options.query);
	if (!normalizedQuery) {
		return { sessions: [], continueCursor: null, isDone: true, limited: false, older: false };
	}

	const number = numberSearch(options.query);
	const reads = await searchCandidates(ctx, options.query, normalizedQuery, number);

	const scored = new Map<Id<'conversations'>, number>();
	const bump = (sessionId: Id<'conversations'>, score: number) => {
		scored.set(sessionId, Math.max(scored.get(sessionId) ?? 0, score));
	};
	// A number is answered by phone and contact fields alone, so it never brings up strangers.
	// Digits a guest is called by count too ("Nok2538", "Room 204 guest").
	const holds = (session: Doc<'conversations'>) => !number || numberContactLine(session, number) !== undefined
		|| [session.visitorName, session.visitorUsername].some(value => value?.includes(number.digits));
	for (const session of reads.indexed) bump(session._id, 90);
	for (const session of reads.contacts) if (holds(session)) bump(session._id, 85);
	const terms = number ? [number.digits, ...number.forms, number.digits.slice(-4)] : normalizedQuery.split(' ');
	const lines = new Map<Id<'conversations'>, string>();
	for (const message of reads.messages) {
		if (number && !messageHoldsNumber(message.content, number)) continue;
		bump(message.sessionId, 75);
		if (!lines.has(message.sessionId)) lines.set(message.sessionId, matchingLine(message.content, terms));
	}
	for (const session of reads.newest) {
		// Any part of what a newest chat is saved with finds it too: page, referrer, time zone, language.
		const score = number ? (holds(session) ? 70 : 0)
			: Math.max(typoTolerantContactScore(normalizedQuery, contactSearchText(session)), buildAdminSearchText(session).includes(normalizedQuery) ? 70 : 0);
		if (score > 0) bump(session._id, score);
	}

	const hydrated = (
		await Promise.all(
			Array.from(scored.keys()).map(async (sessionId) => await ctx.db.get(sessionId))
		)
	).filter((session): session is Doc<'conversations'> => Boolean(session));

	const lookups = createSessionLookups(ctx);
	const filtered = await filterMatchingSessions(
		lookups,
		hydrated.filter(
			(session) => !options.propertySlug || session.propertySlug === options.propertySlug
		),
		options
	);

	filtered.sort((a, b) => {
		const scoreDelta = (scored.get(b._id) ?? 0) - (scored.get(a._id) ?? 0);
		if (scoreDelta !== 0) return scoreDelta;
		return getSessionLatestMessageSortAt(b) - getSessionLatestMessageSortAt(a);
	});

	const offset = parseSearchCursor(options.cursor);
	const page = filtered.slice(offset, offset + PAGE_SIZE);
	const nextOffset = offset + PAGE_SIZE;
	const isDone = nextOffset >= filtered.length;
	const rows = await decorateSessions(ctx, lookups, page, options.now);

	return {
		sessions: rows.map((row, index) => {
			const match = matchLine(page[index], normalizedQuery, number, lines.get(page[index]._id));
			return match ? { ...row, match } : row;
		}),
		continueCursor: isDone ? null : searchCursor(nextOffset),
		isDone,
		limited: reads.limited,
		older: reads.older
	};
}

/** Why a chat was found, when its name alone doesn't say: the matching contact or message. */
function matchLine(session: Doc<'conversations'>, query: string, number: NumberSearch | null, message: string | undefined) {
	if (number) return numberContactLine(session, number) ?? message;
	if (message) return message;
	if (normalizeAdminSearchText(session.visitorName).includes(query)) return undefined;
	return [session.visitorEmail, session.visitorPhone, session.visitorContactHandle].find(value => normalizeAdminSearchText(value).includes(query));
}

/**
 * The bounded reads behind one search: the search indexes, the newest chats (typos and parts of a word or
 * number) and, for a number, its own indexes, so an old chat is found as well as a new one.
 */
async function searchCandidates(ctx: QueryCtx, query: string, normalizedQuery: string, number: NumberSearch | null) {
	let contactQuery = normalizedQuery, messageQuery = query;
	if (number) {
		const words = normalizedQuery.split(' ');
		const long = words.filter(word => word.replace(/\D/g, '').length >= 4);
		// Stored "+66…" text and messages typed with spaces are both reached.
		const plus = number.forms.filter(form => /^66[1-9]/.test(form)).map(form => `+${form}`);
		contactQuery = messageQuery = [...new Set([...(long.length ? long : words), ...number.forms, ...plus])].slice(0, 16).join(' ');
	}
	const digits = number?.digits ?? '';
	const byDigits = (form: string) => ctx.db.query('conversations').withIndex('by_visitorPhoneDigits', q => q.eq('visitorPhoneDigits', form)).order('desc').take(PAGE_SIZE + 1);
	const endingLimit = digits.length === 4 ? SEARCH_SESSION_LIMIT : ENDING_READ_LIMIT;

	const [contacts, messages, newest, exact, ending] = await Promise.all([
		ctx.db
			.query('conversations')
			.withSearchIndex('search_adminSearchText', (q) => q.search('adminSearchText', contactQuery))
			.take(SEARCH_SESSION_LIMIT + 1),
		ctx.db
			.query('messages')
			.withSearchIndex('search_content', (q) => q.search('content', messageQuery))
			.take(SEARCH_MESSAGE_LIMIT + 1),
		ctx.db
			.query('conversations')
			.withIndex('by_adminSortAt')
			.order('desc')
			.take(FUZZY_SCAN_LIMIT + 1),
		Promise.all(digits.length >= 7 ? (number?.forms ?? []).map(byDigits) : []).then(rows => rows.flat()),
		digits.length >= 4
			? ctx.db.query('conversations').withIndex('by_visitorPhoneLast4', q => q.eq('visitorPhoneLast4', digits.slice(-4))).order('desc').take(endingLimit + 1)
			: []
	]);

	return {
		contacts: contacts.slice(0, SEARCH_SESSION_LIMIT),
		messages: messages.slice(0, SEARCH_MESSAGE_LIMIT),
		newest: newest.slice(0, FUZZY_SCAN_LIMIT),
		older: newest.length > FUZZY_SCAN_LIMIT,
		indexed: [...exact, ...ending.slice(0, endingLimit).filter(session => session.visitorPhoneDigits?.endsWith(digits))],
		limited: contacts.length > SEARCH_SESSION_LIMIT || messages.length > SEARCH_MESSAGE_LIMIT || ending.length > endingLimit
	};
}

async function listFilteredSessions(
	ctx: QueryCtx,
	options: {
		cursor: string | null;
		status: SessionStatus;
		adminStatus: AdminStatusFilter;
		empty: EmptyFilter;
		channel: ChannelFilter;
		assignedTo?: string | null;
		messageStartAt?: number;
		messageEndAt?: number;
		propertySlug?: string;
		now: number;
	}
) {
	if (
		options.empty === 'empty' &&
		(typeof options.messageStartAt === 'number' || typeof options.messageEndAt === 'number')
	) {
		return { sessions: [], continueCursor: null, nextCursor: null, isDone: true };
	}

	const lookups = createSessionLookups(ctx);
	const parsedCursor = parseFilterCursor(options.cursor);
	let cursor = parsedCursor.sourceCursor;
	let sourceDone = parsedCursor.sourceDone;
    const sourceIndex = parsedCursor.sourceIndex ?? (options.cursor ? 'activity' : options.status === 'needs_reply' ? 'inbox' : 'activity');
	const matched: Doc<'conversations'>[] = [];
	const seen = new Set<Id<'conversations'>>();

	// Dedupes synchronously in input order, checks the remaining rows concurrently, then appends
	// matches in input order, so the page and its overflow keep the source order.
	const addMatches = async (sessions: (Doc<'conversations'> | null)[]) => {
		const candidates: Doc<'conversations'>[] = [];
		for (const session of sessions) {
			if (!session || seen.has(session._id)) continue;
			seen.add(session._id);
			if (options.propertySlug && session.propertySlug !== options.propertySlug) continue;
			candidates.push(session);
		}
		matched.push(...(await filterMatchingSessions(lookups, candidates, options)));
	};

	await addMatches(
		await Promise.all(parsedCursor.overflowIds.map((sessionId) => ctx.db.get(sessionId)))
	);

	if (matched.length < PAGE_SIZE && !sourceDone) {
		const ready = sourceIndex === 'inbox';
        const paginationOpts = { numItems: ready ? PAGE_SIZE : FILTER_SOURCE_PAGE_SIZE, cursor };
		const startAt = options.messageStartAt ?? 0;
		const endAt = options.messageEndAt ?? Number.MAX_SAFE_INTEGER;
		// Convex only allows one paginated query per function invocation. Chats with messages
		// are read from the narrowest index for the filters: resolved/archived chats are few, and a
		// channel filter skips other channels' chats. The remaining filters are checked per row.
		const sparseAdminStatus =
			options.adminStatus === 'resolved' || options.adminStatus === 'archived' ? options.adminStatus : null;
		const page = ready
            ? await ctx.db.query('conversations').withIndex('by_inboxState_and_lastActivityAt', q => q.eq('inboxState', 'needs_staff')).order('desc').paginate(paginationOpts)
            : options.empty !== 'non_empty'
				? await ctx.db
						.query('conversations')
						.withIndex('by_adminSortAt')
						.order('desc')
						.paginate(paginationOpts)
				: sparseAdminStatus
					? await ctx.db
							.query('conversations')
							.withIndex('by_adminStatus_and_latestMessageAt', (q) =>
								q.eq('adminStatus', sparseAdminStatus).gte('latestMessageAt', startAt).lte('latestMessageAt', endAt)
							)
							.order('desc')
							.paginate(paginationOpts)
					: options.channel !== 'all'
						? await ctx.db
								.query('conversations')
								.withIndex('by_channel_and_latestMessageAt', (q) =>
									q
										.eq('channel', options.channel as Doc<'conversations'>['channel'])
										.gte('latestMessageAt', startAt)
										.lte('latestMessageAt', endAt)
								)
								.order('desc')
								.paginate(paginationOpts)
						: await ctx.db
								.query('conversations')
								.withIndex('by_latestMessageAt', (q) =>
									q.gte('latestMessageAt', startAt).lte('latestMessageAt', endAt)
								)
								.order('desc')
								.paginate(paginationOpts);

		cursor = page.continueCursor;
		sourceDone = page.isDone;

		await addMatches(page.page);
	}

	const pageSessions = matched.slice(0, PAGE_SIZE);
	const overflowIds = matched.slice(PAGE_SIZE).map((session) => session._id);
	const hasMore = overflowIds.length > 0 || !sourceDone;
	const continueCursor = hasMore
		? filterCursor({ sourceCursor: cursor, sourceDone, overflowIds, sourceIndex })
		: null;
	return {
		sessions: await decorateSessions(ctx, lookups, pageSessions, options.now),
		continueCursor,
		nextCursor: continueCursor,
		isDone: !hasMore
	};
}

async function assertChatDesk(ctx: QueryCtx) {
	if (!(await canAccessResortDesk(ctx, 'chats'))) refuse('not_authorized', 'Chat desk access required');
}

const QUEUE_COUNT_CAP = 100;

async function countOpenQueue(ctx: QueryCtx, states: Array<'needs_staff' | 'processing' | undefined>) {
	let total = 0;
	for (const state of states) {
		for (const status of [undefined, 'open'] as const) {
			if (total === QUEUE_COUNT_CAP) return total;
			const rows = await ctx.db.query('conversations')
				.withIndex('by_inboxState_and_adminStatus_and_latestMessageAt', q => q
					.eq('inboxState', state).eq('adminStatus', status).gte('latestMessageAt', 0))
				.take(QUEUE_COUNT_CAP - total);
			total += rows.length;
		}
	}
	return total;
}

export const queueCounts = adminQuery({
	// `again` changes nothing here: a screen sends it to ask a failed count as a new read.
	args: { again: v.optional(v.number()) },
	handler: async ctx => {
		if (!(await canAccessResortDesk(ctx, 'chats'))) return null;
		// An open projected chat with no explicit reply state counts as in progress when nobody is waiting.
		const [waiting, inProgress] = await Promise.all([countOpenQueue(ctx, ['needs_staff']), countOpenQueue(ctx, ['processing', undefined])]);
		return { waiting, inProgress };
	}
});

/** At most this many chats can read as online at once. */
const PRESENCE_ROWS = 100;

/**
 * When the guests of the most recently seen chats were last there, newest first: what the lists and the open chat show as
 * online. Asked on its own, as it changes with every heartbeat while the chats don't.
 */
export const lastSeen = adminQuery({
	args: {},
	handler: async ctx => {
		await assertChatDesk(ctx);
		const rows = await ctx.db.query('chatPresence').withIndex('by_lastSeenAt').order('desc').take(PRESENCE_ROWS);
		return rows.map(({ sessionId, lastSeenAt }) => ({ sessionId, lastSeenAt }));
	}
});

export const assignees = adminQuery({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, {paginationOpts}) => {
    await assertChatDesk(ctx);
    return listChatAssignees(ctx, paginationOpts);
  },
});

export const assignSession = adminMutation({
	args: { sessionId: v.id('conversations'), email: v.string(), expectedEmail: v.union(v.string(), v.null()) },
	handler: async (ctx, args) => {
		await assertChatDesk(ctx);
		const session = await ctx.db.get(args.sessionId);
		if (!session || session.adminStatus === 'archived') refuse('refused', 'Chat is unavailable');
		if ((session.assignedAdminEmail ?? null) !== args.expectedEmail) refuse('refused', 'Assignment changed. Review the current assignee.');
		await assertNoPendingStaffSend(ctx, session);
		const email = validStaffEmail(args.email);
		const [grant, branch] = await Promise.all([findStaffGrantByEmail(ctx, email), readBranchByKey(ctx, PRIMARY_BRANCH.key)]);
		if (!eligibleChatAssignee(grant, branch && branch.state !== 'archived' ? branch._id : null)) {
			refuse('refused', 'This teammate does not have access to the chat desk');
		}
		await ctx.db.patch(session._id, { assignedAdminEmail: email });
	}
});

export const listSessions = adminQuery({
	args: {
		// A fresh subscription identity lets the client retry an individual failed page.
		retryKey: v.optional(v.string()),
		paginationOpts: v.optional(paginationOptsValidator),
		status: v.optional(sessionStatusValidator),
		adminStatus: v.optional(adminStatusFilterValidator),
		empty: v.optional(emptyFilterValidator),
		channel: v.optional(channelFilterValidator),
		assignment: v.optional(assignmentFilterValidator),
		messageStartAt: v.optional(v.number()),
		messageEndAt: v.optional(v.number()),
		searchQuery: v.optional(v.string()),
		propertySlug: v.optional(v.string()),
		limit: v.optional(v.number()),
		cursor: v.optional(v.number()),
		now: v.optional(v.number())
	},
	handler: async (ctx, args) => {
		await assertChatDesk(ctx);

		// eslint-disable-next-line convex-queries/no-clock -- presence for a caller that sends no time; the chat list goes on by itself (withLivePresence)
		const now = args.now ?? Date.now();
		const status = args.status ?? 'active';
		const adminStatus = args.adminStatus ?? 'all';
		const empty = args.empty ?? 'non_empty';
		const channel = args.channel ?? 'all';
		const assignedTo = args.assignment === 'mine' ? ctx.admin.email.toLowerCase() : args.assignment === 'unassigned' ? null : undefined;
		const messageStartAt = args.messageStartAt;
		const messageEndAt = args.messageEndAt;
		const searchQuery = args.searchQuery?.trim();
		const paginationOpts = {
			numItems: PAGE_SIZE,
			cursor:
				args.paginationOpts?.cursor ??
				(typeof args.cursor === 'number' ? String(args.cursor) : null)
		};

		if (searchQuery) {
			return await searchSessions(ctx, {
				query: searchQuery,
				cursor: paginationOpts.cursor,
				status,
				adminStatus,
				empty,
				channel,
				assignedTo,
				messageStartAt,
				messageEndAt,
				propertySlug: args.propertySlug,
				now
			});
		}

		return await listFilteredSessions(ctx, {
			cursor: paginationOpts.cursor,
			status,
			adminStatus,
			empty,
			channel,
			assignedTo,
			messageStartAt,
			messageEndAt,
			propertySlug: args.propertySlug,
			now
		});
	}
});

export const getSessionDetail = adminQuery({
	args: { sessionId: v.id('conversations'), now: v.optional(v.number()) },
	handler: async (ctx, args) => {
		await assertChatDesk(ctx);

		// eslint-disable-next-line convex-queries/no-clock -- presence for a caller that sends no time; the open chat goes on by itself (withLivePresence)
		const now = args.now ?? Date.now();
		const session = await ctx.db.get(args.sessionId);
		// Deep links may point at a deleted chat.
		if (!session) return null;

		// The detail view only shows each channel's newest delivery event (`events[0]`), so read one.
		const [lineEvents, facebookEvents, whatsappEvents, instagramEvents, property, replyWindow, latestMessage] = await Promise.all([
			session.channel === 'line'
				? ctx.db
						.query('channelEvents')
						.withIndex('by_channel_and_sessionId', (q) => q.eq('channel', 'line').eq('sessionId', args.sessionId))
						.order('desc')
						.take(DETAIL_CHANNEL_EVENT_LIMIT)
				: [],
			session.channel === 'facebook'
				? ctx.db
						.query('channelEvents')
						.withIndex('by_channel_and_sessionId', (q) => q.eq('channel', 'facebook').eq('sessionId', args.sessionId))
						.order('desc')
						.take(DETAIL_CHANNEL_EVENT_LIMIT)
				: [],
			session.channel === 'whatsapp'
				? ctx.db
						.query('channelEvents')
						.withIndex('by_channel_and_sessionId', (q) => q.eq('channel', 'whatsapp').eq('sessionId', args.sessionId))
						.order('desc')
						.take(DETAIL_CHANNEL_EVENT_LIMIT)
				: [],
			session.channel === 'instagram'
				? ctx.db
						.query('channelEvents')
						.withIndex('by_channel_and_sessionId', (q) => q.eq('channel', 'instagram').eq('sessionId', args.sessionId))
						.order('desc')
						.take(DETAIL_CHANNEL_EVENT_LIMIT)
				: [],
			session.propertyId ? ctx.db.get(session.propertyId) : null,
			getChannelReplyWindow(ctx, session),
			createSessionLookups(ctx).latestMessage(session._id)
		]);

		const [linkedStay, assignedGrant] = await Promise.all([
      readChatLinkedStay(ctx, session._id),
      session.assignedAdminEmail ? findStaffGrantByEmail(ctx, session.assignedAdminEmail) : null,
    ]);

		const smsConsent = session.channel === 'sms' ? (await sessionWithLiveSmsConsent(ctx, session)).smsConsent : undefined;
		const emailFollowUpAddress = session.emailFollowUpConsent?.email === session.visitorEmail ? session.visitorEmail : undefined;
		return {
			session: {
				...adminSessionMetadata(session),
				// A chat app set to “Staff only”: the chat says so and offers no way to hand it to the AI.
				...(await channelAiOn(ctx, session.channel) ? {} : { aiOff: true }),
				...(smsConsent ? { smsConsent } : {}),
				...(emailFollowUpAddress ? { emailFollowUpAddress } : {}),
        assignedStaffName: assignedGrant?.displayName ?? undefined,
				propertyName: property?.name,
				latestMessage,
				latestGuestMessageId: session.latestGuestMessageId ??
					(latestMessage?.role === 'user' ? latestMessage._id : await latestGuestId(ctx, session)),
				messageCount: Math.max(getAdminChatMessageCount(session), latestMessage ? 1 : 0),
				needsReply: sessionNeedsReply(session, latestMessage),
				isActive: isChatSessionActive(session, now)
			},
			replyWindow,
			linkedStay,
			lineEvents,
			facebookEvents,
			whatsappEvents,
			instagramEvents
		};
	}
});

export const settleGuestMessage = adminMutation({
	args: { sessionId: v.id('conversations'), messageId: v.id('messages'), expectedAssignedEmail: v.optional(v.union(v.string(), v.null())) },
	handler: async (ctx, args) => {
		await assertChatDesk(ctx);

		const message = await ctx.db.get(args.messageId);
		if (!message || message.sessionId !== args.sessionId || message.role !== 'user') {
			refuse('not_found', 'Guest message not found');
		}

		const session = await ctx.db.get(args.sessionId);
		if (!session || (session.adminStatus && session.adminStatus !== 'open') ||
			await latestGuestId(ctx, session) !== args.messageId) refuse('refused', 'The chat changed. Review the latest message.');
		if (args.expectedAssignedEmail !== undefined && args.expectedAssignedEmail !== (session.assignedAdminEmail ?? null)) {
			refuse('refused', 'Assignment changed. Review the current assignee.');
		}
		await assertNoPendingStaffSend(ctx, session);
		await finishWithoutReply(ctx, args.sessionId);
		await ctx.db.patch(args.sessionId, { settledGuestMessageId: args.messageId });
		return null;
	}
});

/** Send records read to name a transcript page's replies; older ones than these just say "Staff". */
const SENDER_ATTEMPTS = 100;

/**
 * Who wrote each desk reply on this page. No message carries it: a reply's send record finished at the
 * message's own time, so replies sent before this was shown are named too.
 */
async function replySenders(ctx: QueryCtx, sessionId: Id<'conversations'>, page: Doc<'messages'>[], reader: string) {
	const senders = new Map<Id<'messages'>, { name: string; mine: boolean }>();
	const replies = page.filter(message => message.source === 'admin');
	if (!replies.length) return senders;
	const attempts = await ctx.db.query('adminReplyAttempts').withIndex('by_sessionId', q => q.eq('sessionId', sessionId)).order('desc').take(SENDER_ATTEMPTS);
	const sentAt = new Map(attempts.filter(attempt => attempt.status === 'sent').map(attempt => [attempt.completedAt, attempt.adminEmail]));
	const emails = [...new Set(replies.flatMap(message => sentAt.get(message.timestamp) ?? []))];
	const names = new Map(await Promise.all(emails.map(async email => [email, (await findStaffGrantByEmail(ctx, email))?.displayName ?? email.split('@')[0]] as const)));
	for (const message of replies) {
		const email = sentAt.get(message.timestamp);
		if (email) senders.set(message._id, { name: names.get(email)!, mine: email.toLowerCase() === reader.toLowerCase() });
	}
	return senders;
}

export const listTranscriptMessages = adminQuery({
	args: {
		sessionId: v.id('conversations'),
		paginationOpts: paginationOptsValidator
	},
	handler: async (ctx, args) => {
		await assertChatDesk(ctx);

		// No session read: it is patched by every guest heartbeat, which would rerun this live
		// transcript each time. A deleted chat's messages are removed with it, so it pages empty.
		const found = await ctx.db
			.query('messages')
			.withIndex('by_session', (q) => q.eq('sessionId', args.sessionId))
			.order('desc')
			.paginate(args.paginationOpts);
		const senders = await replySenders(ctx, args.sessionId, found.page, ctx.admin.email);
		return { ...found, page: await Promise.all(found.page.map(async ({ about, ...message }) => ({
			...message, staff: senders.get(message._id),
			about: about && { message: about.message, at: about.at, asked: about.asked, booking: await aboutBooking(ctx, about) },
		}))) };
	}
});

export const setSessionStatus = adminMutation({
	args: { sessionId: v.id('conversations'), status: adminStatusValidator,
		expectedGuestMessageId: v.optional(v.union(v.id('messages'), v.null())) },
	handler: async (ctx, args) => {
		await assertChatDesk(ctx);
		const session = await ctx.db.get(args.sessionId);
		if (!session) refuse('not_found', 'Session not found');

		if (args.status === 'open') await assertNoPendingStaffSend(ctx, session);
		const now = Date.now();
		if (args.status === 'resolved') {
			if (args.expectedGuestMessageId !== undefined &&
				(await latestGuestId(ctx, session) ?? null) !== args.expectedGuestMessageId) {
				refuse('refused', 'A new guest message arrived. Read it before marking No reply needed.');
			}
			await finishWithoutReply(ctx, args.sessionId);
			return null;
		}
		await ctx.db.patch(args.sessionId, {
			adminStatus: args.status === 'open' ? undefined : args.status,
			inboxState: args.status === 'open' ? 'processing' : 'done',
			inboxReason: args.status === 'open' ? 'follow_up' : 'archived',
			staffTask: args.status === 'open' ? (session.staffTask ?? 'Review conversation') : undefined,
			staffTaskDueAt: args.status === 'open' ? session.staffTaskDueAt : undefined,
			staffTaskRevision: (session.staffTaskRevision ?? 0) + 1,
			staffAttentionMessageId: undefined,
			aiPaused: args.status === 'open' ? true : session.keepWithStaff ? true : undefined,
			resolutionSource: undefined,
			inboxSendRequestId: undefined,
			resolvedAt: undefined,
			archivedAt: args.status === 'archived' ? now : undefined
		});
		return null;
	}
});

export const setAiPaused = adminMutation({
	args: { sessionId: v.id('conversations'), paused: v.boolean(), expectedPaused: v.optional(v.boolean()) },
	handler: async (ctx, args) => {
		await assertChatDesk(ctx);
		const { email } = ctx.admin;
		const session = await ctx.db.get(args.sessionId);
		if (!session) refuse('not_found', 'Session not found');

		if (args.expectedPaused !== undefined && args.expectedPaused !== Boolean(session.aiPaused)) {
			refuse('refused', 'AI state changed. Review the current state.');
		}
		if (args.expectedPaused !== undefined && args.paused) await assertNoPendingStaffSend(ctx, session);
		if (!args.paused && !await channelAiOn(ctx, session.channel)) refuse('refused', 'The AI is off for this chat app. Turn it on under Settings, Channels.');
		await changeStaffOwnership(ctx, args.sessionId, email, { paused: args.paused });
		return null;
	}
});

export const setStaffTask = adminMutation({
	args: { sessionId: v.id('conversations'), task: v.union(v.string(), v.null()), dueAt: v.optional(v.union(v.number(), v.null())), expectedRevision: v.optional(v.number()) },
	handler: async (ctx, args) => {
		await assertChatDesk(ctx);
		const { email } = ctx.admin;
		const session = await ctx.db.get(args.sessionId);
		if (!session) refuse('not_found', 'Session not found');
		if (args.expectedRevision !== undefined && args.expectedRevision !== (session.staffTaskRevision ?? 0)) {
			refuse('refused', 'The follow-up changed. Reopen it and try again.');
		}
		const staffTaskRevision = (session.staffTaskRevision ?? 0) + 1;
		if (typeof args.dueAt === 'number' && (!Number.isSafeInteger(args.dueAt) || args.dueAt <= 0 || args.dueAt > 253402300799999)) {
			refuse('refused', 'Enter a valid follow-up due time');
		}
		if (args.task !== null) {
			const task = args.task.trim();
			if (!task || task.length > 300) refuse('refused', 'Enter a follow-up of 1–300 characters');
			await ctx.db.patch(args.sessionId, { staffTask: task, staffTaskRevision, staffTaskDueAt: args.dueAt === null ? undefined : args.dueAt ?? session.staffTaskDueAt,
				inboxState: session.inboxSendError ? 'needs_staff' : 'processing',
				inboxReason: session.inboxSendError ? 'send_failed' : session.inboxReason === 'sending' ? 'sending' : 'follow_up',
				adminStatus: undefined, resolvedAt: undefined, aiPaused: true, assignedAdminEmail: email });
		} else {
			await ctx.db.patch(args.sessionId, { staffTask: undefined, staffTaskDueAt: undefined, staffTaskRevision });
			// Task edits must not finish a reply before the channel confirms it.
			if (session.inboxReason === 'sending') return null;
			const guestId = await latestGuestId(ctx, session);
			if (!session.inboxHandoff && !session.inboxSendError && guestId === session.answeredGuestMessageId && session.inboxReason !== 'send_failed') {
				await answerAccepted(ctx, { sessionId: args.sessionId, replyToMessageId: guestId,
					messageId: session.resolutionMessageId, source: 'staff', outcome: 'answered' });
			} else {
				await ctx.db.patch(args.sessionId, { inboxState: 'needs_staff', inboxReason: session.inboxReason === 'send_failed' ? 'send_failed' : session.inboxHandoff ? 'handoff' : 'staff_reply' });
			}
		}
		return null;
	}
});

export const setKeepWithStaff = adminMutation({
	args: { sessionId: v.id('conversations'), keep: v.boolean() },
	handler: async (ctx, args) => {
		await assertChatDesk(ctx);
		const { email } = ctx.admin;
		const session = await ctx.db.get(args.sessionId);
		if (!session) refuse('not_found', 'Session not found');
		await changeStaffOwnership(ctx, args.sessionId, email, { keep: args.keep });
		return null;
	}
});

export const deleteSessionChildren = internalMutation({
	args: { sessionId: v.id('conversations') },
	handler: async (ctx, args) => {
		if (!(await deleteSessionChildrenBatch(ctx, args.sessionId))) {
			await ctx.scheduler.runAfter(0, internal.messaging.adminChat.deleteSessionChildren, args);
		}
		return null;
	}
});

/** Hard-deletes an archived chat and (in batches) its transcript and interactions. Webhook logs are kept. */
export const deleteArchivedSession = adminMutation({
	args: { sessionId: v.id('conversations') },
	handler: async (ctx, args) => {
		await assertChatDesk(ctx);
		const session = await ctx.db.get(args.sessionId);
		if (!session) refuse('not_found', 'Session not found');
		if (session.adminStatus !== 'archived') refuse('refused', 'Archive the chat before deleting it');

		await ctx.db.delete(args.sessionId);
		if (!(await deleteSessionChildrenBatch(ctx, args.sessionId))) {
			await ctx.scheduler.runAfter(0, internal.messaging.adminChat.deleteSessionChildren, args);
		}
		return null;
	}
});

/** Aggregated samples for the resort desk; no guest identities or message content leave this query. */
export const chatQuality = adminQuery({
  args: {},
  handler: async ctx => {
    if (!(await canAccessResortDesk(ctx, 'chats'))) refuse('not_authorized', 'Chat desk access required');
    return readChatQuality(ctx);
  },
});

export const reviewAnswerEvidence = adminMutation({
  args: { messageId: v.id('messages'), supported: v.boolean() },
  handler: async (ctx, args) => {
    if (!(await canAccessResortDesk(ctx, 'chats'))) refuse('not_authorized', 'Chat desk access required');
    const event = await ctx.db.query('channelEvents').withIndex('by_assistantMessageId', q => q.eq('assistantMessageId', args.messageId)).unique();
    if (!event || event.status !== 'replied' || event.responseOutcome !== 'answered') refuse('refused', 'This answer has no completed automation record to review.');
    await ctx.db.patch(event._id, { evidenceReview: args.supported });
  },
});
