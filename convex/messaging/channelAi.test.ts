// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import { asAdmin, createHarness } from '../testing/harness';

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
