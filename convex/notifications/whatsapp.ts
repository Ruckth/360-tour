import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { internalAction, internalMutation, internalQuery, staffAction, staffMutation, staffQuery } from '../auth/model';
import { guestSiteBase } from '../bookings/model';
import { runtimeEnv } from '../lib/env';
import { enforceRateLimit, graphSend, graphUrl } from '../messaging/model';
import { refuse } from '../shared/refuse';
import { DAY_MS } from '../shared/time';
import { stopOf, whatsappNumber } from './private/stops';
import { textApproved } from './private/whatsapp/approved';
import { sendCode } from './private/whatsapp/codes';
import { askForTexts, readTemplates, type TextRow } from './private/whatsapp/meta';
import { claimSend, finishSend, settleSend, type Answer } from './private/whatsapp/sending';
import { setupRow, whatsappKeys, whatsappSetup } from './private/whatsapp/setup';
import { ALL_TEXTS, buttonOf, ourWording, sampleValues, sendBody, textByName, textName } from './private/whatsapp/template';
import { BUTTONS, FOOTER, TEXTS, type Text } from './private/whatsapp/texts';

/**
 * WhatsApp for booking messages: the one request per message, the texts Meta approves, and the owner's page about
 * both. No argument, answer or log here holds a guest's number or message, and Meta's words become codes.
 */
const sendArgs = { sendId: v.id('whatsappSends') };
const language = v.union(v.literal('en'), v.literal('de'), v.literal('fr'), v.literal('th'));

export const claim = internalMutation({ args: sendArgs, handler: async (ctx, { sendId }) => await claimSend(ctx, sendId) });

export const finish = internalMutation({
	args: { ...sendArgs, answer: v.union(v.object({ state: v.literal('sent'), providerMessageId: v.optional(v.string()) }), v.object({ state: v.literal('failed'), code: v.string() }), v.object({ state: v.literal('unsure') })) },
	returns: v.null(),
	handler: async (ctx, { sendId, answer }) => {
		await finishSend(ctx, sendId, answer);
		// A text was paused or changed at Meta since we last looked.
		if (answer.state === 'failed' && answer.code === 'text_refused') await ctx.scheduler.runAfter(0, internal.notifications.whatsapp.readTexts, {});
		return null;
	},
});

export const settle = internalMutation({
	args: sendArgs, returns: v.null(),
	handler: async (ctx, { sendId }) => { await settleSend(ctx, sendId); return null; },
});

/** One request to Meta, never repeated: without an answer it may have gone out. */
async function deliver(body: object): Promise<Answer> {
	const keys = whatsappKeys();
	if (!keys.ok) return { state: 'failed', code: keys.code };
	const answer = await graphSend(graphUrl('whatsapp', runtimeEnv(), `${keys.pathId}/messages`), keys.token, body);
	if (answer.state === 'sent') return { state: 'sent', ...(answer.providerMessageId ? { providerMessageId: answer.providerMessageId } : {}) };
	return answer.state === 'rejected' ? { state: 'failed', code: sendCode(answer.code, answer.status) } : { state: 'unsure' };
}

export const send = internalAction({
	args: sendArgs, returns: v.null(),
	handler: async (ctx, { sendId }) => {
		const body = await ctx.runMutation(internal.notifications.whatsapp.claim, { sendId });
		if (body) await ctx.runMutation(internal.notifications.whatsapp.finish, { sendId, answer: await deliver(body) });
		return null;
	},
});

// ---------------------------------------------------------------------------------------------
// The texts at Meta.

const textRow = v.object({
	name: v.string(), language, state: v.union(v.literal('waiting'), v.literal('approved'), v.literal('refused'), v.literal('changed')), code: v.optional(v.string()), wording: v.string(),
});
/** Far more than the texts we have, old versions included. */
const TEXT_ROWS = 500;
/** A text just sent may not be in Meta's list yet. */
const FRESH_MS = 10 * 60_000;

async function saveText(ctx: MutationCtx, account: string, row: TextRow, now: number, before?: Doc<'whatsappTexts'> | null) {
	const known = before ?? await ctx.db.query('whatsappTexts').withIndex('by_account_and_name_and_language', (q) => q.eq('account', account).eq('name', row.name).eq('language', row.language)).unique();
	if (!known) await ctx.db.insert('whatsappTexts', { account, ...row, updatedAt: now });
	else if (known.state !== row.state || known.code !== row.code || known.wording !== row.wording) await ctx.db.patch(known._id, { state: row.state, code: row.code, wording: row.wording, updatedAt: now });
}

async function saveSetup(ctx: MutationCtx, account: string, change: Partial<Pick<Doc<'whatsappSetup'>, 'readAt' | 'code' | 'askedAt'>>, now: number) {
	const row = await setupRow(ctx, account);
	if (row) await ctx.db.patch(row._id, { ...change, updatedAt: now });
	else await ctx.db.insert('whatsappSetup', { account, ...change, updatedAt: now });
}

