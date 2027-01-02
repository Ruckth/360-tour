// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import { asAdmin, createHarness, createChatHarness } from '../testing/harness';
import { finishTestReply } from '../testing/messages.test-support';
import { adapters } from './channels';
import { inboundContent, type InboundEvent } from './channels/adapter';
import type { Id } from '../_generated/dataModel';
import { INSTAGRAM_TEXT_BYTE_LIMIT, splitUtf8Text } from '../shared/richMessages';
import { getChannelReplyWindow } from './channelReplyWindow';
import { answerAccepted, changeStaffOwnership, finishWithoutReply, staffNeeded } from './inboxState';
import { holdingReply } from '../shared/holdingReplyCopy';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-14T12:00:00Z'));
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const now = () => Date.now();
const waSeconds = () => String(Math.floor(Date.now() / 1000));
const page = (messaging: unknown[], extra: Record<string, unknown> = {}) => ({ object: 'page', entry: [{ id: 'page-1', messaging, ...extra }] });
const ig = (messaging: unknown[]) => ({ object: 'instagram', entry: [{ id: 'ig-1', messaging }] });
const wa = (value: Record<string, unknown>, field = 'messages') => ({
  object: 'whatsapp_business_account',
  entry: [{ changes: [{ field, value: { metadata: { phone_number_id: 'wa-1' }, ...value } }] }],
});
const guestMessage = (message: Record<string, unknown>) => ({ sender: { id: 'guest-1' }, recipient: { id: 'page-1' }, timestamp: now(), message });
const pageEcho = (message: Record<string, unknown>) => ({ sender: { id: 'page-1' }, recipient: { id: 'guest-1' }, timestamp: now(), message: { is_echo: true, ...message } });

async function accept(t: ReturnType<typeof createHarness>, channel: 'facebook' | 'instagram' | 'whatsapp', events: InboundEvent[]) {
  // The webhook drops transport noise before saving; mirror that here.
  return await t.mutation(internal.messaging.ingress.accept, { channel, events: events.filter(event => !event.transportNoise) });
}
const scheduledTurns = (t: ReturnType<typeof createHarness>) =>
  t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').take(50)).filter(row => row.name === 'messaging/worker:run').length);

