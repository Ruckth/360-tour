import { SMS_CONSENT_WORDING_V1 } from '../shared/sms';
// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { asAdmin, createChatHarness } from '../testing/harness';
import { mappedPropertySlug } from './accountProperties';
import { adapters } from './channels';
import { computeTwilioSignature } from './channels/sms';

const LINE_NORTH = 'U00000000000000000000000000000001';
const LINE_SOUTH = 'U00000000000000000000000000000002';
const MAP = {
  line: { [LINE_NORTH]: 'north', [LINE_SOUTH]: 'south', Udraft: 'hidden', Unknown: 'nowhere' },
  facebook: { 'page-north': 'north' }, instagram: { 'ig-south': 'south' }, whatsapp: { 'phone-south': 'south' },
  email: { 'Stay@North.example': 'north' }, sms: { '+6621234567': 'north' },
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-04T06:00:00Z'));
  for (const name of ['LINE_CHANNEL_SECRET', 'FACEBOOK_APP_SECRET', 'INSTAGRAM_APP_SECRET', 'WHATSAPP_APP_SECRET']) vi.stubEnv(name, 'test-only');
  vi.stubEnv('MESSAGING_ACCOUNT_PROPERTIES', JSON.stringify(MAP));
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const villa = (slug: string, status: 'active' | 'draft' = 'active') => ({ slug, name: slug, tagline: '', description: '', pricePerNight: 10000, currency: 'THB',
  maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status });

async function setup() {
  const t = await createChatHarness(convexTest);
  const admin = await asAdmin(t);
  const [north, south] = await t.run(async ctx => [await ctx.db.insert('properties', villa('north')), await ctx.db.insert('properties', villa('south')),
    await ctx.db.insert('properties', villa('hidden', 'draft'))]);
  await admin.mutation(api.catalog.adminProperties.setStaffReplyHours, { propertyId: north, hours: 2 });
  await admin.mutation(api.catalog.adminProperties.setStaffReplyHours, { propertyId: south, hours: 6 });
  return { t, admin, north, south };
}
type T = Awaited<ReturnType<typeof setup>>['t'];

async function sign(raw: string, base64: boolean) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('test-only'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw)));
  return base64 ? btoa(String.fromCharCode(...bytes)) : `sha256=${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
}
async function post(t: T, channel: 'line' | 'facebook' | 'instagram' | 'whatsapp', body: unknown) {
  const raw = JSON.stringify(body);
  const header = channel === 'line' ? 'x-line-signature' : 'x-hub-signature-256';
  const response = await t.fetch(`/${channel}/webhook`, { method: 'POST', headers: { [header]: await sign(raw, channel === 'line') }, body: raw });
  expect(response.status).toBe(200);
}
/** LINE's real callback shape: the receiving bot is the body-level `destination`, never a per-event field. */
const lineCallback = (destination: string, id: string, event: Record<string, unknown>) => ({ destination, events: [{ webhookEventId: id,
  source: { type: 'user', userId: 'guest-1' }, replyToken: `reply-${id}`, timestamp: Date.now(), mode: 'active', ...event }] });
const contactPostback = { type: 'postback', postback: { data: 'intent=contact&locale=en' } };
const conversation = (t: T, channel: 'line' | 'facebook' | 'instagram' | 'whatsapp', account: string) => t.run(ctx => ctx.db.query('conversations')
  .withIndex('by_channel_and_channelAccountId_and_channelRecipientId', q => q.eq('channel', channel).eq('channelAccountId', account)).first());
/** The promise the guest's next AI turn states, read exactly as the turn loads it. */
async function turnPromise(t: T, sessionId: Id<'conversations'>) {
  const event = await t.run(ctx => ctx.db.query('channelEvents').withIndex('by_sessionId_and_status_and_createdAt', q => q.eq('sessionId', sessionId).eq('status', 'received')).first());
  const claim = await t.mutation(internal.messaging.worker.claim, { eventId: event!._id, token: `claim-${sessionId}` });
  expect(claim).not.toBeNull();
  return (await t.query(internal.concierge.runTurn.load, { eventId: event!._id, claimToken: `claim-${sessionId}` })).callbackHours;
}

describe('MESSAGING_ACCOUNT_PROPERTIES', () => {
  it('parses per-channel accounts exactly and never guesses', () => {
    expect(mappedPropertySlug('line', LINE_NORTH)).toBe('north');
    expect(mappedPropertySlug('email', 'stay@north.EXAMPLE')).toBe('north');
    expect(mappedPropertySlug('sms', ' +6621234567 ')).toBe('north');
    expect(mappedPropertySlug('facebook', 'page-south')).toBeUndefined();
    expect(mappedPropertySlug('instagram', 'page-north')).toBeUndefined();
    expect(mappedPropertySlug('line', undefined)).toBeUndefined();
    expect(mappedPropertySlug('line', LINE_NORTH, { MESSAGING_ACCOUNT_PROPERTIES: '{not json' })).toBeUndefined();
    expect(mappedPropertySlug('line', LINE_NORTH, { MESSAGING_ACCOUNT_PROPERTIES: '["north"]' })).toBeUndefined();
    expect(mappedPropertySlug('line', LINE_NORTH, {})).toBeUndefined();
  });

  it('normalizes the LINE destination as the signed receiving account', async () => {
    const [event] = await adapters.line.normalize(lineCallback(LINE_NORTH, 'n', { type: 'message', message: { id: 'm', type: 'text', text: 'Hi' } }));
    expect(event).toMatchObject({ accountId: LINE_NORTH, recipient: 'guest-1', messageText: 'Hi' });
    const [legacy] = await adapters.line.normalize({ events: [{ webhookEventId: 'x', type: 'follow', source: { type: 'user', userId: 'guest-1' } }] });
    expect(legacy).not.toHaveProperty('accountId');
  });

  it('gives two LINE accounts their own resort and promised hours through the real signed callback', async () => {
    const { t, north, south } = await setup();
    await post(t, 'line', lineCallback(LINE_NORTH, 'north-1', contactPostback));
    await post(t, 'line', lineCallback(LINE_SOUTH, 'south-1', contactPostback));
    const [a, b] = [await conversation(t, 'line', LINE_NORTH), await conversation(t, 'line', LINE_SOUTH)];
    expect(a).toMatchObject({ channelRecipientId: 'guest-1', propertyId: north, propertySlug: 'north', inboxHandoff: true, handoffPromisedHours: 2 });
    expect(b).toMatchObject({ channelRecipientId: 'guest-1', propertyId: south, propertySlug: 'south', inboxHandoff: true, handoffPromisedHours: 6 });
    expect(await turnPromise(t, a!._id)).toBe(2);
    expect(await turnPromise(t, b!._id)).toBe(6);
  });

  it('binds Messenger pages, Instagram accounts and WhatsApp phone numbers; unmapped accounts state no time', async () => {
    const { t, north, south } = await setup();
    const messenger = (page: string, mid: string) => ({ object: 'page', entry: [{ id: page, messaging: [{ sender: { id: 'fb-guest' }, recipient: { id: page },
      timestamp: Date.now(), postback: { mid, payload: 'intent=contact&locale=en' } }] }] });
    await post(t, 'facebook', messenger('page-north', 'p1'));
    await post(t, 'facebook', messenger('page-other', 'p2'));
    await post(t, 'instagram', { object: 'instagram', entry: [{ id: 'ig-south', messaging: [{ sender: { id: 'ig-guest' }, recipient: { id: 'ig-south' },
      timestamp: Date.now(), postback: { mid: 'i1', payload: 'intent=contact&locale=en' } }] }] });
    await post(t, 'whatsapp', { object: 'whatsapp_business_account', entry: [{ changes: [{ value: { metadata: { phone_number_id: 'phone-south' },
      contacts: [{ wa_id: '66800000001' }], messages: [{ id: 'w1', from: '66800000001', type: 'text', text: { body: 'Hello' }, timestamp: String(Math.floor(Date.now() / 1000)) }] } }] }] });

    expect(await conversation(t, 'facebook', 'page-north')).toMatchObject({ propertyId: north, propertySlug: 'north', handoffPromisedHours: 2 });
    const unmapped = await conversation(t, 'facebook', 'page-other');
    expect(unmapped).toMatchObject({ inboxHandoff: true, handoffPromisedHours: 0 });
    expect(unmapped).not.toHaveProperty('propertySlug');
    expect(await conversation(t, 'instagram', 'ig-south')).toMatchObject({ propertyId: south, propertySlug: 'south', handoffPromisedHours: 6 });
    expect(await conversation(t, 'whatsapp', 'phone-south')).toMatchObject({ propertyId: south, propertySlug: 'south' });
  });

  it('lets legacy unscoped rows acquire a resort without replacing an established property or a frozen promise', async () => {
    const { t, south } = await setup();
    const base = { channel: 'line' as const, channelRecipientId: 'guest-1', createdAt: Date.now(), messageCount: 0 };
    const [legacy, established] = await t.run(async ctx => [
      // Unscoped row with an already accepted callback promise of 6 hours and no property.
      await ctx.db.insert('conversations', { ...base, visitorId: 'line:guest-1', handoffPromisedHours: 6, inboxHandoff: true }),
      await ctx.db.insert('conversations', { ...base, channelRecipientId: 'guest-2', visitorId: 'line:guest-2', propertyId: south, propertySlug: 'south' }),
    ]);
    await post(t, 'line', lineCallback(LINE_NORTH, 'follow-1', { type: 'follow' }));
    await post(t, 'line', { destination: LINE_NORTH, events: [{ webhookEventId: 'g2', type: 'follow', source: { type: 'user', userId: 'guest-2' }, timestamp: Date.now() }] });
    expect(await t.run(ctx => ctx.db.get(legacy))).toMatchObject({ channelAccountId: LINE_NORTH, propertySlug: 'north', handoffPromisedHours: 6 });
    expect(await t.run(ctx => ctx.db.get(established))).toMatchObject({ channelAccountId: LINE_NORTH, propertyId: south, propertySlug: 'south' });
  });

  it('ignores mappings to draft or missing properties and malformed configuration', async () => {
    const { t } = await setup();
    const message = (destination: string, id: string) => lineCallback(destination, id, { type: 'message', message: { id, type: 'text', text: 'Hello' } });
    await post(t, 'line', message('Udraft', 'd1'));
    await post(t, 'line', message('Unknown', 'u1'));
    vi.stubEnv('MESSAGING_ACCOUNT_PROPERTIES', '{"line":');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await post(t, 'line', message(LINE_NORTH, 'n1'));
    for (const account of ['Udraft', 'Unknown', LINE_NORTH]) {
      const row = await conversation(t, 'line', account);
      expect(row).toBeTruthy();
      expect(row).not.toHaveProperty('propertySlug');
      expect(row).not.toHaveProperty('propertyId');
    }
  });
});

describe('staff-owned channels', () => {
  const EMAIL_SECRET = `whsec_${btoa('test-only-dummy-signing-key-0001')}`;
  async function svix(raw: string, id: string) {
    const at = Math.floor(Date.now() / 1000);
    const key = await crypto.subtle.importKey('raw', Uint8Array.from(atob(EMAIL_SECRET.slice(6)), c => c.charCodeAt(0)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${at}.${raw}`)));
    return { 'svix-id': id, 'svix-timestamp': String(at), 'svix-signature': `v1,${btoa(String.fromCharCode(...sig))}` };
  }

  it('scopes an email conversation and its fact draft to the resort address', async () => {
    const { t, admin, north } = await setup();
    vi.stubEnv('EMAIL_CHANNEL_INBOUND_ENABLED', '1');
    vi.stubEnv('RESEND_INBOUND_WEBHOOK_SECRET', EMAIL_SECRET);
    vi.stubEnv('EMAIL_CHANNEL_ADDRESSES', 'stay@north.example,hello@other.example');
    vi.stubEnv('RESEND_API_KEY', 're_test_dummy');
    await admin.mutation(api.concierge.businessFacts.adminSave, { title: 'Late check-out', body: 'North villa late check-out until 14:00.',
      searchText: 'late check-out checkout', source: 'North house rules', status: 'approved', propertyId: north });
    const deliver = async (emailId: string, to: string) => {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ object: 'email', id: emailId, from: 'guest@example.net', to: [to], subject: 'Late check-out',
        text: 'Can we check out late?', html: null, headers: { from: 'Guest <guest@example.net>' }, message_id: `<${emailId}@example.net>`,
        authentication: { spf: 'pass', dkim: 'pass', dmarc: 'pass' }, attachments: [] })));
      const raw = JSON.stringify({ type: 'email.received', created_at: '2026-12-04T00:00:00Z', data: { email_id: emailId, from: 'guest@example.net', to: [to], subject: 'Late check-out' } });
      expect((await t.fetch('/email/webhook', { method: 'POST', headers: await svix(raw, `evt_${emailId}`), body: raw })).status).toBe(200);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      return await t.run(ctx => ctx.db.query('conversations').withIndex('by_visitor', q => q.eq('visitorId', 'email:guest@example.net')).order('desc').take(5))
        .then(rows => rows.find(row => row.staffChannelAddress === to)!);
    };
    const mapped = await deliver('e1', 'stay@north.example');
    expect(mapped).toMatchObject({ propertyId: north, propertySlug: 'north' });
    const draft = await admin.query(api.messaging.aiAssist.emailDraft, { sessionId: mapped._id, guestMessageId: mapped.latestGuestMessageId! });
    expect(draft).toMatchObject({ kind: 'proposal', evidence: [{ scope: 'property', propertySlug: 'north' }] });

    const other = await deliver('e2', 'hello@other.example');
    expect(other).not.toHaveProperty('propertySlug');
    expect(await admin.query(api.messaging.aiAssist.emailDraft, { sessionId: other._id, guestMessageId: other.latestGuestMessageId! })).toMatchObject({ kind: 'checking' });
  });

  it.each([false, true])('uses the consent property before the SMS receiving account mapping (prior consent: %s)', async hasConsent => {
    const { t, admin, north, south } = await setup();
    const url = 'https://resort-test.convex.site/sms/webhook', token = 'test-only-twilio-auth-token-0001';
    for (const [name, value] of Object.entries({ SMS_CHANNEL_INBOUND_ENABLED: '1', TWILIO_ACCOUNT_SID: 'AC00000000000000000000000000000001', TWILIO_AUTH_TOKEN: token,
      SMS_TWILIO_WEBHOOK_URL: url, SMS_CHANNEL_SENDERS: '+6621234567', SMS_TWO_WAY_NUMBERS: '+6621234567', SMS_DEFAULT_SENDER: '+6621234567' })) vi.stubEnv(name, value);
    if (hasConsent) {
      await admin.mutation(api.messaging.smsPilot.recordSmsConsent, {
        accountAddress: '+6621234567', phone: '+66812345678', status: 'opted_in',
        source: 'written_form', wordingVersion: SMS_CONSENT_WORDING_V1.version, propertyId: south,
      });
    }
    const form = new URLSearchParams({ MessageSid: 'SM00000000000000000000000000000001', AccountSid: 'AC00000000000000000000000000000001',
      From: '+66812345678', To: '+6621234567', Body: 'Hello' });
    const response = await t.fetch('/sms/webhook', { method: 'POST', body: form.toString(), headers: { 'content-type': 'application/x-www-form-urlencoded',
      'x-twilio-signature': await computeTwilioSignature(url, [...form.entries()], token) } });
    expect(response.status).toBe(200);
    expect(await t.run(ctx => ctx.db.query('conversations').withIndex('by_visitor', q => q.eq('visitorId', 'sms:+66812345678')).first()))
      .toMatchObject({ channel: 'sms', staffChannelAddress: '+6621234567', propertyId: hasConsent ? south : north, ...(hasConsent ? {} : {propertySlug:'north'}) });
  });
});
