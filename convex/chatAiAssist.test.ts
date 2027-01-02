// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { asAdmin, createHarness, guestSession, aiAnswersChatApps } from './testing/harness';
import { finishTestReply } from './testing/messages.test-support';
import { acceptTestEvent } from './testing/turn.test-support';
import { staffDraftFor } from './concierge/staffDraft';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const outsider = { email: 'outsider@example.test', emailVerified: true, tokenIdentifier: 'issuer|outsider' };

/** A model that searches approved facts once and then answers with `final`. */
function modelSearchingFacts(final: string, query = 'check-out time') {
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body)) as { messages: Array<{ role: string }> };
    const searched = request.messages.some(message => message.role === 'tool');
    return new Response(JSON.stringify({ choices: [{ message: searched ? { content: final } : {
      content: null, tool_calls: [{ id: 'facts', type: 'function', function: { name: 'search_business_facts', arguments: JSON.stringify({ query }) } }],
    } }] }));
  });
  vi.stubEnv('AI_API_KEY', 'test-key');
  vi.stubEnv('AI_API_BASE_URL', 'https://ai.test/v1');
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

async function setup() {
  const t = createHarness(convexTest);
  const admin = await asAdmin(t);
  const propertyId = await t.run(ctx => ctx.db.insert('properties', {
    slug: 'pool-villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 100000, currency: 'THB', maxGuests: 4,
    bedrooms: 2, bathrooms: 1, area: 60, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
  }));
  const saveFact = (body: string, extra: { propertyId?: Id<'properties'>; factId?: Id<'businessFacts'>; expectedRevision?: number; title?: string; searchText?: string } = {}) =>
    admin.mutation(api.concierge.businessFacts.adminSave, { title: 'Check-out time', searchText: 'check-out time checkout late',
      source: 'House rules 2026', status: 'approved', ...extra, body });
  const guest = await guestSession(t, { propertySlug: 'pool-villa' });
  const ask = async (content: string) => {
    const turn = await t.mutation(api.messaging.chat.sendMessage, { ...guest, clientMessageId: crypto.randomUUID(), content });
    await t.action(internal.messaging.worker.run, { eventId: turn.eventId });
    return turn;
  };
  const guestViews = async () => JSON.stringify(await Promise.all([t.query(api.messaging.chat.getSession, guest), t.query(api.messaging.chat.getMessages, guest)]));
  return { t, admin, propertyId, saveFact, guest, ask, guestViews };
}

describe('B5 evidence for automatic replies', () => {
  it('keeps staff attribution in the desk when the same resort reply appears in the guest transcript', async () => {
    const t = createHarness(convexTest);
    const admin = await asAdmin(t);
    const guest = await guestSession(t);
    const { sessionId } = guest;
    const requestId = '5ba4ca21-f800-4c65-8613-b209f0df0bad';
    const content = 'Your late check-out is confirmed.';
    await admin.mutation(api.messaging.adminReply.claim, { sessionId, requestId, content });
    await finishTestReply(admin, requestId);
    const [publicMessages, deskMessages] = await Promise.all([
      t.query(api.messaging.chat.getMessages, guest),
      admin.query(api.messaging.adminChat.listTranscriptMessages, { sessionId, paginationOpts: { numItems: 10, cursor: null } }),
    ]);
    expect(publicMessages).toMatchObject([{ role: 'assistant', content }]);
    expect(publicMessages[0]).not.toHaveProperty('source');
    expect(deskMessages.page).toMatchObject([{ role: 'assistant', content, source: 'admin' }]);
  });

  it('freezes the approved fact a turn used and keeps it off guest reads', async () => {
    const { t, admin, propertyId, saveFact, guest, ask, guestViews } = await setup();
    const pool = { propertyId, title: 'Pool heating', searchText: 'pool heated heating temperature' };
    const factId = await saveFact('The pool is heated to 29 °C.', pool);
    modelSearchingFacts('[[ANSWERED]] Yes, the pool is heated to 29 °C.', 'pool heated');
    await ask('Is the pool heated?');
    const messages = await t.query(api.messaging.chat.getMessages, guest);
    const answer = messages.find(message => message.role === 'assistant')!;
    expect(answer.content).toBe('Yes, the pool is heated to 29 °C.');

    // A later edit to the fact must not rewrite what this turn actually used.
    await saveFact('The pool is heated to 31 °C.', { ...pool, factId, expectedRevision: 1 });
    const provenance = await admin.query(api.messaging.aiAssist.replyProvenance, { sessionId: guest.sessionId, messageIds: [answer._id] });
    expect(provenance).toEqual([{ messageId: answer._id, model: expect.any(String), outcome: 'answered',
      evidence: [{ factId, title: 'Pool heating', scope: 'property', propertySlug: 'pool-villa', revision: 1, source: 'House rules 2026' }] }]);
    expect(await guestViews()).not.toContain('House rules 2026');
    await expect(t.withIdentity(outsider).query(api.messaging.aiAssist.replyProvenance, { sessionId: guest.sessionId, messageIds: [answer._id] })).rejects.toThrow();
  });

  it('records that no fact was used and scopes provenance to the requested chat', async () => {
    const { t, admin, guest, ask } = await setup();
    vi.stubEnv('AI_API_KEY', 'test-key');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: '[[ANSWERED]] Hello! How can I help?' } }] }))));
    await ask('Hi there');
    const answer = (await t.query(api.messaging.chat.getMessages, guest)).find(message => message.role === 'assistant')!;
    expect(await admin.query(api.messaging.aiAssist.replyProvenance, { sessionId: guest.sessionId, messageIds: [answer._id] }))
      .toMatchObject([{ messageId: answer._id, evidence: [] }]);
    const other = await guestSession(t);
    expect(await admin.query(api.messaging.aiAssist.replyProvenance, { sessionId: other.sessionId, messageIds: [answer._id] })).toEqual([]);
  });
});