export const textAsked = internalMutation({
	args: { account: v.string(), row: textRow }, returns: v.null(),
	handler: async (ctx, { account, row }) => { await saveText(ctx, account, row, Date.now()); return null; },
});

/** What Meta has now, or why it could not be read: then what we knew still counts for a while. */
export const textsRead = internalMutation({
	args: { account: v.string(), rows: v.union(v.null(), v.array(textRow)), code: v.optional(v.string()) }, returns: v.null(),
	handler: async (ctx, { account, rows, code }) => {
		const now = Date.now();
		await saveSetup(ctx, account, rows && !code ? { readAt: now, code: undefined } : { code }, now);
		if (!rows) return null;
		const key = (row: { name: string; language: string }) => `${row.name} ${row.language}`;
		const known = new Map((await ctx.db.query('whatsappTexts').withIndex('by_account_and_name_and_language', (q) => q.eq('account', account)).take(TEXT_ROWS)).map((row) => [key(row), row]));
		for (const row of rows) { await saveText(ctx, account, row, now, known.get(key(row)) ?? null); known.delete(key(row)); }
		// Not at Meta any more, or a version the app no longer has. A text Meta did not take stays, with the reason.
		for (const row of known.values()) {
			const kept = textByName(row.name) && (row.code?.startsWith('meta_') || (row.state === 'waiting' && now - row.updatedAt < FRESH_MS));
			if (!kept) await ctx.db.delete(row._id);
		}
		return null;
	},
});

/** Whether the owner ever sent our texts to this account. Until then nothing here talks to Meta. */
export const asked = internalQuery({ args: { account: v.string() }, returns: v.boolean(), handler: async (ctx, { account }) => await setupRow(ctx, account) !== null });

/** Every hour (crons.ts), when a send was refused for its text, and when the owner asks. */
export const readTexts = internalAction({
	args: {}, returns: v.null(),
	handler: async (ctx) => {
		const keys = whatsappKeys();
		if (!keys.ok || !await ctx.runQuery(internal.notifications.whatsapp.asked, { account: keys.account })) return null;
		const read = await readTemplates(keys, guestSiteBase());
		await ctx.runMutation(internal.notifications.whatsapp.textsRead, { account: keys.account, ...(read.ok ? { rows: read.rows } : { rows: null, code: read.code }) });
		return null;
	},
});

/** Started by the owner's button only. */
export const askTexts = internalAction({
	args: {}, returns: v.null(),
	handler: async (ctx) => {
		const keys = whatsappKeys(), site = guestSiteBase();
		if (!keys.ok) return null;
		const { account } = keys, read = await readTemplates(keys, site);
		if (!read.ok) { await ctx.runMutation(internal.notifications.whatsapp.textsRead, { account, rows: null, code: read.code }); return null; }
		await ctx.runMutation(internal.notifications.whatsapp.textsRead, { account, rows: read.rows });
		const done = await askForTexts(keys, site, read.rows, async (row) => { await ctx.runMutation(internal.notifications.whatsapp.textAsked, { account, row }); });
		if (!done.ok) await ctx.runMutation(internal.notifications.whatsapp.textsRead, { account, rows: null, code: done.code });
		return null;
	},
});

/** How long the row of a send stays: a guest may say stop long after, without showing their number. */
const SENDS_KEPT_MS = 400 * DAY_MS;
const PURGE_BATCH = 200;
export const purge = internalMutation({
	args: {}, returns: v.null(),
	handler: async (ctx) => {
		const old = await ctx.db.query('whatsappSends').withIndex('by_creation_time', (q) => q.lt('_creationTime', Date.now() - SENDS_KEPT_MS)).take(PURGE_BATCH);
		for (const row of old) await ctx.db.delete(row._id);
		if (old.length === PURGE_BATCH) await ctx.scheduler.runAfter(0, internal.notifications.whatsapp.purge, {});
		return null;
	},
});

// ---------------------------------------------------------------------------------------------
// The owner's page.

