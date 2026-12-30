// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import { asAdmin, createChatHarness, createHarness } from '../testing/harness';

/** A connected chat app answers by itself only after the owner switched that on. */
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function world() {
	const t = createHarness(convexTest);
	const owner = await asAdmin(t);
	const write = async (text: string, key = text) => {
		await t.mutation(internal.messaging.ingress.accept, { channel: 'line', events: [{ eventKey: `message:${key}`, eventType: 'message', recipient: 'Usample', replyToken: 'r', messageText: text, sourceType: 'user', eventTimestamp: Date.now() }] });
		return await t.run(async (ctx) => ({ event: (await ctx.db.query('channelEvents').order('desc').first())!, session: (await ctx.db.query('conversations').first())! }));
	};
	return { t, owner, write };
}

describe('the switch of a chat app', () => {
	it('not set: staff only. The line waits for staff and no reply is started', async () => {
		const { write, owner } = await world();
		const { event, session } = await write('Is there a gym?');
		expect([event.status, session.inboxState, session.inboxReason, session.aiPaused]).toEqual(['ignored', 'needs_staff', 'staff_reply', undefined]);
		expect(await owner.query(api.settings.settings.channelAi, {})).toEqual({ line: false, whatsapp: false, facebook: false, instagram: false });
	});

	it('“AI answers” for one app lets it answer there, and “Staff only” stops it again, also for a line already waiting', async () => {
		const { t, write, owner } = await world();
		await owner.mutation(api.settings.settings.setChannelAi, { channel: 'line', ai: true });
		const { event } = await write('Is there a gym?');
		expect(event.status).toBe('received');
		await owner.mutation(api.settings.settings.setChannelAi, { channel: 'line', ai: false });
		expect(await t.mutation(internal.messaging.worker.claim, { eventId: event._id, token: 'x' })).toBeNull();
		const after = await t.run(async (ctx) => ({ event: (await ctx.db.get(event._id))!, session: (await ctx.db.query('conversations').first())! }));
		expect([after.event.status, after.session.inboxState]).toEqual(['ignored', 'needs_staff']);
	});

	it('the chat says the app is staff only and the AI cannot be resumed on it', async () => {
		const { write, owner } = await world();
		const { session } = await write('Is there a gym?');
		const chat = () => owner.query(api.messaging.adminChat.getSessionDetail, { sessionId: session._id });
		expect((await chat())?.session.aiOff).toBe(true);
		await expect(owner.mutation(api.messaging.adminChat.setAiPaused, { sessionId: session._id, paused: false })).rejects.toThrow('The AI is off for this chat app');
		await owner.mutation(api.settings.settings.setChannelAi, { channel: 'line', ai: true });
		expect((await chat())?.session.aiOff).toBeUndefined();
	});

	it('names META_APP_ID in the setup check, set or not, never its value', async () => {
		const { owner } = await world();
		vi.stubEnv('META_APP_ID', '1234567890');
		expect((await owner.query(api.settings.settings.serverConfig, {})).META_APP_ID).toBe(true);
		expect(JSON.stringify(await owner.query(api.settings.settings.setupChecklist, {}))).not.toContain('1234567890');
		expect((await owner.query(api.settings.settings.setupChecklist, {})).metaAppId).toBe(true);
	});
});