async function runTurn(t: ReturnType<typeof createHarness>, eventId: Id<'channelEvents'>, text = 'AI answer', providerMessageIds?: string[]) {
  await t.mutation(internal.messaging.worker.claim, { eventId, token: `turn-${eventId}` });
  await t.mutation(internal.messaging.worker.prepareDispatch, { eventId, claimToken: `turn-${eventId}`, text, model: 'test' });
  expect(await t.mutation(internal.messaging.worker.beginDispatch, { eventId, claimToken: `turn-${eventId}` })).toBe(true);
  return () => t.mutation(internal.messaging.worker.commitTurn, { eventId, claimToken: `turn-${eventId}`, ...(providerMessageIds ? { providerMessageIds } : {}) });
}
const later = (ms: number) => vi.setSystemTime(now() + ms);
describe('P1-2 non-text inbound', () => {
  it('describes Messenger media, stickers, shares and drops reactions', async () => {
    const events = await adapters.facebook.normalize(page([
      guestMessage({ mid: 'm-photo', attachments: [{ type: 'image', payload: { url: 'https://cdn.example/photo.jpg' } }] }),
      guestMessage({ mid: 'm-like', sticker_id: 369239263222822, attachments: [{ type: 'image', payload: { url: 'https://cdn.example/like.png', sticker_id: 369239263222822 } }] }),
      guestMessage({ mid: 'm-voice', attachments: [{ type: 'audio', payload: { url: 'https://cdn.example/voice.mp4' } }] }),
      guestMessage({ mid: 'm-file', attachments: [{ type: 'file', payload: { url: 'https://cdn.example/slip.pdf' } }] }),
      guestMessage({ mid: 'm-link', attachments: [{ type: 'fallback', title: 'Villa article', payload: { url: 'https://blog.example/villa' } }] }),
      { sender: { id: 'guest-1' }, recipient: { id: 'page-1' }, timestamp: now(), reaction: { mid: 'm-photo', action: 'react', emoji: '❤️' } },
    ]));
    expect(events.slice(0, 5).map(event => event.eventType)).toEqual(['message', 'message', 'message', 'message', 'message']);
    expect(events[0]).toMatchObject({ recipient: 'guest-1', accountId: 'page-1', attachments: [{ type: 'image', url: 'https://cdn.example/photo.jpg' }] });
    expect(events[0].messageText).toBeUndefined();
    expect(events[1].attachments).toEqual([expect.objectContaining({ type: 'sticker', mediaId: '369239263222822' })]);
    expect(events[2].attachments?.[0].type).toBe('audio');
    expect(events[4].attachments).toEqual([expect.objectContaining({ type: 'link', title: 'Villa article', url: 'https://blog.example/villa' })]);
    expect(events[5]).toMatchObject({ eventType: 'unsupported', transportNoise: true });
  });

  it('describes Instagram story mentions, story replies and reels', async () => {
    const events = await adapters.instagram.normalize(ig([
      { sender: { id: 'guest-1' }, recipient: { id: 'ig-1' }, timestamp: now(), message: { mid: 'i-mention', attachments: [{ type: 'story_mention', payload: { url: 'https://cdn.example/story' } }] } },
      { sender: { id: 'guest-1' }, recipient: { id: 'ig-1' }, timestamp: now(), message: { mid: 'i-reply', text: 'Is this villa free?', reply_to: { story: { url: 'https://cdn.example/s2', id: 'story-2' } } } },
      { sender: { id: 'guest-1' }, recipient: { id: 'ig-1' }, timestamp: now(), message: { mid: 'i-reel', attachments: [{ type: 'ig_reel', payload: { url: 'https://cdn.example/reel', reel_video_id: 'reel-1', title: 'Sunset' } }] } },
      { sender: { id: 'guest-1' }, recipient: { id: 'ig-1' }, timestamp: now(), message: { mid: 'i-deleted', is_deleted: true } },
    ]));
    expect(events[0]).toMatchObject({ eventType: 'message', attachments: [{ type: 'story_mention', url: 'https://cdn.example/story' }] });
    expect(events[1]).toMatchObject({ eventType: 'message', messageText: 'Is this villa free?', attachments: [{ type: 'story_reply', url: 'https://cdn.example/s2', mediaId: 'story-2' }] });
    expect(events[2]).toMatchObject({ attachments: [{ type: 'reel', mediaId: 'reel-1', title: 'Sunset' }] });
    expect(events[3].eventType).toBe('unsupported');
  });

  it('describes WhatsApp media, location, contacts and template buttons; drops reactions', async () => {
    const msg = (id: string, body: Record<string, unknown>) => ({ id, from: '66810000000', timestamp: waSeconds(), ...body });
    const events = await adapters.whatsapp.normalize(wa({
      contacts: [{ wa_id: '66810000000', profile: { name: 'Narin' } }],
      messages: [
        msg('w-image', { type: 'image', image: { id: 'media-1', mime_type: 'image/jpeg', caption: 'My transfer slip' } }),
        msg('w-voice', { type: 'audio', audio: { id: 'media-2', mime_type: 'audio/ogg; codecs=opus', voice: true } }),
        msg('w-doc', { type: 'document', document: { id: 'media-3', mime_type: 'application/pdf', filename: 'passport.pdf' } }),
        msg('w-sticker', { type: 'sticker', sticker: { id: 'media-4', mime_type: 'image/webp', animated: false } }),
        msg('w-loc', { type: 'location', location: { latitude: 7.89, longitude: 98.39, name: 'Airport', address: 'Phuket' } }),
        msg('w-card', { type: 'contacts', contacts: [{ name: { formatted_name: 'Driver Somchai' } }] }),
        msg('w-button', { type: 'button', button: { text: 'Confirm booking', payload: 'confirm-123' } }),
        msg('w-react', { type: 'reaction', reaction: { message_id: 'wamid-x', emoji: '👍' } }),
        msg('w-unknown', { type: 'unsupported' }),
      ],
    }));
    expect(events.map(event => event.eventKey)).not.toContain('message:w-react');
    const byKey = Object.fromEntries(events.map(event => [event.eventKey, event]));
    expect(byKey['message:w-image']).toMatchObject({ eventType: 'message', messageText: 'My transfer slip', attachments: [{ type: 'image', mediaId: 'media-1', mimeType: 'image/jpeg' }] });
    expect(byKey['message:w-voice']).toMatchObject({ eventType: 'message', attachments: [{ type: 'audio', mediaId: 'media-2' }] });
    expect(byKey['message:w-doc'].attachments).toEqual([{ type: 'file', mediaId: 'media-3', mimeType: 'application/pdf', title: 'passport.pdf' }]);
    expect(byKey['message:w-sticker'].attachments?.[0].type).toBe('sticker');
    expect(byKey['message:w-loc'].attachments).toEqual([{ type: 'location', url: 'https://maps.google.com/?q=7.89,98.39', title: 'Airport, Phuket' }]);
    expect(byKey['message:w-card'].attachments).toEqual([{ type: 'contact', title: 'Driver Somchai' }]);
    expect(byKey['message:w-button']).toMatchObject({ eventType: 'message', messageText: 'Confirm booking', postbackData: 'confirm-123' });
    expect(byKey['message:w-unknown'].eventType).toBe('unsupported');
  });

  it('logs media without text for staff with no AI turn, and keeps the reply window open', async () => {
    const t = await createChatHarness(convexTest);
    const sent = now() - 60_000;
    await accept(t, 'whatsapp', [{ eventKey: 'message:w-1', eventType: 'message', recipient: 'guest-1', accountId: 'wa-1', eventTimestamp: sent,
      attachments: [{ type: 'image', mediaId: 'media-1', mimeType: 'image/jpeg' }] }]);
    const [message] = await t.run(ctx => ctx.db.query('messages').take(5));
    expect(message).toMatchObject({ role: 'user', content: '📷 Photo', timestamp: sent });
    const [event] = await t.run(ctx => ctx.db.query('channelEvents').take(5));
    expect(event).toMatchObject({ status: 'ignored', replyMode: 'ignored', messageText: '📷 Photo', userMessageId: message._id,
      attachments: [{ type: 'image', mediaId: 'media-1', mimeType: 'image/jpeg' }] });
    const session = (await t.run(ctx => ctx.db.get(event.sessionId!)))!;
    expect(session).toMatchObject({ inboxState: 'needs_staff', inboxReason: 'staff_reply', latestGuestMessageId: message._id, staffAttentionMessageId: message._id });
    expect(session.inboxHandoff).toBeUndefined();
    expect(await scheduledTurns(t)).toBe(0);
    const window = await t.run(ctx => getChannelReplyWindow(ctx, session));
    expect(window).toMatchObject({ applies: true, lastGuestMessageAt: sent });
  });

  it('answers media with a caption normally; expiring CDN links stay out of the turn text', async () => {
    const t = await createChatHarness(convexTest);
    await accept(t, 'instagram', [{ eventKey: 'message:i-1', eventType: 'message', recipient: 'guest-1', accountId: 'ig-1', eventTimestamp: now(),
      messageText: 'Is this villa free?', attachments: [{ type: 'story_reply', url: 'https://cdn.example/s2' }] }]);
    const [event] = await t.run(ctx => ctx.db.query('channelEvents').take(5));
    expect(event).toMatchObject({ status: 'received', messageText: 'Is this villa free?\n↩️ Replied to your story', attachments: [{ type: 'story_reply', url: 'https://cdn.example/s2' }] });
    expect((await t.run(ctx => ctx.db.query('messages').take(5)))[0].content).toBe(event.messageText);
    expect(await scheduledTurns(t)).toBe(1);
  });

  it('shows a shared link once', () => {
    expect(inboundContent({ messageText: 'https://blog.example/villa', attachments: [{ type: 'link', url: 'https://blog.example/villa', title: 'Villa' }] }))
      .toBe('https://blog.example/villa\n🔗 Villa');
    expect(inboundContent({ attachments: [{ type: 'link', url: 'https://blog.example/villa', title: 'Villa' }] })).toBe('🔗 Villa: https://blog.example/villa');
  });

  it('keeps a 👍 sticker in the transcript without reopening a resolved chat', async () => {
    const t = await createChatHarness(convexTest);
    await accept(t, 'facebook', [{ eventKey: 'message:g-1', eventType: 'message', recipient: 'guest-1', accountId: 'page-1', messageText: 'Thanks!', eventTimestamp: now() }]);
    const [first] = await t.run(ctx => ctx.db.query('channelEvents').take(1));
    await t.run(ctx => ctx.db.patch(first.sessionId!, { inboxState: 'done', inboxReason: 'answered', adminStatus: 'resolved' }));
    await accept(t, 'facebook', await adapters.facebook.normalize(page([guestMessage({ mid: 'like', sticker_id: 369239263222822,
      attachments: [{ type: 'image', payload: { url: 'https://cdn.example/like.png', sticker_id: 369239263222822 } }] })])));
    expect((await t.run(ctx => ctx.db.query('messages').take(5))).map(m => m.content)).toEqual(['Thanks!', '👍']);
    const session = await t.run(ctx => ctx.db.get(first.sessionId!));
    expect(session).toMatchObject({ inboxState: 'done', adminStatus: 'resolved', latestGuestMessageId: first.userMessageId });
    expect(await scheduledTurns(t)).toBe(1);
  });

  const photo = (key: string): InboundEvent => ({ eventKey: key, eventType: 'message', recipient: 'guest-1', accountId: 'wa-1', eventTimestamp: now(), attachments: [{ type: 'image', mediaId: key }] });
  const words = (key: string, text: string): InboundEvent => ({ eventKey: key, eventType: 'message', recipient: 'guest-1', accountId: 'wa-1', eventTimestamp: now(), messageText: text });

  it('keeps a photo with staff while the AI keeps answering the texts that follow it', async () => {
    const t = await createChatHarness(convexTest);
    await accept(t, 'whatsapp', [photo('message:p-1')]);
    const photoMessage = (await t.run(ctx => ctx.db.query('messages').take(1)))[0];
    const textTurn = async (key: string, text: string) => {
      later(10_000);
      await accept(t, 'whatsapp', [words(key, text)]);
      const event = (await t.run(ctx => ctx.db.query('channelEvents').collect())).find(row => row.eventKey === key)!;
      await (await runTurn(t, event._id))();
      return event;
    };
    const first = await textTurn('message:t-1', 'Here is my slip, is the booking confirmed?');
    const sessionId = first.sessionId!;
    expect(await t.run(ctx => ctx.db.get(sessionId))).toMatchObject({ inboxState: 'needs_staff', inboxReason: 'staff_reply', staffAttentionMessageId: photoMessage._id });
    const second = await textTurn('message:t-2', 'Also, is breakfast included?');
    expect(await t.run(ctx => ctx.db.get(second._id))).toMatchObject({ status: 'replied', dispatchState: 'sent' });
    const waiting = await t.run(ctx => ctx.db.get(sessionId));
    expect(waiting).toMatchObject({ inboxState: 'needs_staff', inboxReason: 'staff_reply', answeredGuestMessageId: second.userMessageId });
    expect(waiting?.aiPaused).toBeUndefined();
    expect(waiting?.inboxHandoff).toBeUndefined();
    // Staff act: the photo no longer holds the chat.
    await t.run(ctx => answerAccepted(ctx, { sessionId, replyToMessageId: second.userMessageId, source: 'staff', outcome: 'answered' }));
    const settled = await t.run(ctx => ctx.db.get(sessionId));
    expect(settled).toMatchObject({ inboxState: 'done' });
    expect(settled?.staffAttentionMessageId).toBeUndefined();
  });

  it('lets staff resume or resolve a chat that holds a photo', async () => {
    const t = await createChatHarness(convexTest);
    await accept(t, 'whatsapp', [photo('message:p-1')]);
    const [event] = await t.run(ctx => ctx.db.query('channelEvents').take(1));
    await t.run(ctx => changeStaffOwnership(ctx, event.sessionId!, 'staff@example.com', { paused: false }));
    const resumed = await t.run(ctx => ctx.db.get(event.sessionId!));
    expect(resumed).toMatchObject({ inboxState: 'needs_staff', staffAttentionMessageId: expect.any(String) });
    expect(resumed?.aiPaused).toBeUndefined();
    await t.run(ctx => finishWithoutReply(ctx, event.sessionId!));
    const session = await t.run(ctx => ctx.db.get(event.sessionId!));
    expect(session).toMatchObject({ inboxState: 'done' });
    expect(session?.staffAttentionMessageId).toBeUndefined();
  });

  it.each([
    ['a native staff reply', async (t: ReturnType<typeof createHarness>) => {
      later(10_000);
      await accept(t, 'whatsapp', [{ eventKey: 'message:echo-1', eventType: 'echo', recipient: 'guest-1', accountId: 'wa-1', messageText: 'Got your slip, thanks!', eventTimestamp: now() }]);
    }],
    ['archiving', async (t: ReturnType<typeof createHarness>, sessionId: Id<'conversations'>) => {
      await (await asAdmin(t)).mutation(api.messaging.adminChat.setSessionStatus, { sessionId, status: 'archived' });
    }],
    ['a handoff', async (t: ReturnType<typeof createHarness>, sessionId: Id<'conversations'>) => {
      await t.run(ctx => staffNeeded(ctx, sessionId));
    }],
  ] as const)('clears the photo marker on %s', async (_label, act) => {
    const t = await createChatHarness(convexTest);
    await accept(t, 'whatsapp', [photo('message:p-1')]);
    const [event] = await t.run(ctx => ctx.db.query('channelEvents').take(1));
    expect((await t.run(ctx => ctx.db.get(event.sessionId!)))?.staffAttentionMessageId).toBeDefined();
    await act(t, event.sessionId!);
    expect((await t.run(ctx => ctx.db.get(event.sessionId!)))?.staffAttentionMessageId).toBeUndefined();
  });

  it('keeps another sticker opening a chat with staff', async () => {
    const t = await createChatHarness(convexTest);
    await accept(t, 'whatsapp', [{ eventKey: 'message:s-1', eventType: 'message', recipient: 'guest-1', accountId: 'wa-1', eventTimestamp: now(), attachments: [{ type: 'sticker', mediaId: 'wa-sticker-1' }] }]);
    const [session] = await t.run(ctx => ctx.db.query('conversations').take(5));
    expect(session).toMatchObject({ inboxState: 'needs_staff', inboxReason: 'staff_reply', staffAttentionMessageId: session.latestGuestMessageId });
    expect(session.latestGuestMessageId).toBeDefined();
  });

  it('does not open a chat for a 👍 alone', async () => {
    const t = await createChatHarness(convexTest);
    await accept(t, 'facebook', await adapters.facebook.normalize(page([guestMessage({ mid: 'like-only', attachments: [{ type: 'sticker', payload: { sticker_id: 369239263222822 } }] })])));
    const [session] = await t.run(ctx => ctx.db.query('conversations').take(5));
    expect(session).toMatchObject({ inboxState: 'done', inboxReason: 'no_reply_needed', adminStatus: 'resolved', resolvedAt: now() });
    const done = await (await asAdmin(t)).query(api.messaging.adminChat.listSessions, { status: 'all', adminStatus: 'done', paginationOpts: { numItems: 10, cursor: null } });
    expect(done.sessions.map(row => row._id)).toEqual([session._id]);
    expect(session.latestGuestMessageId).toBeUndefined();
    expect(session.staffAttentionMessageId).toBeUndefined();
    expect((await t.run(ctx => ctx.db.query('messages').take(5)))[0]).toMatchObject({ content: '👍', ack: true });
    expect(await scheduledTurns(t)).toBe(0);
  });

  it('keeps media that arrives during an AI turn waiting for staff', async () => {
    const t = await createChatHarness(convexTest);
    await accept(t, 'whatsapp', [words('message:t-1', 'Can I pay by transfer?')]);
    const [textEvent] = await t.run(ctx => ctx.db.query('channelEvents').take(1));
    const commit = await runTurn(t, textEvent._id);
    await accept(t, 'whatsapp', [photo('message:p-1')]);
    await commit();
    const session = await t.run(ctx => ctx.db.get(textEvent.sessionId!));
    const photoMessage = (await t.run(ctx => ctx.db.query('messages').collect())).find(m => m.content === '📷 Photo')!;
    expect(session).toMatchObject({ inboxState: 'needs_staff', latestGuestMessageId: photoMessage._id });
    expect(session?.answeredGuestMessageId).toBeUndefined();
  });
});