describe('B6 staff drafts for needs_staff turns', () => {
  it('keeps an unsupported waiver as an editable staff proposal and sends only the holding reply', async () => {
    const { admin, saveFact, guest, ask, guestViews } = await setup();
    await saveFact('Late check-out until 14:00 costs THB 1,500.');
    modelSearchingFacts('We can extend check-out to 14:00 at no charge. Let me check with the team. [[NEEDS_STAFF]]', 'late check-out fee');
    await ask('Can you waive the late check-out fee?');
    const current = await admin.query(api.messaging.aiAssist.currentTurn, { sessionId: guest.sessionId });
    expect(current?.draft).toMatchObject({ kind: 'proposal', text: 'We can extend check-out to 14:00 at no charge.',
      evidence: [{ title: 'Check-out time', scope: 'global', revision: 1 }] });
    const views = await guestViews();
    expect(views).not.toContain('no charge');
    expect(views).not.toContain('House rules 2026');
  });

  it('offers a checking draft instead of inventing a result when the model only promised to check', async () => {
    const { admin, guest, ask } = await setup();
    modelSearchingFacts('Let me check with the team. [[NEEDS_STAFF]]', 'parking');
    await ask('Is there parking for a van?');
    const current = await admin.query(api.messaging.aiAssist.currentTurn, { sessionId: guest.sessionId });
    expect(current?.draft).toMatchObject({ kind: 'checking', evidence: [] });
    expect(current?.draft?.text).toContain('Is there parking for a van?');
    expect(current?.draft?.text).not.toMatch(/let me check/i);
  });

  it('shows a draft only for the current guest turn and fences stale use, discard and send', async () => {
    const { t, admin, guest, ask } = await setup();
    modelSearchingFacts('Let me check with the team. [[NEEDS_STAFF]]', 'parking');
    const first = await ask('Is there parking for a van?');
    const before = await admin.query(api.messaging.aiAssist.currentTurn, { sessionId: guest.sessionId });
    expect(before).toMatchObject({ guestMessageId: first.userMessageId, draft: { kind: 'checking' } });

    const second = await t.mutation(api.messaging.chat.sendMessage, { ...guest, clientMessageId: crypto.randomUUID(), content: 'Also, do you have a crib?' });
    expect(await admin.query(api.messaging.aiAssist.currentTurn, { sessionId: guest.sessionId }))
      .toMatchObject({ guestMessageId: second.userMessageId, draft: null, withheld: null, uncertain: null });
    await expect(admin.mutation(api.messaging.aiAssist.resolveDraft, { sessionId: guest.sessionId, guestMessageId: first.userMessageId, resolution: 'used' }))
      .rejects.toThrow('A new guest message arrived');
    await expect(admin.mutation(api.messaging.adminReply.claim, { sessionId: guest.sessionId, requestId: '321adece-b859-4d7a-856e-f41ecdd6000a', content: before!.draft!.text, replyToMessageId: first.userMessageId }))
      .rejects.toThrow('A new guest message arrived');
    expect(await t.run(ctx => ctx.db.query('adminReplyAttempts').take(1))).toHaveLength(0);
  });

  it('records use or discard once, behind the ownership guard and chat-desk access', async () => {
    const { t, admin, guest, ask } = await setup();
    modelSearchingFacts('Let me check with the team. [[NEEDS_STAFF]]', 'parking');
    const turn = await ask('Is there parking for a van?');
    const args = { sessionId: guest.sessionId, guestMessageId: turn.userMessageId, resolution: 'discarded' as const };
    await expect(t.withIdentity(outsider).mutation(api.messaging.aiAssist.resolveDraft, args)).rejects.toThrow();
    await expect(t.withIdentity(outsider).query(api.messaging.aiAssist.currentTurn, { sessionId: guest.sessionId })).rejects.toThrow();
    await expect(admin.mutation(api.messaging.aiAssist.resolveDraft, { ...args, expectedAssignedEmail: 'someone@example.test' })).rejects.toThrow('Assignment changed');
    await admin.mutation(api.messaging.aiAssist.resolveDraft, args);
    expect((await admin.query(api.messaging.aiAssist.currentTurn, { sessionId: guest.sessionId }))?.draft).toBeNull();
    await expect(admin.mutation(api.messaging.aiAssist.resolveDraft, { ...args, resolution: 'used' })).rejects.toThrow('no longer available');
  });
});

