import { respondTest } from './testing/turn.test-support';
// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import { claudeSays, stubClaude } from './testing/claude.test-support';
import { createHarness, asAdmin } from './testing/harness';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('unknown-question loop is preserved', () => {
  it('records unknown questions and returns the safe fallback from the concierge engine', async () => {
    stubClaude();
    vi.stubGlobal('fetch', vi.fn(async () => claudeSays({ text: '[[UNKNOWN]]' })));
    const t = createHarness(convexTest);
    const { sessionId, guestToken } = await t.mutation(api.messaging.chat.createSession, { channel: 'web' });
    const result = await respondTest(t, { sessionId, guestToken, userMessage: 'Can I bring two cats?' });
    expect(result).toMatchObject({ model: 'unknown_fallback', response: 'I do not have verified information about that yet. We’ll ask the right person at the resort to get back to you as soon as possible. Sorry for the inconvenience.' });
    const reports = await (await asAdmin(t)).query(api.concierge.knowledge.adminListUnknownGroups, { status: 'new' });
    expect(reports.groups.map(group => group.latest)).toMatchObject([{ sessionId, userQuestion: 'Can I bring two cats?', status: 'new' }]);
  });

  it('ignores and reopens unknown-question groups', async () => {
    const t = createHarness(convexTest);
    const { sessionId } = await t.mutation(api.messaging.chat.createSession, { channel: 'web' });
    await t.mutation(internal.concierge.knowledge.recordUnknownQuestion, { sessionId, userQuestion: 'Can I bring my dog?' });
    const admin = await asAdmin(t);
    const args = { normalizedQuestions: ['can i bring my dog'] };
    expect(await admin.mutation(api.concierge.knowledge.adminIgnoreUnknownGroups, args)).toMatchObject({ ignored: 1 });
    expect((await admin.query(api.concierge.knowledge.adminListUnknownGroups, { status: 'new' })).groups.map(group => group.latest)).toEqual([]);
    expect(await admin.mutation(api.concierge.knowledge.adminReopenUnknownGroups, args)).toMatchObject({ reopened: 1 });
    expect((await admin.query(api.concierge.knowledge.adminListUnknownGroups, { status: 'new' })).groups.map(group => group.latest)).toMatchObject([{ userQuestion: 'Can I bring my dog?', status: 'new' }]);
  });
});
