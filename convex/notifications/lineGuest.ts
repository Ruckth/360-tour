/**
 * Get updates on LINE, on the booking success page and My trip, and what the settings page shows about LINE.
 */
import { v } from 'convex/values';
import type { QueryCtx } from '../_generated/server';
import { internalAction, internalMutation, publicMutation, publicQuery, staffAction, staffQuery } from '../auth/model';
import { stayByCapability, type GuestCapability } from '../bookings/model';
import { runtimeEnv } from '../lib/env';
import { enforceRateLimit, fetchLinePushQuota, rateLimitReached } from '../messaging/model';
import { getEffectiveSettings } from '../settings/model';
import { messageLanguage } from '../shared/guestProfileOptions';
import { lineCodeUrl } from '../shared/notifications/staff';
import { refuse } from '../shared/refuse';
import { resolveLineAccount } from '../shared/socialAccounts';
import { resortTodayIso } from '../shared/time';
import { isErased } from './model';
import { resendAfterBlock, stayLine } from './private/line/guest';
import { bookingLink, contactChangedSince, createGuestCode, guestLineAllowed, lineAccountReady, lineBlocked } from './private/line/links';

/** New codes one booking may have in an hour. */
const CODES_AN_HOUR = 6, CODES_A_DAY = 10;

const capability = v.union(v.object({ bookingId: v.string(), accessToken: v.string() }), v.object({ token: v.string() }));

/** The stay this page may link a LINE to, and the resort's LINE ID; null when it offers nothing. */
async function offered(ctx: QueryCtx, page: GuestCapability) {
	// First the owner's choice: with LINE off, a page reads nothing more and shows nothing.
	if (!await guestLineAllowed(ctx) || !lineAccountReady(undefined)) return null;
	const lineId = (await getEffectiveSettings(ctx)).lineId.trim();
	const found = lineId ? await stayByCapability(ctx, page) : null;
	if (!found) return null;
	const { stay, since } = found;
	if (stay.status !== 'confirmed' && stay.status !== 'pending') return null;
	if (stay.guestEmailsOff || stay.checkOut < resortTodayIso() || await isErased(ctx, stay)) return null;
	// Staff gave the booking other details since this page was handed out: whoever holds it may not be the guest.
	if (await contactChangedSince(ctx, stay, since)) return null;
	return { stay, lineId };
}

export const offer = publicQuery({
	reason: 'The success page and My trip show the LINE button: capability checked (access token or trip link); answers only whether to show it and whether a LINE is linked.',
	args: { page: capability },
	// `linkedAt`: tells the page that the code it showed has been used, also when another LINE was linked before.
	returns: v.union(v.null(), v.object({ linked: v.boolean(), linkedAt: v.union(v.number(), v.null()) })),
	handler: async (ctx, { page }) => {
		const found = await offered(ctx, page);
		return found && { linked: (await stayLine(ctx, found.stay)).ok, linkedAt: (await bookingLink(ctx, found.stay._id))?.linkedAt ?? null };
	},
});

export const makeCode = publicMutation({
	reason: 'A guest with the booking’s success page or My trip link makes a one-time code to link their LINE; rate limited per booking.',
	args: { page: capability, locale: messageLanguage },
	returns: v.object({ url: v.string(), code: v.string() }),
	handler: async (ctx, { page, locale }) => {
		const found = await offered(ctx, page);
		if (!found) refuse('refused', 'LINE updates are not available for this booking.');
		const day = `line-code-day:${found.stay._id}`;
		if (await rateLimitReached(ctx, day, CODES_A_DAY)) refuse('line_codes_day', 'No more codes for this booking today. Please try again tomorrow, or write to us.');
		await enforceRateLimit(ctx, `line-code:${found.stay._id}`, CODES_AN_HOUR, 60 * 60_000);
		await enforceRateLimit(ctx, day, CODES_A_DAY, 24 * 60 * 60_000);
		const { text } = await createGuestCode(ctx, found.stay, locale);
		return { url: lineCodeUrl(found.lineId, text), code: text };
	},
});