describe('B7 withheld replies after a takeover', () => {
  async function socialTurn() {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-13T06:00:00Z'));
    const t = createHarness(convexTest);
    const admin = await asAdmin(t);
    vi.stubEnv('FACEBOOK_ACCESS_TOKEN', 'test-token');
    const transport = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', transport);
    await aiAnswersChatApps(t);
    const { sessionId, eventId } = await acceptTestEvent(t, 'facebook', { eventKey: `evt-${crypto.randomUUID()}`, eventType: 'message', eventTimestamp: Date.now(), recipient: 'recipient-one', profileName: 'Guest', messageText: 'Is the pool heated?' });
    if (!sessionId) throw new Error('Expected a conversation');
    const claimToken = 'withheld-claim';
    await t.mutation(internal.messaging.worker.claim, { eventId, token: claimToken });
    const takeOver = () => admin.mutation(api.messaging.adminChat.setAiPaused, { sessionId, paused: true, expectedPaused: false });
    const current = () => admin.query(api.messaging.aiAssist.currentTurn, { sessionId });
    return { t, admin, transport, sessionId, eventId, claimToken, takeOver, current };
  }
  const text = 'Yes, the pool is heated to 29 °C.';

  it('withholds a reply generated after staff took over and keeps it for reuse', async () => {
    const { t, eventId, claimToken, takeOver, current, transport } = await socialTurn();
    await takeOver();
    expect(await t.mutation(internal.messaging.worker.prepareDispatch, { eventId, claimToken, text, model: 'test', outcome: 'answered', evidence: [] })).toBe(false);
    await t.action(internal.messaging.worker.run, { eventId });
    expect(transport).not.toHaveBeenCalled();
    expect(await current()).toMatchObject({ withheld: { text }, uncertain: null });
    expect(await t.run(ctx => ctx.db.get(eventId))).toMatchObject({ status: 'ignored', dispatchState: 'withheld', responseText: text });
  });

  it('withholds between prepare and begin with no provider call', async () => {
    const { t, eventId, claimToken, takeOver, current, transport } = await socialTurn();
    await t.mutation(internal.messaging.worker.prepareDispatch, { eventId, claimToken, text, model: 'test', outcome: 'answered' });
    await takeOver();
    expect(await t.mutation(internal.messaging.worker.beginDispatch, { eventId, claimToken })).toBe(false);
    await t.action(internal.messaging.worker.run, { eventId });
    expect(transport).not.toHaveBeenCalled();
    expect(await current()).toMatchObject({ withheld: { text }, uncertain: null });
    expect(await t.run(ctx => ctx.db.get(eventId))).not.toHaveProperty('deliveryStartedAt');
  });

  it('withholds when staff take over after begin but before the first provider request', async () => {
    const { t, eventId, claimToken, takeOver, current } = await socialTurn();
    await t.mutation(internal.messaging.worker.prepareDispatch, { eventId, claimToken, text, model: 'test', outcome: 'answered' });
    expect(await t.mutation(internal.messaging.worker.beginDispatch, { eventId, claimToken })).toBe(true);
    await takeOver();
    expect(await t.mutation(internal.messaging.worker.authorizeDispatch, { eventId, claimToken })).toBe(false);
    // The worker's own failure report after the refused request must not turn it into a reconciliation.
    await t.mutation(internal.messaging.worker.fail, { eventId, claimToken, uncertain: true });
    expect(await current()).toMatchObject({ withheld: { text }, uncertain: null });
    expect((await t.run(ctx => ctx.db.get(eventId)))?.status).toBe('ignored');
  });

  it('blocks a competing staff send after the provider request starts and releases it once delivery settles', async () => {
    const { t, admin, sessionId, eventId, claimToken, takeOver } = await socialTurn();
    await t.mutation(internal.messaging.worker.prepareDispatch, { eventId, claimToken, text, model: 'test', outcome: 'answered' });
    expect(await t.mutation(internal.messaging.worker.beginDispatch, { eventId, claimToken })).toBe(true);
    expect(await t.mutation(internal.messaging.worker.authorizeDispatch, { eventId, claimToken })).toBe(true);
    await takeOver();
    const args = { sessionId, content: 'We can also arrange towels.', requestId:'6559cee6-6c66-4f9d-82a8-988123ee97ec' };
    await expect(admin.mutation(api.messaging.adminReply.claim, args)).rejects.toThrow(/being delivered/);
    await t.mutation(internal.messaging.worker.commitTurn, { eventId, claimToken });
    expect(await admin.mutation(api.messaging.adminReply.claim, args)).toMatchObject({state:'new'});
  });

  it('reports an ambiguous multipart send as uncertain, never as withheld or reusable', async () => {
    const { t, eventId, claimToken, takeOver, current, sessionId, admin } = await socialTurn();
    await t.mutation(internal.messaging.worker.prepareDispatch, { eventId, claimToken, text, model: 'test', outcome: 'answered' });
    await t.mutation(internal.messaging.worker.beginDispatch, { eventId, claimToken });
    expect(await t.mutation(internal.messaging.worker.authorizeDispatch, { eventId, claimToken })).toBe(true);
    await takeOver();
    expect(await t.mutation(internal.messaging.worker.authorizeDispatch, { eventId, claimToken })).toBe(false);
    await t.mutation(internal.messaging.worker.fail, { eventId, claimToken, uncertain: true });
    expect(await current()).toMatchObject({ withheld: null, uncertain: { text } });
    expect(await t.run(ctx => ctx.db.get(eventId))).toMatchObject({ status: 'reconciliation', dispatchState: 'uncertain' });
    // Resuming AI never re-sends it.
    await admin.mutation(api.messaging.adminChat.setAiPaused, { sessionId, paused: false });
    expect(await t.mutation(internal.messaging.worker.claim, { eventId, token: 'again' })).toBeNull();
  });

  it('withholds a prepared web reply when staff take over before commit and keeps it off guest reads', async () => {
    const t = createHarness(convexTest);
    const admin = await asAdmin(t);
    const guest = await guestSession(t);
    const turn = await t.mutation(api.messaging.chat.sendMessage, { ...guest, clientMessageId: crypto.randomUUID(), content: 'Is the pool heated?' });
    await t.mutation(internal.messaging.worker.claim, { eventId: turn.eventId, token: 'web' });
    await t.mutation(internal.messaging.worker.prepareDispatch, { eventId: turn.eventId, claimToken: 'web', text, model: 'test', outcome: 'answered' });
    await admin.mutation(api.messaging.adminChat.setAiPaused, { sessionId: guest.sessionId, paused: true });
    expect(await t.mutation(internal.messaging.worker.commitTurn, { eventId: turn.eventId, claimToken: 'web' })).toBe(false);
    expect(await admin.query(api.messaging.aiAssist.currentTurn, { sessionId: guest.sessionId })).toMatchObject({ withheld: { text } });
    expect(JSON.stringify(await t.query(api.messaging.chat.getMessages, guest))).not.toContain(text);
  });
});