/** What is set up and what is missing, and where each text stands. No key, account id or number is returned. */
export const overview = staffQuery({
	capability: 'manageTeam',
	args: {},
	handler: async (ctx) => {
		const keys = whatsappKeys(), setup = await whatsappSetup(ctx), site = guestSiteBase();
		const own = keys.ok ? await setupRow(ctx, keys.account) : null;
		const known = keys.ok ? await ctx.db.query('whatsappTexts').withIndex('by_account_and_name_and_language', (q) => q.eq('account', keys.account)).take(TEXT_ROWS) : [];
		const byKey = new Map(known.map((text) => [`${text.name} ${text.language}`, text]));
		// Without the site's https address, a text with a page of ours can't be asked for.
		const rows = ALL_TEXTS.map(({ id, language: locale }) => ({ id, locale, saved: byKey.get(`${textName(id)} ${locale}`), wording: ourWording(id, locale, site) }));
		return {
			code: setup.ok ? null : setup.code, keys: keys.ok,
			/** `readAt`: when Meta last told us where the texts stand. `checkedAt`: when we last heard anything, also a no. */
			askedAt: own?.askedAt ?? null, readAt: own?.readAt ?? null, checkedAt: own?.updatedAt ?? null, readCode: own?.code ?? null,
			/** How many the owner's button would send now: those Meta doesn't have, or did not take. */
			missing: rows.filter(({ saved, wording }) => wording !== null && (!saved || saved.code?.startsWith('meta_'))).length,
			texts: rows.map(({ id, locale, saved, wording }) => {
				const text: Text = TEXTS[id], button = buttonOf(id, locale), values = sampleValues(id, locale).values, current = saved && saved.wording === wording;
				return {
					id, language: locale, name: textName(id),
					state: wording === null ? 'no_site' as const : !saved ? 'not_sent' as const : current ? saved.state : 'changed' as const, code: current ? saved.code ?? null : null,
					body: text.body[locale].replace(/\{\{(\w+)\}\}/g, (_match, name: string) => values[name]), footer: FOOTER[locale], button: button ? BUTTONS[button][locale] : null,
				};
			}),
		};
	},
});

/** One press at a time: the texts go one after the other. */
const ASK_AGAIN_MS = 5 * 60_000;
const READS_A_MINUTE = 3, TESTS_A_MINUTE = 5;

/** Sends every text Meta doesn't have yet for approval. Nothing goes to a guest. */
export const askApproval = staffMutation({
	capability: 'manageTeam', args: {}, returns: v.null(),
	handler: async (ctx) => {
		const keys = whatsappKeys(), now = Date.now();
		if (!keys.ok) refuse('refused', 'Set up WhatsApp first.');
		const row = await setupRow(ctx, keys.account);
		// A code: the last press ended early, so what is left can go now.
		if (row?.askedAt !== undefined && row.code === undefined && now - row.askedAt < ASK_AGAIN_MS) refuse('refused', 'The texts are on their way to Meta. Try again in 5 minutes.');
		await saveSetup(ctx, keys.account, { askedAt: now, code: undefined }, now);
		// Those Meta did not take go again: not sent until it answers, so the page can say how far it is.
		const refused = await ctx.db.query('whatsappTexts').withIndex('by_account_and_state', (q) => q.eq('account', keys.account).eq('state', 'refused')).take(TEXT_ROWS);
		for (const text of refused) if (text.code?.startsWith('meta_')) await ctx.db.delete(text._id);
		await ctx.scheduler.runAfter(0, internal.notifications.whatsapp.askTexts, {});
		return null;
	},
});

/** Reads again now where the texts stand. */
export const readAgain = staffMutation({
	capability: 'manageTeam', args: {}, returns: v.null(),
	handler: async (ctx) => {
		await enforceRateLimit(ctx, `whatsapp-texts:${ctx.staff.email}`, READS_A_MINUTE, 60_000);
		await ctx.scheduler.runAfter(0, internal.notifications.whatsapp.readTexts, {});
		return null;
	},
});

export const prepareTest = internalMutation({
	args: { by: v.string(), phone: v.string(), text: v.string(), language }, 
	handler: async (ctx, { by, phone, text, language: locale }): Promise<{ code: string } | { code: null; body: Record<string, unknown> }> => {
		await enforceRateLimit(ctx, `whatsapp-test:${by}`, TESTS_A_MINUTE, 60_000);
		const setup = await whatsappSetup(ctx), id = textByName(text), to = whatsappNumber(phone);
		if (!setup.ok) return { code: setup.code };
		if (!to) return { code: 'bad_number' };
		if (await stopOf(ctx, 'whatsapp', to)) return { code: 'guest_stopped' };
		if (!id || !await textApproved(ctx, setup.account, id, locale)) return { code: 'no_text' };
		return { code: null, body: { messaging_product: 'whatsapp', recipient_type: 'individual', to, ...sendBody(id, locale, sampleValues(id, locale)) } };
	},
});

/** One approved text with an invented guest's details, to a number the owner types. The number is not kept. */
export const sendTest = staffAction({
	capability: 'manageTeam',
	args: { phone: v.string(), text: v.string(), language }, returns: v.object({ ok: v.boolean(), code: v.union(v.null(), v.string()) }),
	handler: async (ctx, args): Promise<{ ok: boolean; code: string | null }> => {
		const test = await ctx.runMutation(internal.notifications.whatsapp.prepareTest, { by: ctx.staff.email, ...args });
		if (test.code !== null) return { ok: false, code: test.code };
		const answer = await deliver(test.body);
		return answer.state === 'sent' ? { ok: true, code: null } : { ok: false, code: answer.state === 'failed' ? answer.code : 'no_answer' };
	},
});