/** The one reply to a chat that sent a booking's code, or STOP. A reply costs nothing of the month's messages. */
export const answer = internalAction({
	args: { replyToken: v.string(), accountId: v.optional(v.string()), text: v.string() },
	returns: v.boolean(),
	handler: async (_ctx, { replyToken, accountId, text }) => {
		const account = resolveLineAccount(accountId, runtimeEnv());
		if (!account.ok) return false;
		try {
			const response = await fetch('https://api.line.me/v2/bot/message/reply', {
				method: 'POST', headers: { authorization: `Bearer ${account.token}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(15_000),
				body: JSON.stringify({ replyToken, messages: [{ type: 'text', text }] }),
			});
			if (!response.ok) console.warn('LINE did not take an answer to a guest:', response.status);
			return response.ok;
		} catch {
			console.warn('Could not answer a guest in LINE');
			return false;
		}
	},
});

/** Tells the LINE a booking's messages went to that another one has them now. Once; it names nothing. */
export const moved = internalAction({
	args: { to: v.string(), accountId: v.optional(v.string()), text: v.string() },
	returns: v.null(),
	handler: async (_ctx, { to, accountId, text }) => {
		const account = resolveLineAccount(accountId, runtimeEnv());
		if (!account.ok) return null;
		try {
			const response = await fetch('https://api.line.me/v2/bot/message/push', {
				method: 'POST', headers: { authorization: `Bearer ${account.token}`, 'content-type': 'application/json', 'x-line-retry-key': crypto.randomUUID() }, signal: AbortSignal.timeout(15_000),
				body: JSON.stringify({ to, messages: [{ type: 'text', text }] }),
			});
			if (!response.ok) console.warn('LINE did not take the word that updates moved:', response.status);
		} catch {
			console.warn('Could not tell a guest in LINE that updates moved');
		}
		return null;
	},
});

/** Somebody blocked our account: what LINE took just before goes by the next app, and LINE ends. */
export const blocked = internalMutation({
	args: { lineUserId: v.string(), accountId: v.optional(v.string()), at: v.number() },
	returns: v.null(),
	handler: async (ctx, signal) => {
		// In this order: after the stop is noted their chat is nobody's LINE any more.
		await resendAfterBlock(ctx, signal);
		await lineBlocked(ctx, signal);
		return null;
	},
});

/** For the settings page: whether LINE is set up for guests, and why not. Who may change Settings may see it. */
export const state = staffQuery({
	capability: 'manageTeam', args: {},
	returns: v.object({ ready: v.boolean(), missing: v.union(v.null(), v.literal('account'), v.literal('line_id')), allowed: v.boolean() }),
	handler: async (ctx) => {
		const missing = !lineAccountReady(undefined) ? 'account' as const : !(await getEffectiveSettings(ctx)).lineId.trim() ? 'line_id' as const : null;
		return { ready: missing === null, missing, allowed: await guestLineAllowed(ctx) };
	},
});

/** This month's free messages left, asked of LINE; `left` is null on a plan without a limit, or when LINE can't say. */
export const quota = staffAction({
	capability: 'manageTeam', args: {},
	returns: v.object({ state: v.union(v.literal('limited'), v.literal('unlimited'), v.literal('unknown')), left: v.union(v.number(), v.null()), limit: v.union(v.number(), v.null()) }),
	handler: async () => {
		const unknown = { state: 'unknown' as const, left: null, limit: null };
		if (!lineAccountReady(undefined)) return unknown;
		try {
			const found = await fetchLinePushQuota({});
			if (found.state === 'limited') return { state: 'limited' as const, left: found.remaining, limit: found.limit };
			return found.state === 'unlimited' ? { state: 'unlimited' as const, left: null, limit: null } : unknown;
		} catch {
			return unknown;
		}
	},
});
