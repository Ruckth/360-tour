// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { internal } from '../_generated/api';
import { createHarness } from '../testing/harness';
import { adapters } from './channels';
import type { InboundEvent } from './channels/adapter';
import { getChannelReplyWindow } from './channelReplyWindow';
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
    const t = createHarness(convexTest);
    const sent = now() - 60_000;
    await accept(t, 'whatsapp', [{ eventKey: 'message:w-1', eventType: 'message', recipient: 'guest-1', accountId: 'wa-1', eventTimestamp: sent,
      attachments: [{ type: 'image', mediaId: 'media-1', mimeType: 'image/jpeg' }] }]);
    const [message] = await t.run(ctx => ctx.db.query('messages').take(5));
    expect(message).toMatchObject({ role: 'user', content: '📷 Photo', timestamp: sent });
    const [event] = await t.run(ctx => ctx.db.query('channelEvents').take(5));
    expect(event).toMatchObject({ status: 'ignored', replyMode: 'ignored', messageText: '📷 Photo', userMessageId: message._id,
      attachments: [{ type: 'image', mediaId: 'media-1', mimeType: 'image/jpeg' }] });
    const session = (await t.run(ctx => ctx.db.get(event.sessionId!)))!;
    expect(session).toMatchObject({ inboxState: 'needs_staff', inboxReason: 'staff_reply', latestGuestMessageId: message._id });
    expect(await scheduledTurns(t)).toBe(0);
    const window = await t.run(ctx => getChannelReplyWindow(ctx, session));
    expect(window).toMatchObject({ applies: true, lastGuestMessageAt: sent });
  });

  it('answers media with a caption normally, with the media line in the turn text', async () => {
    const t = createHarness(convexTest);
    await accept(t, 'instagram', [{ eventKey: 'message:i-1', eventType: 'message', recipient: 'guest-1', accountId: 'ig-1', eventTimestamp: now(),
      messageText: 'Is this villa free?', attachments: [{ type: 'story_reply', url: 'https://cdn.example/s2' }] }]);
    const [event] = await t.run(ctx => ctx.db.query('channelEvents').take(5));
    expect(event).toMatchObject({ status: 'received', messageText: 'Is this villa free?\n↩️ Replied to your story: https://cdn.example/s2' });
    expect((await t.run(ctx => ctx.db.query('messages').take(5)))[0].content).toBe(event.messageText);
    expect(await scheduledTurns(t)).toBe(1);
  });
});