describe('P1-1 Messenger standby', () => {
  it('logs a standby guest message without an AI turn', async () => {
    const events = await adapters.facebook.normalize({ object: 'page', entry: [{ id: 'page-1', standby: [guestMessage({ mid: 's-1', text: 'Hello?' })] }] });
    expect(events[0]).toMatchObject({ eventType: 'message', standby: true, messageText: 'Hello?' });
    const t = await createChatHarness(convexTest);
    await accept(t, 'facebook', events);
    expect((await t.run(ctx => ctx.db.query('messages').take(5))).map(m => m.content)).toEqual(['Hello?']);
    const [event] = await t.run(ctx => ctx.db.query('channelEvents').take(5));
    expect(event).toMatchObject({ status: 'ignored', standby: true });
    expect(await t.run(ctx => ctx.db.get(event.sessionId!))).toMatchObject({ inboxState: 'needs_staff', inboxHandoff: true });
    expect(await scheduledTurns(t)).toBe(0);
  });

  it('with META_APP_ID set, handles echoes inside standby like any other echo', async () => {
    vi.stubEnv('META_APP_ID', '1517776481860111');
    const later = now() + 10_000;
    const events = await adapters.facebook.normalize({ object: 'page', entry: [{ id: 'page-1', standby: [
      guestMessage({ mid: 's-1', text: 'Hello?' }),
      { ...pageEcho({ mid: 's-echo', app_id: 263902037430900, text: 'Hi, this is reception.' }), timestamp: later },
      pageEcho({ mid: 's-own', app_id: 1517776481860111, text: 'AI reply' }),
    ] }] });
    expect(events.map(e => [e.eventType, e.standby ?? false, e.transportNoise ?? false])).toEqual([
      ['message', true, false], ['echo', false, false], ['unsupported', false, true],
    ]);
    const t = await createChatHarness(convexTest);
    await accept(t, 'facebook', events);
    const messages = await t.run(ctx => ctx.db.query('messages').collect());
    expect(messages.map(m => m.source ?? m.role)).toEqual(['user', 'staff_native']);
    expect(await t.run(ctx => ctx.db.get(messages[0].sessionId))).toMatchObject({ aiPaused: true });
    expect(await scheduledTurns(t)).toBe(0);
  });
});