describe('an app nobody has chosen for', () => {
	/** A line the AI answered before the release. */
	const answered = (t: Awaited<ReturnType<typeof world>>['t']) => t.run((ctx) => ctx.db.insert('channelEvents', {
		channel: 'line', eventKey: 'message:before', eventType: 'message', status: 'replied', replyMode: 'ai', processingStartedAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now(),
	}));
	const saved = (t: Awaited<ReturnType<typeof world>>['t']) => t.run(async (ctx) => (await ctx.db.query('siteSettings').first())?.channelAi);

	it('goes on answering where the AI has answered before, menu buttons included, and writes that down', async () => {
		const { t, owner, write } = await world();
		const old = await answered(t);
		expect(await owner.query(api.settings.settings.channelAi, {})).toEqual({ line: true, whatsapp: false, facebook: false, instagram: false });
		expect((await owner.query(api.settings.settings.setupChecklist, {})).channelsAi.line).toBe(true);
		const { event } = await write('Is there a gym?');
		expect(event.status).toBe('received');
		expect(await saved(t)).toEqual({ line: true });
		await t.run((ctx) => ctx.db.delete(old));
		expect((await owner.query(api.settings.settings.channelAi, {})).line).toBe(true);
	});

	it('is written down by the daily clean-up too, so a quiet app never turns to staff only by itself', async () => {
		const { t } = await world();
		await answered(t);
		await t.mutation(internal.messaging.maintenance.purgeChannelEvents, {});
		expect(await saved(t)).toEqual({ line: true });
	});

	it('stays with what the owner chose', async () => {
		const { t, owner, write } = await world();
		await answered(t);
		await owner.mutation(api.settings.settings.setChannelAi, { channel: 'line', ai: false });
		expect((await write('Is there a gym?')).event.status).toBe('ignored');
		expect(await saved(t)).toEqual({ line: false });
	});
});

describe('“Staff only” chosen while a reply is being written', () => {
	const realTimeout = setTimeout;
	let sent: string[], during: (() => Promise<unknown>) | undefined;
	beforeEach(() => {
		vi.setSystemTime(new Date('2026-11-13T06:00:00Z'));
		vi.stubEnv('QUIET_MS', '0'); vi.stubEnv('FACEBOOK_ACCESS_TOKEN', 'fixture-token'); vi.stubEnv('AI_API_KEY', 'fixture-key'); vi.stubEnv('AI_API_BASE_URL', 'https://ai.example.test/v1');
		sent = []; during = undefined;
		vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
			const body = init?.body ? JSON.parse(String(init.body)) as { message?: { text?: string } } : {};
			if (!String(url).startsWith('https://ai.example.test')) {
				if (body.message?.text) sent.push(body.message.text);
				return new Response(body.message ? JSON.stringify({ message_id: `mid.${sent.length}` }) : '{}');
			}
			await during?.();
			return new Response(JSON.stringify({ choices: [{ message: { content: 'The answer [[ANSWERED]]' } }] }));
		}));
		vi.spyOn(console, 'info').mockImplementation(() => {});
		vi.spyOn(console, 'warn').mockImplementation(() => {});
	});
	afterEach(() => { vi.clearAllTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

	async function chat() {
		const t = await createChatHarness(convexTest);
		const owner = await asAdmin(t);
		await t.mutation(internal.messaging.ingress.accept, { channel: 'facebook', events: [{ eventKey: 'm1', recipient: 'PSID-sample', eventType: 'message', messageText: 'Is there a gym?', eventTimestamp: Date.now() }] });
		const off = () => owner.mutation(api.settings.settings.setChannelAi, { channel: 'facebook', ai: false });
		const state = () => t.run(async (ctx) => (await ctx.db.query('conversations').first())!.inboxState);
		return { t, off, state };
	}

	it('no line of the AI goes out after it, and the chat waits for staff', async () => {
		const { t, off, state } = await chat();
		during = off;
		for (let elapsed = 0; elapsed < 8_000; elapsed += 100) {
			vi.advanceTimersByTime(100);
			await t.finishInProgressScheduledFunctions();
			await new Promise((resolve) => realTimeout(resolve, 1));
		}
		expect(sent).toEqual([]);
		expect(await state()).toBe('needs_staff');
	}, 30_000);

	it('a prepared reply waiting for another try is withheld, and the chat waits for staff', async () => {
		const { t, off, state } = await chat();
		const event = await t.run(async (ctx) => (await ctx.db.query('channelEvents').first())!);
		await t.run((ctx) => ctx.db.patch(event._id, { status: 'received', responseText: 'Yes', responseModel: 'test', dispatchState: 'prepared', attempts: 1, nextAttemptAt: undefined }));
		await off();
		await t.mutation(internal.messaging.worker.claim, { eventId: event._id, token: 'x' });
		expect(await state()).toBe('needs_staff');
	});
});
