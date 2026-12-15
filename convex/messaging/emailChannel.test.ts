// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { asAdmin, createHarness } from '../testing/harness';
import { buildReplyPayload, cleanBody, outboundRefKey, receivedEvent, resortRecipient, sendEmailReply, sentEvent, threadRefKey, verifyResendWebhook } from './channels/email';

const SECRET = `whsec_${btoa('test-only-dummy-signing-key-0001')}`;
const RESORT = 'hello@inbound.example.com';
const GUEST = 'guest@example.net';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('EMAIL_CHANNEL_INBOUND_ENABLED', '1');
  vi.stubEnv('RESEND_INBOUND_WEBHOOK_SECRET', SECRET);
  vi.stubEnv('EMAIL_CHANNEL_ADDRESSES', `${RESORT}, other@inbound.example.com`);
  vi.stubEnv('RESEND_API_KEY', 're_test_dummy');
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function signed(raw: string, { id = 'msg_1', at = Math.floor(Date.now() / 1000), secret = SECRET } = {}) {
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(atob(secret.slice(6)), c => c.charCodeAt(0)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${at}.${raw}`)));
  return { 'svix-id': id, 'svix-timestamp': String(at), 'svix-signature': `v1,${btoa(String.fromCharCode(...sig))}` };
}
const webhookBody = (emailId: string, to = [RESORT]) => JSON.stringify({ type: 'email.received', created_at: '2026-12-04T00:00:00Z', data: { email_id: emailId, from: GUEST, to, message_id: '<m@x>', subject: 'Hi' } });

type Mail = { from?: string; to?: string[]; subject?: string; text?: string | null; html?: string | null; messageId?: string; references?: string; dmarc?: string; spf?: string; dkim?: string };
function resource(mail: Mail = {}) {
  return {
    object: 'email', id: 'e', from: mail.from ?? GUEST, to: mail.to ?? [RESORT], subject: mail.subject ?? 'Airport transfer', text: mail.text ?? 'Can you book a transfer?', html: mail.html ?? null,
    headers: { from: `Ana Guest <${mail.from ?? GUEST}>`, ...(mail.references ? { references: mail.references } : {}) }, message_id: mail.messageId ?? '<g1@example.net>',
    authentication: { spf: mail.spf ?? 'pass', dkim: mail.dkim ?? 'pass', dmarc: mail.dmarc ?? 'pass' }, attachments: [],
  };
}
/** Delivers one received email through the real webhook, scheduled fetch and record path. */
async function deliver(t: ReturnType<typeof createHarness>, emailId: string, mail: Mail = {}) {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(resource(mail))));
  const raw = webhookBody(emailId, mail.to);
  const response = await t.fetch('/email/webhook', { method: 'POST', headers: await signed(raw, { id: `evt_${emailId}` }), body: raw });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  return response;
}
const conversations = (t: ReturnType<typeof createHarness>) => t.run(ctx => ctx.db.query('conversations').take(20));

describe('email channel adapter', () => {
  it('verifies Resend signatures over the exact body and rejects stale or forged deliveries', async () => {
    const raw = webhookBody('e1');
    const headers = new Headers(await signed(raw));
    expect(await verifyResendWebhook(raw, headers, SECRET)).toBe(true);
    expect(await verifyResendWebhook(`${raw} `, headers, SECRET)).toBe(false);
    expect(await verifyResendWebhook(raw, headers, `whsec_${btoa('another-dummy-key')}`)).toBe(false);
    expect(await verifyResendWebhook(raw, new Headers(await signed(raw, { at: Math.floor(Date.now() / 1000) - 301 })), SECRET)).toBe(false);
    expect(await verifyResendWebhook(raw, headers, undefined)).toBe(false);
  });

  it('accepts only received events for configured resort addresses and their reply aliases', () => {
    expect(receivedEvent({ type: 'email.delivered', data: { email_id: 'x' } })).toBeNull();
    expect(resortRecipient(['Front Desk <HELLO@inbound.example.com>'], process.env)).toEqual({ address: RESORT });
    expect(resortRecipient(['hello+abcdefghijklmnopqrstuvwx@inbound.example.com'], process.env)).toEqual({ address: RESORT, token: 'abcdefghijklmnopqrstuvwx' });
    expect(resortRecipient(['hello+short@inbound.example.com'], process.env)).toEqual({ address: RESORT });
    expect(resortRecipient(['someone@elsewhere.example'], process.env)).toBeNull();
  });

  it('turns untrusted HTML into plain text and drops quoted history', () => {
    const body = cleanBody(null, '<style>p{}</style><p>Hello &amp; <b>thanks</b><script>alert(1)</script></p><img src=x onerror=alert(1)>Two&#x3c;three<br>On Mon, Dec 1, 2026 Resort wrote:<br>&gt; old text');
    expect(body).toBe('Hello & thanks\nTwo<three');
    expect(cleanBody(null, 'Welcome<!-- internal\nnote -->back')).toBe('Welcome back');
    expect(cleanBody('New question\n> quoted line', null)).toBe('New question');
  });

  it('builds a plain-text and escaped HTML reply with parent thread headers and no header injection', () => {
    const payload = buildReplyPayload({ from: RESORT, to: GUEST, replyTo: 'hello+t@inbound.example.com', subject: 'Re: Transfer\r\nBcc: x@evil.example', text: '<b>Yes</b> & see you\nsoon', threadIds: ['<a@x>', 'bad id', '<b@x>'] });
    expect(payload.subject).toBe('Re: Transfer Bcc: x@evil.example');
    expect(payload.text).toBe('<b>Yes</b> & see you\nsoon');
    expect(payload.html).toContain('&lt;b&gt;Yes&lt;/b&gt; &amp; see you<br>soon');
    expect(payload.headers).toEqual({ 'In-Reply-To': '<b@x>', References: '<a@x> <b@x>' });
  });

  it('renders a staff-labelled tour link as an accessible email action with an identical plain-text alternative', () => {
    const text = 'Tour & photos: https://resort.example/rooms/pool?from=chat&lang=en\nOther details stay in this reply.';
    const reply = { from: RESORT, to: GUEST, replyTo: RESORT, subject: 'Tour', text, threadIds: [] };
    const payload = buildReplyPayload(reply);
    expect(payload.text).toBe(text);
    expect(payload.html).toContain('href="https://resort.example/rooms/pool?from=chat&amp;lang=en"');
    expect(payload.html).toContain('>Tour &amp; photos</a>');
    expect(buildReplyPayload({...reply, text: 'Open: https://user:pass@resort.example/rooms'}).html).not.toContain('<a ');
  });

  it('sends with an Idempotency-Key and never reports an ambiguous result as rejected', async () => {
    const reply = { from: RESORT, to: GUEST, replyTo: 'r@x.example', subject: 'S', text: 'T', threadIds: [] };
    const transport = vi.fn(async () => Response.json({ id: 'sent-1' }));
    expect(await sendEmailReply(reply, 'req-1', process.env, transport)).toEqual({ state: 'sent', id: 'sent-1' });
    expect((transport.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toMatchObject({ 'idempotency-key': 'staff-reply/req-1' });
    expect((await sendEmailReply(reply, 'req-1', process.env, async () => new Response('', { status: 500 }))).state).toBe('uncertain');
    expect((await sendEmailReply(reply, 'req-1', process.env, async () => { throw new Error('reset'); })).state).toBe('uncertain');
    expect((await sendEmailReply(reply, 'req-1', process.env, async () => new Response('', { status: 422 }))).state).toBe('rejected');
  });
});

describe('email ingress', () => {
  it('acknowledges and drops deliveries while switched off, and rejects unsigned deliveries', async () => {
    const t = createHarness(convexTest);
    const raw = webhookBody('e0');
    vi.stubEnv('EMAIL_CHANNEL_INBOUND_ENABLED', '');
    const off = await t.fetch('/email/webhook', { method: 'POST', headers: await signed(raw), body: raw });
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ ok: true, processed: 0 });
    expect(await t.run(ctx => ctx.db.query('staffChannelInbound').take(5))).toHaveLength(0);
    vi.stubEnv('EMAIL_CHANNEL_INBOUND_ENABLED', '1');
    expect((await t.fetch('/email/webhook', { method: 'POST', body: raw })).status).toBe(401);
    expect(await t.run(ctx => ctx.db.query('staffChannelInbound').take(5))).toHaveLength(0);
  });

  it('records a duplicate webhook once, for staff only, with no automatic reply', async () => {
    const t = createHarness(convexTest);
    expect((await deliver(t, 'e1')).status).toBe(200);
    const again = await deliver(t, 'e1');
    expect(await again.json()).toEqual({ ok: true, processed: 0 });
    const [session] = await conversations(t);
    expect(await conversations(t)).toHaveLength(1);
    expect(session).toMatchObject({ channel: 'email', visitorEmail: GUEST, visitorName: 'Ana Guest', staffChannelAddress: RESORT, aiPaused: true, inboxState: 'needs_staff' });
    const messages = await t.run(ctx => ctx.db.query('messages').take(5));
    expect(messages).toMatchObject([{ role: 'user', content: 'Subject: Airport transfer\n\nCan you book a transfer?' }]);
    expect(await t.run(ctx => ctx.db.query('channelEvents').take(5))).toHaveLength(0);
    expect(await t.run(ctx => ctx.db.query('staffChannelInbound').take(5))).toMatchObject([{ status: 'recorded', attempts: 1 }]);
  });

  it('removes private thread references on deletion and keeps a repeated inbound email from recreating the chat', async () => {
    const t = createHarness(convexTest);
    const owner = await asAdmin(t);
    await deliver(t, 'email-delete-fixture');
    const [session] = await conversations(t);
    await t.run(ctx => ctx.db.patch(session._id, { adminStatus: 'archived' }));
    await owner.mutation(api.messaging.adminChat.deleteArchivedSession, {sessionId: session._id});
    expect(await t.run(ctx => ctx.db.query('staffChannelRefs').withIndex('by_sessionId', q => q.eq('sessionId', session._id)).first())).toBeNull();
    const receipt = await t.run(ctx => ctx.db.query('staffChannelInbound').first());
    expect(receipt?.status).toBe('recorded');
    expect(receipt?.sessionId).toBeUndefined();
    expect(receipt?.messageId).toBeUndefined();
    await deliver(t, 'email-delete-fixture');
    expect(await conversations(t)).toHaveLength(0);
  });

  it('keeps a reply chain of three emails in one conversation via References and the Reply-To token', async () => {
    const t = createHarness(convexTest);
    await deliver(t, 'e1');
    await deliver(t, 'e2', { messageId: '<g2@example.net>', references: '<g1@example.net> <resend-out@x>', text: 'Two adults.' });
    const [session] = await conversations(t);
    const alias = `hello+${session.emailThread!.replyToken}@inbound.example.com`;
    // No References and only a gray DMARC result: the private token still threads for the same sender.
    await deliver(t, 'e3', { to: [alias], messageId: '<g3@example.net>', dmarc: 'gray', text: 'Arriving at 6 pm.' });
    expect(await conversations(t)).toHaveLength(1);
    const messages = await t.run(ctx => ctx.db.query('messages').withIndex('by_session', q => q.eq('sessionId', session._id)).take(10));
    expect(messages.map(m => m.content)).toEqual(['Subject: Airport transfer\n\nCan you book a transfer?', 'Two adults.', 'Arriving at 6 pm.']);
  });

  it('never merges a spoofed sender, another resort address or unauthenticated headers into a guest thread', async () => {
    const t = createHarness(convexTest);
    await deliver(t, 'e1');
    const [guest] = await conversations(t);
    const alias = `hello+${guest.emailThread!.replyToken}@inbound.example.com`;
    await deliver(t, 'x1', { from: 'attacker@evil.example', references: '<g1@example.net>', to: [alias] });
    await deliver(t, 'x2', { references: '<g1@example.net>', dmarc: 'fail', spf: 'fail', dkim: 'fail', to: [alias], messageId: '<x2@evil>' });
    await deliver(t, 'x3', { references: '<g1@example.net>', dmarc: 'gray', messageId: '<x3@evil>' });
    await deliver(t, 'x4', { references: '<g1@example.net>', to: ['other@inbound.example.com'], messageId: '<x4@evil>' });
    const rows = await conversations(t);
    expect(rows).toHaveLength(5);
    const original = await t.run(ctx => ctx.db.query('messages').withIndex('by_session', q => q.eq('sessionId', guest._id)).take(10));
    expect(original).toHaveLength(1);
    // An unauthenticated mail never registers its Message-ID as a thread reference.
    expect(await t.run(ctx => ctx.db.query('staffChannelRefs').withIndex('by_channel_and_refKey', q => q.eq('channel', 'email').eq('refKey', threadRefKey(RESORT, GUEST, '<x3@evil>'))).first())).toBeNull();
  });

  it('retries a failed content fetch with backoff, then records a failure without a conversation', async () => {
    const t = createHarness(convexTest);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    const raw = webhookBody('e9');
    expect((await t.fetch('/email/webhook', { method: 'POST', headers: await signed(raw), body: raw })).status).toBe(200);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await t.run(ctx => ctx.db.query('staffChannelInbound').take(5))).toMatchObject([{ status: 'failed', attempts: 6, error: 'Resend returned HTTP 503' }]);
    expect(await conversations(t)).toHaveLength(0);
  });
});

describe('durable inbound processing', () => {
  const insertPending = (t: ReturnType<typeof createHarness>, emailId: string, extra: { attempts?: number } = {}) => t.run(ctx => ctx.db.insert('staffChannelInbound', {
    channel: 'email', providerKey: emailId, accountAddress: RESORT, status: 'pending', attempts: extra.attempts ?? 0,
    nextAttemptAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now(),
  }));
  const inbound = (t: ReturnType<typeof createHarness>) => t.run(ctx => ctx.db.query('staffChannelInbound').take(5));

  it('reclaims a stale lease after a crashed worker, and a repeated webhook during the lease records nothing twice', async () => {
    const t = createHarness(convexTest);
    const inboundId = await insertPending(t, 'e5');
    // The worker claims, then dies before reading or recording (at-most-once action crash).
    expect(await t.mutation(internal.messaging.staffInbox.claimInbound, { inboundId })).toEqual({ providerKey: 'e5' });
    expect(await t.mutation(internal.messaging.staffInbox.claimInbound, { inboundId })).toBeNull();
    // Resend redelivers while the lease is live: acknowledged, not re-run.
    const fetchMock = vi.fn(async () => Response.json(resource()));
    vi.stubGlobal('fetch', fetchMock);
    const raw = webhookBody('e5');
    const again = await t.fetch('/email/webhook', { method: 'POST', headers: await signed(raw, { id: 'evt_e5b' }), body: raw });
    expect(await again.json()).toEqual({ ok: true, processed: 0 });
    // The row's own watchdog reclaims it when the lease ends.
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await inbound(t)).toMatchObject([{ status: 'recorded', attempts: 2 }]);
    expect(await inbound(t).then(rows => rows[0].leaseExpiresAt)).toBeUndefined();
    expect(await conversations(t)).toHaveLength(1);
    expect(await t.run(ctx => ctx.db.query('messages').take(5))).toHaveLength(1);
  });

  it('re-kicks a pending row with no scheduled work when the webhook is delivered again', async () => {
    const t = createHarness(convexTest);
    await insertPending(t, 'e6', { attempts: 1 });
    expect((await deliver(t, 'e6')).status).toBe(200);
    expect(await inbound(t)).toMatchObject([{ status: 'recorded', attempts: 2 }]);
    expect(await conversations(t)).toHaveLength(1);
  });

  it('gives up after the attempt budget even when every worker crashes', async () => {
    const t = createHarness(convexTest);
    const inboundId = await insertPending(t, 'e7', { attempts: 6 });
    expect(await t.mutation(internal.messaging.staffInbox.claimInbound, { inboundId })).toBeNull();
    expect(await inbound(t)).toMatchObject([{ status: 'failed', attempts: 6, error: 'Processing did not finish' }]);
  });

  it('leaves pending rows untouched while inbound is off, then resumes them in a bounded batch', async () => {
    const t = createHarness(convexTest);
    const inboundId = await insertPending(t, 'e8');
    vi.stubEnv('EMAIL_CHANNEL_INBOUND_ENABLED', '');
    expect(await t.mutation(internal.messaging.staffInbox.claimInbound, { inboundId })).toBeNull();
    expect(await t.mutation(internal.messaging.staffInbox.resumePendingEmail, {})).toBe(0);
    expect(await inbound(t)).toMatchObject([{ status: 'pending', attempts: 0 }]);
    vi.stubEnv('EMAIL_CHANNEL_INBOUND_ENABLED', '1');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(resource())));
    expect(await t.mutation(internal.messaging.staffInbox.resumePendingEmail, {})).toBe(1);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await inbound(t)).toMatchObject([{ status: 'recorded', attempts: 1 }]);
  });
});

describe('staff email replies', () => {
  async function emailSession() {
    const t = createHarness(convexTest);
    await deliver(t, 'e1');
    await deliver(t, 'e2', { messageId: '<g2@example.net>', references: '<g1@example.net>', text: 'Two adults.' });
    const [session] = await conversations(t);
    return { t, admin: await asAdmin(t), sessionId: session._id as Id<'conversations'>, token: session.emailThread!.replyToken };
  }

  it('refuses a claim while replies are turned off, leaving the inbox untouched', async () => {
    const { t, admin, sessionId } = await emailSession();
    await expect(admin.mutation(api.messaging.adminReply.claim, { sessionId, requestId: 'ea8aea93-80b4-41b0-8915-a0e70c776d4d', content: 'Hi' })).rejects.toThrow(/turned off/);
    expect(await t.run(ctx => ctx.db.query('adminReplyAttempts').take(5))).toHaveLength(0);
  });

  it('sends one threaded email through claim → deliverReply → complete', async () => {
    const { t, admin, sessionId, token } = await emailSession();
    vi.stubEnv('EMAIL_CHANNEL_REPLY_ENABLED', '1');
    const send = vi.fn(async () => Response.json({ id: 'out-1' }));
    vi.stubGlobal('fetch', send);
    expect(await admin.mutation(api.messaging.adminReply.claim, { sessionId, requestId: '4bafb3d0-c486-4848-8592-99854e083290', content: 'Booked <b>6 pm</b>' })).toMatchObject({ state: 'new', channel: 'email', recipient: GUEST });
    await admin.action(api.messaging.staffInbox.deliverReply, { requestId: '4bafb3d0-c486-4848-8592-99854e083290' });
    await admin.action(api.messaging.staffInbox.deliverReply, { requestId: '4bafb3d0-c486-4848-8592-99854e083290' });
    expect(send).toHaveBeenCalledTimes(1);
    const [url, init] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init.headers).toMatchObject({ 'idempotency-key': 'staff-reply/4bafb3d0-c486-4848-8592-99854e083290' });
    expect(JSON.parse(init.body as string)).toMatchObject({
      from: RESORT, to: [GUEST], reply_to: [`hello+${token}@inbound.example.com`], subject: 'Re: Airport transfer', text: 'Booked <b>6 pm</b>',
      html: expect.stringContaining('Booked &lt;b&gt;6 pm&lt;/b&gt;'), headers: { 'In-Reply-To': '<g2@example.net>', References: '<g1@example.net> <g2@example.net>' },
    });
    expect(await t.run(ctx => ctx.db.query('adminReplyAttempts').take(5))).toMatchObject([{ status: 'sent' }]);
    expect(await t.run(ctx => ctx.db.get(sessionId))).toMatchObject({ inboxState: 'done' });
  });

  /** Routes Resend calls: POST /emails accepts, GET /emails/{id} returns `sent`, GET /emails/receiving/* returns `mail`. */
  function resendStub(sent: () => Response, mail: Mail = {}) {
    return vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return Response.json({ id: '4ef9a417-02e9-4d39-ad75-9611e0fcc33c' });
      if (url.includes('/emails/receiving/')) return Response.json(resource(mail));
      return sent();
    });
  }
  const OUT_ID = '4ef9a417-02e9-4d39-ad75-9611e0fcc33c';
  const OUT_MSGID = '<0100018f-out@email.amazonses.com>';

  it('threads a guest reply that references only the outbound Message-ID, never the Resend API id', async () => {
    const { t, admin, sessionId } = await emailSession();
    vi.stubEnv('EMAIL_CHANNEL_REPLY_ENABLED', '1');
    const stub = resendStub(() => Response.json({ object: 'email', id: OUT_ID, message_id: OUT_MSGID, from: RESORT, to: [GUEST] }));
    vi.stubGlobal('fetch', stub);
    await admin.mutation(api.messaging.adminReply.claim, { sessionId, requestId: '85927882-5305-42b9-8163-6b8f0c26380c', content: 'See you at 6.' });
    await admin.action(api.messaging.staffInbox.deliverReply, { requestId: '85927882-5305-42b9-8163-6b8f0c26380c' });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const refs = await t.run(ctx => ctx.db.query('staffChannelRefs').withIndex('by_sessionId', q => q.eq('sessionId', sessionId)).take(20));
    expect(refs.map(r => r.refKey)).toContain(threadRefKey(RESORT, GUEST, OUT_MSGID));
    expect(refs.map(r => r.refKey)).not.toContain(outboundRefKey(OUT_ID));
    expect(refs.some(r => r.refKey.includes(`<${OUT_ID}>`))).toBe(false);
    // The guest's client drops the alias and replies to the base address, referencing only our email.
    await deliver(t, 'e4', { messageId: '<g4@example.net>', references: OUT_MSGID, text: 'Perfect, thanks.' });
    // Another verified sender copying the same References starts its own conversation.
    await deliver(t, 'x5', { from: 'other@example.org', messageId: '<x5@example.org>', references: OUT_MSGID });
    expect(await conversations(t)).toHaveLength(2);
    const messages = await t.run(ctx => ctx.db.query('messages').withIndex('by_session', q => q.eq('sessionId', sessionId)).take(10));
    expect(messages.map(m => m.content)).toContain('Perfect, thanks.');
  });

  it('never resends when the Message-ID lookup fails, and accepts email.sent only for the stored resort→guest pair', async () => {
    const { t, admin, sessionId } = await emailSession();
    vi.stubEnv('EMAIL_CHANNEL_REPLY_ENABLED', '1');
    const stub = resendStub(() => new Response('', { status: 503 }));
    vi.stubGlobal('fetch', stub);
    await admin.mutation(api.messaging.adminReply.claim, { sessionId, requestId: 'fde5a3d2-1d83-4c42-8c00-41dcbb8d7882', content: 'Done.' });
    await admin.action(api.messaging.staffInbox.deliverReply, { requestId: 'fde5a3d2-1d83-4c42-8c00-41dcbb8d7882' });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(stub.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
    expect(stub.mock.calls.filter(([url]) => url === `https://api.resend.com/emails/${OUT_ID}`)).toHaveLength(5);
    expect(await t.run(ctx => ctx.db.query('adminReplyAttempts').take(5))).toMatchObject([{ status: 'sent' }]);
    await admin.action(api.messaging.staffInbox.deliverReply, { requestId: 'fde5a3d2-1d83-4c42-8c00-41dcbb8d7882' });
    expect(stub.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
    const sentWebhook = async (from: string, to: string[], id: string) => {
      const raw = JSON.stringify({ type: 'email.sent', created_at: '2026-12-04T00:00:00Z', data: { email_id: OUT_ID, message_id: OUT_MSGID, from, to, subject: 'Re: Airport transfer' } });
      return (await t.fetch('/email/webhook', { method: 'POST', headers: await signed(raw, { id }), body: raw })).json();
    };
    expect(sentEvent({ type: 'email.sent', data: { email_id: OUT_ID, message_id: OUT_ID } })).toBeNull();
    // An independent resort's address (same Resend account) or another recipient cannot claim the send.
    expect(await sentWebhook('other@inbound.example.com', [GUEST], 'evt_s1')).toEqual({ ok: true, processed: 0 });
    expect(await sentWebhook(RESORT, ['attacker@evil.example'], 'evt_s2')).toEqual({ ok: true, processed: 0 });
    expect(await sentWebhook(`Front Desk <${RESORT}>`, [GUEST], 'evt_s3')).toEqual({ ok: true, processed: 1 });
    expect(await sentWebhook(RESORT, [GUEST], 'evt_s4')).toEqual({ ok: true, processed: 0 });
    const keys = (await t.run(ctx => ctx.db.query('staffChannelRefs').withIndex('by_sessionId', q => q.eq('sessionId', sessionId)).take(20))).map(r => r.refKey);
    expect(keys).toContain(threadRefKey(RESORT, GUEST, OUT_MSGID));
    expect(keys).not.toContain(outboundRefKey(OUT_ID));
  });

  it('keeps the Reply-To token and consent routing out of the desk list and detail', async () => {
    const { admin, sessionId, token } = await emailSession();
    const detail = await admin.query(api.messaging.adminChat.getSessionDetail, { sessionId });
    expect(detail?.session).toMatchObject({ channel: 'email', staffChannelAddress: RESORT });
    expect(detail?.session).not.toHaveProperty('emailThread');
    const list = await admin.query(api.messaging.adminChat.listSessions, { status: 'all' });
    expect(list.sessions.map(s => s._id)).toContain(sessionId);
    expect(JSON.stringify([detail, list])).not.toContain(token);
  });

  it('fails an ambiguous send for staff review instead of retrying', async () => {
    const { t, admin, sessionId } = await emailSession();
    vi.stubEnv('EMAIL_CHANNEL_REPLY_ENABLED', '1');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 502 })));
    await admin.mutation(api.messaging.adminReply.claim, { sessionId, requestId: '46cf3063-4526-4086-8ccc-587eae540016', content: 'Hello' });
    await expect(admin.action(api.messaging.staffInbox.deliverReply, { requestId: '46cf3063-4526-4086-8ccc-587eae540016' })).rejects.toThrow(/could not be confirmed/);
    expect(await t.run(ctx => ctx.db.query('adminReplyAttempts').take(5))).toMatchObject([{ status: 'failed' }]);
    expect(await t.run(ctx => ctx.db.get(sessionId))).toMatchObject({ inboxState: 'needs_staff', inboxReason: 'send_failed' });
    await expect(admin.action(api.messaging.staffInbox.deliverReply, { requestId: '46cf3063-4526-4086-8ccc-587eae540016' })).rejects.toThrow(/already attempted/);
  });

  it('cannot run the transport without chat desk access', async () => {
    const { t } = await emailSession();
    await expect(t.action(api.messaging.staffInbox.deliverReply, { requestId: '95641e96-75ad-445c-849c-5de8a66578c6' })).rejects.toThrow();
    await expect(t.mutation(internal.messaging.staffInbox.acceptEmail, { emailId: 'e1', accountAddress: RESORT })).resolves.toBe(false);
  });
});