describe('P1-1 native staff echoes', () => {
  it('keeps echoes unsupported while META_APP_ID is unset', async () => {
    const fb = await adapters.facebook.normalize(page([pageEcho({ mid: 'e-1', app_id: 263902037430900, text: 'From Page Inbox' })]));
    expect(fb[0].eventType).toBe('unsupported');
    const whatsappEchoes = await adapters.whatsapp.normalize(wa({ message_echoes: [{ id: 'we-1', from: '6620000000', to: '66810000000', type: 'text', text: { body: 'Hi' }, timestamp: waSeconds() }] }, 'smb_message_echoes'));
    expect(whatsappEchoes).toEqual([]);
  });

  it('drops our own app echoes and keeps the rest once META_APP_ID is set', async () => {
    vi.stubEnv('META_APP_ID', '1517776481860111');
    const fb = await adapters.facebook.normalize(page([
      pageEcho({ mid: 'e-own', app_id: 1517776481860111, text: 'AI reply' }),
      pageEcho({ mid: 'e-inbox', app_id: 263902037430900, text: 'From Page Inbox' }),
      pageEcho({ mid: 'e-deleted', app_id: 263902037430900, is_deleted: true }),
      pageEcho({ mid: 'e-unsupported', app_id: 263902037430900, is_unsupported: true }),
    ]));
    expect(fb[0]).toMatchObject({ eventType: 'unsupported', transportNoise: true });
    expect(fb[1]).toMatchObject({ eventType: 'echo', appId: '263902037430900', recipient: 'guest-1', accountId: 'page-1', messageText: 'From Page Inbox' });
    expect(fb.slice(2).map(e => e.eventType)).toEqual(['unsupported', 'unsupported']);
    const insta = await adapters.instagram.normalize(ig([{ sender: { id: 'ig-1' }, recipient: { id: 'guest-1' }, timestamp: now(), message: { mid: 'ie-1', is_echo: true, text: 'Sent from the IG app' } }]));
    expect(insta[0]).toMatchObject({ eventType: 'echo', recipient: 'guest-1', accountId: 'ig-1' });
    expect(insta[0].appId).toBeUndefined();
    const whatsappEchoes = await adapters.whatsapp.normalize(wa({ message_echoes: [
      { id: 'we-1', from: '6620000000', to: '66810000000', to_user_id: 'TH.123', type: 'text', text: { body: 'Hi from the app' }, timestamp: waSeconds() },
      { id: 'we-2', from: '6620000000', to_user_id: 'TH.123', type: 'reaction', reaction: { message_id: 'x', emoji: '👍' }, timestamp: waSeconds() },
      { id: 'we-3', from: '6620000000', to_user_id: 'TH.123', type: 'edit', edit: {}, timestamp: waSeconds() },
      { id: 'we-4', from: '6620000000', to_user_id: 'TH.123', type: 'revoke', revoke: {}, timestamp: waSeconds() },
    ] }, 'smb_message_echoes'));
    expect(whatsappEchoes).toHaveLength(1);
    expect(whatsappEchoes[0]).toMatchObject({ eventType: 'echo', recipient: 'TH.123', recipientPhone: '66810000000', messageText: 'Hi from the app' });
    // `message_echoes` are read only from the smb_message_echoes field.
    expect(await adapters.whatsapp.normalize(wa({ message_echoes: [{ id: 'we-5', to_user_id: 'TH.123', type: 'text', text: { body: 'Hi' }, timestamp: waSeconds() }] }))).toEqual([]);
  });

  async function guestThread(channel: 'facebook' | 'instagram' | 'whatsapp' = 'facebook') {
    const t = await createChatHarness(convexTest);
    await accept(t, channel, [{ eventKey: 'message:g-1', eventType: 'message', recipient: 'guest-1', accountId: 'page-1', messageText: 'Do you have a pool?', eventTimestamp: now() }]);
    const event = (await t.run(ctx => ctx.db.query('channelEvents').take(1)))[0];
    return { t, event, sessionId: event.sessionId! };
  }
  const echo = (mid: string, text: string, extra: Partial<InboundEvent> = {}): InboundEvent =>
    ({ eventKey: `message:${mid}`, eventType: 'echo', recipient: 'guest-1', accountId: 'page-1', messageText: text, eventTimestamp: now(), ...extra });
  const transcript = (t: ReturnType<typeof createHarness>, sessionId: Id<'conversations'>) =>
    t.run(ctx => ctx.db.query('messages').withIndex('by_session', q => q.eq('sessionId', sessionId)).collect());

  it('records a foreign echo as a staff reply, pauses the AI and withholds the in-flight turn; retries do not duplicate it', async () => {
    const { t, event, sessionId } = await guestThread();
    await t.mutation(internal.messaging.worker.claim, { eventId: event._id, token: 'turn' });
    later(20_000);
    await accept(t, 'facebook', [echo('e-1', 'Yes, a private pool.', { appId: '263902037430900' })]);
    await accept(t, 'facebook', [echo('e-1', 'Yes, a private pool.', { appId: '263902037430900' })]);
    const messages = await transcript(t, sessionId);
    expect(messages.map(m => [m.role, m.source, m.content])).toEqual([
      ['user', undefined, 'Do you have a pool?'],
      ['assistant', 'staff_native', 'Yes, a private pool.'],
    ]);
    expect(messages[1].replyToMessageId).toBe(messages[0]._id);
    expect(await t.run(ctx => ctx.db.get(sessionId))).toMatchObject({ aiPaused: true, inboxState: 'done', answeredGuestMessageId: messages[0]._id });
    // The echo row is kept for dedupe only, off the conversation.
    const echoRow = await t.run(ctx => ctx.db.query('channelEvents').withIndex('by_channel_and_eventKey', q => q.eq('channel', 'facebook').eq('eventKey', 'message:e-1')).unique());
    expect(echoRow).toMatchObject({ eventType: 'echo', status: 'ignored' });
    expect(echoRow?.sessionId).toBeUndefined();
    expect(await t.mutation(internal.messaging.worker.prepareDispatch, { eventId: event._id, claimToken: 'turn', text: 'AI answer', model: 'test' })).toBe(false);
    expect(await t.run(ctx => ctx.db.get(event._id))).toMatchObject({ dispatchState: 'withheld', status: 'ignored' });
  });

  it('links a staff reply that crossed a newer guest message to the older one and leaves the newer one with staff', async () => {
    const { t, sessionId } = await guestThread();
    const typedAt = now() + 15_000;
    later(20_000);
    await accept(t, 'facebook', [{ eventKey: 'message:g-2', eventType: 'message', recipient: 'guest-1', accountId: 'page-1', messageText: 'And breakfast?', eventTimestamp: now() }]);
    await accept(t, 'facebook', [echo('e-cross', 'Yes, heated.', { appId: '263902037430900', eventTimestamp: typedAt })]);
    const messages = await transcript(t, sessionId);
    expect(messages.find(m => m.source === 'staff_native')).toMatchObject({ replyToMessageId: messages[0]._id });
    const session = await t.run(ctx => ctx.db.get(sessionId));
    expect(session).toMatchObject({ aiPaused: true, inboxState: 'needs_staff', inboxReason: 'staff_reply' });
    expect(session?.answeredGuestMessageId).toBeUndefined();
  });

  it('does not reopen or close anything with a late echo older than the latest guest message', async () => {
    const { t, event, sessionId } = await guestThread();
    await (await runTurn(t, event._id))();
    const typedAt = now() + 15_000;
    later(30_000);
    await accept(t, 'facebook', [{ eventKey: 'message:g-2', eventType: 'message', recipient: 'guest-1', accountId: 'page-1', messageText: 'And breakfast?', eventTimestamp: now() }]);
    const newer = (await t.run(ctx => ctx.db.query('channelEvents').collect())).find(row => row.eventKey === 'message:g-2')!;
    await (await runTurn(t, newer._id))();
    expect(await t.run(ctx => ctx.db.get(sessionId))).toMatchObject({ inboxState: 'done', answeredGuestMessageId: newer.userMessageId });
    later(60_000);
    await accept(t, 'facebook', [echo('e-late', 'Yes, heated.', { appId: '263902037430900', eventTimestamp: typedAt })]);
    expect(await t.run(ctx => ctx.db.get(sessionId))).toMatchObject({ aiPaused: true, inboxState: 'done', answeredGuestMessageId: newer.userMessageId });
  });

  it('saves a Meta automation echo seconds after the guest without pausing the AI, unless staff are active', async () => {
    const { t, sessionId } = await guestThread();
    later(2_000);
    await accept(t, 'facebook', [echo('e-auto', 'Thanks for your message! We usually reply within an hour.', { appId: '263902037430900' })]);
    expect((await transcript(t, sessionId)).map(m => m.source ?? m.role)).toEqual(['user', 'staff_native']);
    const untouched = await t.run(ctx => ctx.db.get(sessionId));
    expect(untouched?.aiPaused).toBeUndefined();
    expect(untouched).toMatchObject({ inboxState: 'processing', inboxReason: 'answering' });

    await t.run(ctx => ctx.db.patch(sessionId, { assignedAdminEmail: 'staff@example.com' }));
    await accept(t, 'facebook', [echo('e-fast-staff', 'On it.', { appId: '263902037430900' })]);
    expect(await t.run(ctx => ctx.db.get(sessionId))).toMatchObject({ aiPaused: true });
  });

  it('answers the question, not a 👍 that followed it', async () => {
    const { t, sessionId } = await guestThread();
    later(8_000);
    await accept(t, 'facebook', [{ eventKey: 'message:like', eventType: 'message', recipient: 'guest-1', accountId: 'page-1', eventTimestamp: now(),
      attachments: [{ type: 'sticker', mediaId: '369239263222822' }] }]);
    later(7_000);
    await accept(t, 'facebook', [echo('e-after-like', 'Yes, every villa has one.', { appId: '263902037430900' })]);
    const messages = await transcript(t, sessionId);
    const question = messages.find(m => m.content === 'Do you have a pool?')!;
    expect(messages.find(m => m.source === 'staff_native')).toMatchObject({ replyToMessageId: question._id });
    expect(await t.run(ctx => ctx.db.get(sessionId))).toMatchObject({ aiPaused: true, inboxState: 'done', answeredGuestMessageId: question._id });
  });

  it('times the automation window from a 👍, not only from the question', async () => {
    const { t, event, sessionId } = await guestThread();
    later(6_000);
    await (await runTurn(t, event._id))();
    later(6_000);
    await accept(t, 'facebook', [{ eventKey: 'message:like', eventType: 'message', recipient: 'guest-1', accountId: 'page-1', eventTimestamp: now(),
      attachments: [{ type: 'sticker', mediaId: '369239343222814' }] }]);
    later(1_000);
    await accept(t, 'facebook', [echo('e-instant', 'Thanks for reaching out!', { appId: '263902037430900' })]);
    const messages = await transcript(t, sessionId);
    const question = messages.find(m => m.content === 'Do you have a pool?')!;
    expect(messages.map(m => m.source ?? m.role)).toEqual(['user', 'assistant', 'user', 'staff_native']);
    expect(messages[3]).toMatchObject({ replyToMessageId: question._id });
    const session = await t.run(ctx => ctx.db.get(sessionId));
    expect(session?.aiPaused).toBeUndefined();
    expect(session).toMatchObject({ inboxState: 'done', answeredGuestMessageId: question._id });
  });

  it('records media echoes with a readable line', async () => {
    const { t, sessionId } = await guestThread('instagram');
    later(10_000);
    await accept(t, 'instagram', [echo('e-media', '', { messageText: undefined, attachments: [{ type: 'image', url: 'https://cdn.example/x.jpg' }] })]);
    expect((await transcript(t, sessionId))[1]).toMatchObject({ source: 'staff_native', content: '📷 Photo' });
  });

  it('ignores our own multipart Instagram reply echoed before and after the commit', async () => {
    const { t, event, sessionId } = await guestThread('instagram');
    const answer = `${'ทุกวิลล่ามีสระว่ายน้ำส่วนตัว '.repeat(40)}Book at https://resort.example/rooms`;
    const parts = splitUtf8Text(answer, INSTAGRAM_TEXT_BYTE_LIMIT);
    expect(parts.length).toBeGreaterThan(1);
    const commit = await runTurn(t, event._id, answer, ['mid-a', 'mid-b']);
    later(10_000);
    await accept(t, 'instagram', parts.map((part, i) => echo(`pre-${i}`, `${part}\r\n`)));
    await commit();
    await accept(t, 'instagram', [echo('mid-b', parts[1])]);
    expect(await transcript(t, sessionId)).toHaveLength(2);
    expect((await t.run(ctx => ctx.db.get(sessionId)))?.aiPaused).toBeUndefined();
  });

  it('records a short Instagram staff reply right after an AI answer that contains the same words', async () => {
    const { t, event, sessionId } = await guestThread('instagram');
    later(6_000);
    await (await runTurn(t, event._id, 'Yes, every villa has a private pool. ok', ['mid-ai']))();
    later(2_000);
    await accept(t, 'instagram', [echo('staff-ok', 'ok'), echo('staff-th', 'ได้ค่ะ')]);
    expect((await transcript(t, sessionId)).map(m => m.source ?? m.role)).toEqual(['user', 'assistant', 'staff_native', 'staff_native']);
    expect((await t.run(ctx => ctx.db.get(sessionId)))?.aiPaused).toBe(true);
  });

  it('ignores our holding reply, cards and desk replies, but records staff writing during a slow turn', async () => {
    const { t, event, sessionId } = await guestThread('instagram');
    await t.mutation(internal.messaging.worker.claim, { eventId: event._id, token: 'turn' });
    later(10_000);
    // Echo of the holding reply before its send is recorded, then by its saved message ID.
    await accept(t, 'instagram', [echo('hold-1', holdingReply('en', 2))]);
    await t.mutation(internal.messaging.worker.holdingReplyShown, { eventId: event._id, index: 2, providerMessageIds: ['hold-2'] });
    expect((await t.run(ctx => ctx.db.get(event._id)))?.providerMessageIds).toEqual(['hold-2']);
    await accept(t, 'instagram', [echo('hold-2', 'Any text'), echo('own-card', '', { messageText: undefined, attachments: [{ type: 'template' }] })]);
    await t.run(ctx => ctx.db.insert('adminReplyAttempts', { requestId: '36d35d4e-0192-4363-8d6b-2cefe87d2634', sessionId, adminEmail: 'staff@example.com', content: 'Sent from the desk', status: 'sent', createdAt: now() }));
    await accept(t, 'instagram', [echo('desk-1', 'Sent from the desk')]);
    expect(await transcript(t, sessionId)).toHaveLength(1);
    await accept(t, 'instagram', [echo('staff-1', 'Let me check with the manager.')]);
    expect((await transcript(t, sessionId)).map(m => m.source ?? m.role)).toEqual(['user', 'staff_native']);
    expect(await t.mutation(internal.messaging.worker.prepareDispatch, { eventId: event._id, claimToken: 'turn', text: 'AI answer', model: 'test' })).toBe(false);
  });

  it('recognises a desk reply echoed more than 10 minutes late by its recorded message ID', async () => {
    const { t, sessionId } = await guestThread('instagram');
    const admin = await asAdmin(t);
    await admin.mutation(api.messaging.adminReply.claim, { sessionId, requestId: 'b2400cdd-f2fb-44c3-8450-9c6f0aee8443', content: 'Sent from the desk' });
    await finishTestReply(admin, 'b2400cdd-f2fb-44c3-8450-9c6f0aee8443', ['desk-mid']);
    const before = await t.run(ctx => ctx.db.get(sessionId));
    later(15 * 60_000);
    await accept(t, 'instagram', [echo('desk-mid', 'Sent from the desk')]);
    expect((await transcript(t, sessionId)).map(m => m.source ?? m.role)).toEqual(['user', 'admin']);
    const after = await t.run(ctx => ctx.db.get(sessionId));
    expect(after?.aiPaused).toBe(before?.aiPaused);
    expect(after?.aiPaused).toBeFalsy();
  });

  it('treats a Messenger echo from another app that matches our in-flight send as ours and warns', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { t, event, sessionId } = await guestThread();
    await runTurn(t, event._id, 'Yes, every villa has a pool.');
    later(10_000);
    await accept(t, 'facebook', [echo('mis-1', 'Yes, every villa has a pool.', { appId: '999' })]);
    expect(await transcript(t, sessionId)).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('META_APP_ID looks wrong'));
    warn.mockRestore();
  });

  it('ignores an echo for a guest with no conversation', async () => {
    const t = await createChatHarness(convexTest);
    await accept(t, 'facebook', [echo('e-orphan', 'Hello', { appId: '263902037430900' })]);
    expect(await t.run(ctx => ctx.db.query('conversations').take(5))).toHaveLength(0);
    expect(await t.run(ctx => ctx.db.query('messages').take(5))).toHaveLength(0);
  });

  it('records a WhatsApp Business app echo without the Instagram text heuristics', async () => {
    vi.stubEnv('META_APP_ID', '1517776481860111');
    const t = await createChatHarness(convexTest);
    await accept(t, 'whatsapp', [{ eventKey: 'message:w-1', eventType: 'message', recipient: 'TH.123', accountId: 'wa-1', messageText: 'Hi', eventTimestamp: now() }]);
    const [first] = await t.run(ctx => ctx.db.query('channelEvents').take(1));
    await runTurn(t, first._id, 'Hello from reception');
    later(10_000);
    const events = await adapters.whatsapp.normalize(wa({ message_echoes: [{ id: 'we-1', from: '6620000000', to_user_id: 'TH.123', type: 'text', text: { body: 'Hello from reception' }, timestamp: waSeconds() }] }, 'smb_message_echoes'));
    await accept(t, 'whatsapp', events);
    expect((await t.run(ctx => ctx.db.query('messages').take(5))).map(m => m.source)).toEqual([undefined, 'staff_native']);
  });
});