describe('Email fact drafts on request', () => {
  async function emailChat(content: string) {
    const t = createHarness(convexTest);
    const admin = await asAdmin(t);
    const { sessionId, messageId } = await t.run(async ctx => {
      const sessionId = await ctx.db.insert('conversations', { channel: 'email', visitorId: 'email:guest@example.test', visitorEmail: 'guest@example.test',
        staffChannelAddress: 'hello@inbound.example.test', emailThread: { subject: 'Late check-out', replyToken: 'token', senderVerified: true },
        aiPaused: true, inboxState: 'needs_staff', createdAt: Date.now() });
      const messageId = await ctx.db.insert('messages', { sessionId, role: 'user', content, timestamp: Date.now() });
      await ctx.db.patch(sessionId, { latestGuestMessageId: messageId });
      return { sessionId, messageId };
    });
    return { t, admin, sessionId, messageId };
  }

  it('quotes approved facts verbatim, stores nothing and sends nothing', async () => {
    const { t, admin, sessionId, messageId } = await emailChat('Can we check out late?');
    await admin.mutation(api.concierge.businessFacts.adminSave, { title: 'Late check-out', body: 'Late check-out until 14:00 costs THB 1,500.',
      searchText: 'late check-out checkout', source: 'House rules 2026', status: 'approved' });
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const draft = await admin.query(api.messaging.aiAssist.emailDraft, { sessionId, guestMessageId: messageId });
    expect(draft).toMatchObject({ kind: 'proposal', evidence: [{ title: 'Late check-out', scope: 'global', revision: 1, source: 'House rules 2026' }] });
    expect(draft.text).toContain('Late check-out until 14:00 costs THB 1,500.');
    expect(fetch).not.toHaveBeenCalled();
    expect(await t.run(ctx => ctx.db.query('messages').take(5))).toHaveLength(1);
    expect(await t.run(ctx => ctx.db.query('adminReplyAttempts').take(1))).toHaveLength(0);
  });

  it('falls back to a checking draft and enforces channel, latest-turn, ownership and access guards', async () => {
    const { t, admin, sessionId, messageId } = await emailChat('Do you allow drones?');
    expect(await admin.query(api.messaging.aiAssist.emailDraft, { sessionId, guestMessageId: messageId })).toMatchObject({ kind: 'checking', evidence: [] });
    await expect(admin.query(api.messaging.aiAssist.emailDraft, { sessionId, guestMessageId: messageId, expectedAssignedEmail: 'other@example.test' })).rejects.toThrow('Assignment changed');
    await expect(t.withIdentity(outsider).query(api.messaging.aiAssist.emailDraft, { sessionId, guestMessageId: messageId })).rejects.toThrow();
    const newer = await t.run(async ctx => {
      const id = await ctx.db.insert('messages', { sessionId, role: 'user', content: 'Also parking?', timestamp: Date.now() + 1 });
      await ctx.db.patch(sessionId, { latestGuestMessageId: id });
      return id;
    });
    await expect(admin.query(api.messaging.aiAssist.emailDraft, { sessionId, guestMessageId: messageId })).rejects.toThrow('A new guest message arrived');
    expect(newer).toBeDefined();
    const web = await guestSession(t);
    const webMessage = await t.mutation(api.messaging.chat.sendMessage, { ...web, clientMessageId: crypto.randomUUID(), content: 'Hi' });
    await expect(admin.query(api.messaging.aiAssist.emailDraft, { sessionId: web.sessionId, guestMessageId: webMessage.userMessageId })).rejects.toThrow('email conversations only');
  });
});

describe('staff draft text', () => {
  it('drops markers and promises to check, and never treats a bare holding line as an answer', () => {
    expect(staffDraftFor('Breakfast is served 7–10am. I will check whether the kitchen can start earlier. [[NEEDS_STAFF]]', 'Breakfast?'))
      .toEqual({ kind: 'proposal', text: 'Breakfast is served 7–10am.' });
    expect(staffDraftFor('ขอตรวจสอบกับทีมก่อนนะคะ', 'มีที่จอดรถไหม', 'th').kind).toBe('checking');
    expect(staffDraftFor(undefined, 'Anything?').kind).toBe('checking');
  });
});