describe('P1-1 Messenger standby', () => {
  it('logs a standby guest message without an AI turn', async () => {
    const events = await adapters.facebook.normalize({ object: 'page', entry: [{ id: 'page-1', standby: [guestMessage({ mid: 's-1', text: 'Hello?' })] }] });
    expect(events[0]).toMatchObject({ eventType: 'message', standby: true, messageText: 'Hello?' });
    const t = createHarness(convexTest);
    await accept(t, 'facebook', events);
    expect((await t.run(ctx => ctx.db.query('messages').take(5))).map(m => m.content)).toEqual(['Hello?']);
    const [event] = await t.run(ctx => ctx.db.query('channelEvents').take(5));
    expect(event).toMatchObject({ status: 'ignored', standby: true });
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
    ]));
    expect(fb[0]).toMatchObject({ eventType: 'unsupported', transportNoise: true });
    expect(fb[1]).toMatchObject({ eventType: 'echo', appId: '263902037430900', recipient: 'guest-1', accountId: 'page-1', messageText: 'From Page Inbox' });
    const insta = await adapters.instagram.normalize(ig([{ sender: { id: 'ig-1' }, recipient: { id: 'guest-1' }, timestamp: now(), message: { mid: 'ie-1', is_echo: true, text: 'Sent from the IG app' } }]));
    expect(insta[0]).toMatchObject({ eventType: 'echo', recipient: 'guest-1', accountId: 'ig-1' });
    expect(insta[0].appId).toBeUndefined();
    const whatsappEchoes = await adapters.whatsapp.normalize(wa({ message_echoes: [{ id: 'we-1', from: '6620000000', to: '66810000000', to_user_id: 'TH.123', type: 'text', text: { body: 'Hi from the app' }, timestamp: waSeconds() }] }, 'smb_message_echoes'));
    expect(whatsappEchoes[0]).toMatchObject({ eventType: 'echo', recipient: 'TH.123', recipientPhone: '66810000000', messageText: 'Hi from the app' });
  });

  async function guestThread(channel: 'facebook' | 'instagram' = 'facebook') {
    const t = createHarness(convexTest);
    await accept(t, channel, [{ eventKey: 'message:g-1', eventType: 'message', recipient: 'guest-1', accountId: 'page-1', messageText: 'Do you have a pool?', eventTimestamp: now() }]);
    const event = (await t.run(ctx => ctx.db.query('channelEvents').take(1)))[0];
    return { t, event, sessionId: event.sessionId! };
  }
  const echo = (mid: string, text: string, extra: Partial<InboundEvent> = {}): InboundEvent =>
    ({ eventKey: `message:${mid}`, eventType: 'echo', recipient: 'guest-1', accountId: 'page-1', messageText: text, eventTimestamp: now(), ...extra });

  it('records a foreign echo as a staff reply, pauses the AI and withholds the in-flight turn; retries do not duplicate it', async () => {
    const { t, event, sessionId } = await guestThread();
    await t.mutation(internal.messaging.worker.claim, { eventId: event._id, token: 'turn' });
    await accept(t, 'facebook', [echo('e-1', 'Yes, a private pool.', { appId: '263902037430900' })]);
    await accept(t, 'facebook', [echo('e-1', 'Yes, a private pool.', { appId: '263902037430900' })]);
    const messages = await t.run(ctx => ctx.db.query('messages').withIndex('by_session', q => q.eq('sessionId', sessionId)).collect());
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

  it('records media echoes with a readable line', async () => {
    const { t, sessionId } = await guestThread('instagram');
    await accept(t, 'instagram', [echo('e-media', '', { messageText: undefined, attachments: [{ type: 'image', url: 'https://cdn.example/x.jpg' }] })]);
    const messages = await t.run(ctx => ctx.db.query('messages').withIndex('by_session', q => q.eq('sessionId', sessionId)).collect());
    expect(messages[1]).toMatchObject({ source: 'staff_native', content: '📷 Photo' });
  });

  it('ignores echoes of our own sends without an app ID: known message IDs, an in-flight reply, holding replies and cards', async () => {
    const { t, event, sessionId } = await guestThread('instagram');
    await t.mutation(internal.messaging.worker.claim, { eventId: event._id, token: 'turn' });
    await t.mutation(internal.messaging.worker.prepareDispatch, { eventId: event._id, claimToken: 'turn', text: 'Yes, every villa has a pool.', model: 'test' });
    await accept(t, 'instagram', [
      // The provider echo can arrive before commitTurn saves the message ID.
      echo('own-text', 'Yes, every villa has a pool.\n\nhttps://resort.example/rooms'),
      echo('own-holding', holdingReply('en', 2)),
      echo('own-card', '', { messageText: undefined, attachments: [{ type: 'template' }] }),
    ]);
    await t.run(ctx => ctx.db.patch(event._id, { providerMessageIds: ['own-mid'] }));
    await accept(t, 'instagram', [echo('own-mid', 'Different wording after a split')]);
    const messages = await t.run(ctx => ctx.db.query('messages').withIndex('by_session', q => q.eq('sessionId', sessionId)).collect());
    expect(messages).toHaveLength(1);
    expect((await t.run(ctx => ctx.db.get(sessionId)))?.aiPaused).toBeUndefined();
  });

  it('treats an app-ID-less echo right after our send as ours, and a later one as staff', async () => {
    const { t, event, sessionId } = await guestThread('instagram');
    await t.mutation(internal.messaging.worker.claim, { eventId: event._id, token: 'turn' });
    await t.mutation(internal.messaging.worker.prepareDispatch, { eventId: event._id, claimToken: 'turn', text: 'Short answer.', model: 'test' });
    expect(await t.mutation(internal.messaging.worker.beginDispatch, { eventId: event._id, claimToken: 'turn' })).toBe(true);
    // One chunk of a long card reply does not contain the whole saved answer.
    await accept(t, 'instagram', [echo('chunk-2', 'Tideglass Pool Residence · ฿18,400 https://resort.example/rooms/pool-villa')]);
    await t.mutation(internal.messaging.worker.commitTurn, { eventId: event._id, claimToken: 'turn' });
    vi.setSystemTime(now() + 60_000);
    await accept(t, 'instagram', [echo('staff-1', 'Let me check with the manager.')]);
    const messages = await t.run(ctx => ctx.db.query('messages').withIndex('by_session', q => q.eq('sessionId', sessionId)).collect());
    expect(messages.map(m => m.source ?? m.role)).toEqual(['user', 'assistant', 'staff_native']);
    expect((await t.run(ctx => ctx.db.get(sessionId)))?.aiPaused).toBe(true);
  });

  it('ignores an echo for a guest with no conversation', async () => {
    const t = createHarness(convexTest);
    await accept(t, 'facebook', [echo('e-orphan', 'Hello', { appId: '263902037430900' })]);
    expect(await t.run(ctx => ctx.db.query('conversations').take(5))).toHaveLength(0);
    expect(await t.run(ctx => ctx.db.query('messages').take(5))).toHaveLength(0);
  });

  it('records a WhatsApp Business app echo against the BSUID thread', async () => {
    vi.stubEnv('META_APP_ID', '1517776481860111');
    const t = createHarness(convexTest);
    await accept(t, 'whatsapp', [{ eventKey: 'message:w-1', eventType: 'message', recipient: 'TH.123', accountId: 'wa-1', messageText: 'Hi', eventTimestamp: now() }]);
    const events = await adapters.whatsapp.normalize(wa({ message_echoes: [{ id: 'we-1', from: '6620000000', to_user_id: 'TH.123', type: 'text', text: { body: 'Hello from reception' }, timestamp: waSeconds() }] }, 'smb_message_echoes'));
    await accept(t, 'whatsapp', events);
    const messages = await t.run(ctx => ctx.db.query('messages').take(5));
    expect(messages.map(m => m.source)).toEqual([undefined, 'staff_native']);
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
    const t = createHarness(convexTest);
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
    const t = createHarness(convexTest);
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
});