describe('P1-5 WhatsApp BSUID rotation', () => {
  const rotation = (previous: string, next: string) => wa({ messages: [{ id: 'sys-1', timestamp: waSeconds(), type: 'system',
    system: { body: `User changed from ${previous} to ${next}`, type: 'user_changed_user_id', user_id: next, previous_user_id: previous } }] });
  const text = (key: string, recipient: string): InboundEvent => ({ eventKey: key, eventType: 'message', recipient, accountId: 'wa-1', messageText: 'Hi', eventTimestamp: now() });

  it('parses the system message', async () => {
    const [event] = await adapters.whatsapp.normalize(rotation('TH.old', 'TH.new'));
    expect(event).toMatchObject({ eventKey: 'message:sys-1', eventType: 'user_id_change', recipient: 'TH.new', previousRecipient: 'TH.old', accountId: 'wa-1' });
  });

  it('moves the thread to the new ID within the same business number', async () => {
    const t = await createChatHarness(convexTest);
    await accept(t, 'whatsapp', [text('message:a', 'TH.old')]);
    await accept(t, 'whatsapp', await adapters.whatsapp.normalize(rotation('TH.old', 'TH.new')));
    await accept(t, 'whatsapp', [text('message:b', 'TH.new')]);
    const sessions = await t.run(ctx => ctx.db.query('conversations').take(5));
    expect(sessions).toHaveLength(1);
    expect(sessions[0].channelRecipientId).toBe('TH.new');
    expect(await t.run(ctx => ctx.db.query('messages').take(5))).toHaveLength(2);
    expect(await scheduledTurns(t)).toBe(2);
  });

  it('never merges into a thread that already owns the new ID and alerts staff instead', async () => {
    const t = await createChatHarness(convexTest);
    await accept(t, 'whatsapp', [text('message:a', 'TH.old'), text('message:b', 'TH.new')]);
    const before = await t.run(ctx => ctx.db.query('conversations').take(5));
    await t.run(ctx => ctx.db.patch(before[0]._id, { inboxState: 'done', adminStatus: 'resolved' }));
    await accept(t, 'whatsapp', await adapters.whatsapp.normalize(rotation('TH.old', 'TH.new')));
    const after = await t.run(ctx => ctx.db.query('conversations').take(5));
    expect(after.map(s => s.channelRecipientId).sort()).toEqual(['TH.new', 'TH.old']);
    const old = after.find(s => s.channelRecipientId === 'TH.old')!;
    expect(old).toMatchObject({ inboxState: 'needs_staff', inboxHandoff: true });
    expect(old.adminStatus).toBeUndefined();
    const alerts = await t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').take(50)).filter(row => row.name === 'messaging/alerts:sendStaffAlert'));
    expect(alerts).toHaveLength(1);
  });

  it('rebinds on a number change that carries both IDs and takes the new phone', async () => {
    const t = await createChatHarness(convexTest);
    await accept(t, 'whatsapp', [text('message:a', 'TH.old')]);
    const events = await adapters.whatsapp.normalize(wa({ messages: [{ id: 'sys-2', timestamp: waSeconds(), type: 'system',
      system: { body: 'Narin changed from 66810000000 to 66820000000', type: 'user_changed_number', wa_id: '66820000000', user_id: 'TH.new', previous_user_id: 'TH.old' } }] }));
    expect(events[0]).toMatchObject({ eventType: 'user_id_change', recipient: 'TH.new', previousRecipient: 'TH.old', recipientPhone: '66820000000' });
    await accept(t, 'whatsapp', events);
    const [session] = await t.run(ctx => ctx.db.query('conversations').take(5));
    expect(session).toMatchObject({ channelRecipientId: 'TH.new', visitorPhone: '66820000000' });
  });

  it('runs a user ID change in the same webhook group as both IDs, in order', async () => {
    const { handleWebhook } = await import('./ingress');
    vi.stubEnv('WHATSAPP_APP_SECRET', 'test-only');
    const message = (id: string, from: string) => ({ id, from_user_id: from, type: 'text', text: { body: id }, timestamp: waSeconds() });
    const raw = JSON.stringify(wa({ messages: [
      message('old-1', 'TH.old'),
      { id: 'sys-1', timestamp: waSeconds(), type: 'system', system: { type: 'user_changed_user_id', user_id: 'TH.new', previous_user_id: 'TH.old' } },
      message('new-1', 'TH.new'),
      message('other-1', 'TH.other'),
    ] }));
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('test-only'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const signature = `sha256=${Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw))), b => b.toString(16).padStart(2, '0')).join('')}`;
    const order: string[] = [];
    let active = 0, peak = 0;
    const runMutation = async (_ref: unknown, args: { events: InboundEvent[] }) => {
      const id = args.events[0].eventKey;
      if (id !== 'message:other-1') { active++; peak = Math.max(peak, active); }
      await Promise.resolve();
      order.push(id);
      if (id !== 'message:other-1') active--;
      return { accepted: 1 };
    };
    const response = await handleWebhook('whatsapp', { runMutation } as unknown as Parameters<typeof handleWebhook>[1],
      new Request('https://example.test/whatsapp/webhook', { method: 'POST', headers: { 'x-hub-signature-256': signature }, body: raw }));
    expect(response.status).toBe(200);
    expect(peak).toBe(1);
    expect(order.filter(id => id !== 'message:other-1')).toEqual(['message:old-1', 'message:sys-1', 'message:new-1']);
  });
});
