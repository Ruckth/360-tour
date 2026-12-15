// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import { asAdmin, createHarness } from '../testing/harness';
import {
  SMS_CONSENT_WORDING_V1,
  analyzeSmsSegments,
  checkSmsUrlPolicy,
  normalizeSmsDestination,
  oneWaySmsPolicyError,
} from '../shared/sms';
import {
  SmsUncertainError,
  computeTwilioSignature,
  configuredTwoWayNumbers,
  sendSmsReply,
  smsSenderCapability,
  verifyTwilioSignature,
} from './channels/sms';

const ACCOUNT_SID = 'AC00000000000000000000000000000001';
const AUTH_TOKEN = 'test-only-twilio-auth-token-0001';
const WEBHOOK_URL = 'https://resort-test.convex.site/sms/webhook';
const TWO_WAY_NUMBER = '+6621234567';
const UNVERIFIED_NUMBER = '+6629999999';
const ONE_WAY_ALPHA = 'AuralisCove';
const GUEST_TH = '+66812345678';
const GUEST_OTHER = '+66899998888';
const HELP_CONTACT = 'stay@auraliscove.example';

function configureSmsEnv(overrides: Record<string, string> = {}) {
  vi.stubEnv('SMS_CHANNEL_INBOUND_ENABLED', '1');
  vi.stubEnv('SMS_CHANNEL_REPLY_ENABLED', '1');
  vi.stubEnv('TWILIO_ACCOUNT_SID', ACCOUNT_SID);
  vi.stubEnv('TWILIO_AUTH_TOKEN', AUTH_TOKEN);
  vi.stubEnv('SMS_TWILIO_WEBHOOK_URL', WEBHOOK_URL);
  vi.stubEnv('SMS_CHANNEL_SENDERS', `${TWO_WAY_NUMBER},${UNVERIFIED_NUMBER},${ONE_WAY_ALPHA}`);
  vi.stubEnv('SMS_TWO_WAY_NUMBERS', TWO_WAY_NUMBER);
  vi.stubEnv('SMS_DEFAULT_SENDER', TWO_WAY_NUMBER);
  vi.stubEnv('SMS_ALLOWED_URL_DOMAINS', 'auraliscove.example');
  vi.stubEnv('SMS_HELP_CONTACT', HELP_CONTACT);
  for (const [key, value] of Object.entries(overrides)) {
    vi.stubEnv(key, value);
  }
}

async function postSignedSms(
  t: ReturnType<typeof createHarness>,
  params: Record<string, string>,
  options: {
    signUrl?: string;
    authToken?: string;
    extraHeaders?: Record<string, string>;
    requestPath?: string;
  } = {},
) {
  const form = new URLSearchParams(params);
  const sig = await computeTwilioSignature(
    options.signUrl ?? WEBHOOK_URL,
    [...form.entries()],
    options.authToken ?? AUTH_TOKEN,
  );
  return await t.fetch(options.requestPath ?? '/sms/webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
      'x-twilio-signature': sig,
      ...(options.extraHeaders ?? {}),
    },
    body: form.toString(),
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  configureSmsEnv();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('SMS pure rules: segments, Thailand URL policy, E.164 and one-way routes', () => {
  it('matches Twilio GSM-7 and UCS-2 segment counts for English and Thai samples', () => {
    const english = 'Auralis Cove: Pool villa, 14-16 Feb, 2 adults, THB 18,400. Reply 1 for a tour or 2 for the resort team.';
    expect(analyzeSmsSegments(english)).toMatchObject({
      encoding: 'GSM-7',
      units: 103,
      segments: 1,
      perSegment: 160,
      remaining: 57,
    });

    const thai = 'พูลวิลล่าว่าง 14-16 ก.พ. สำหรับ 2 คน รวม 18,400 บาท ตอบ 1 เพื่อดูห้องพัก หรือ 2 เพื่อคุยกับทีมรีสอร์ต';
    expect(analyzeSmsSegments(thai)).toMatchObject({
      encoding: 'UCS-2',
      units: 101,
      segments: 2,
      perSegment: 67,
      remaining: 33,
    });

    // GSM-7 extended char (€ = 2 septets) at boundary 153 moves cleanly to segment 2.
    const boundary = `${'a'.repeat(152)}€`;
    expect(analyzeSmsSegments(boundary)).toMatchObject({
      encoding: 'GSM-7',
      units: 154,
      segments: 1, // fits single 160-septet segment
    });
    const multiBoundary = `${'a'.repeat(152)}€${'b'.repeat(20)}`;
    expect(analyzeSmsSegments(multiBoundary)).toMatchObject({
      encoding: 'GSM-7',
      units: 174,
      segments: 2,
      perSegment: 153,
      remaining: 153 - 22, // € (2) + 20 'b's in segment 2
    });

    // Smart quote forces UCS-2 and surfaces the offending non-GSM char.
    expect(analyzeSmsSegments('We’ll see you soon')).toMatchObject({
      encoding: 'UCS-2',
      segments: 1,
      nonGsmChars: ['’'],
    });
  });

  it('enforces Thailand full HTTPS URL policy and blocks shorteners, http, bare and unregistered links', () => {
    expect(checkSmsUrlPolicy('Tour: https://auraliscove.example/rooms/pool-villa?tour=1', {
      destinationE164: GUEST_TH,
      allowedDomains: ['auraliscove.example'],
    })).toEqual({ ok: true, urls: ['https://auraliscove.example/rooms/pool-villa?tour=1'] });

    expect(checkSmsUrlPolicy('Tour: https://bit.ly/pool-villa', {
      destinationE164: GUEST_TH,
      allowedDomains: ['auraliscove.example'],
    })).toMatchObject({ ok: false, code: 'shortened_url' });

    expect(checkSmsUrlPolicy('Tour: bit.ly/pool-villa', {
      destinationE164: GUEST_TH,
      allowedDomains: ['auraliscove.example'],
    })).toMatchObject({ ok: false, code: 'shortened_url' });

    expect(checkSmsUrlPolicy('Tour: http://auraliscove.example/rooms', {
      destinationE164: GUEST_TH,
      allowedDomains: ['auraliscove.example'],
    })).toMatchObject({ ok: false, code: 'insecure_url' });

    expect(checkSmsUrlPolicy('Tour: auraliscove.example/rooms', {
      destinationE164: GUEST_TH,
      allowedDomains: ['auraliscove.example'],
    })).toMatchObject({ ok: false, code: 'bare_url' });

    expect(checkSmsUrlPolicy('Tour: https://other-site.example/rooms', {
      destinationE164: GUEST_TH,
      allowedDomains: ['auraliscove.example'],
    })).toMatchObject({ ok: false, code: 'unregistered_domain' });
  });

  it('keeps two-way strictly explicit allowlist (default off) and requires visible opt-out on one-way routes', () => {
    const defaultOffEnv = {
      SMS_CHANNEL_SENDERS: `${TWO_WAY_NUMBER},${ONE_WAY_ALPHA}`,
      SMS_TWO_WAY_NUMBERS: '',
    };
    expect(configuredTwoWayNumbers(defaultOffEnv)).toEqual([]);
    expect(smsSenderCapability(TWO_WAY_NUMBER, defaultOffEnv)).toBe('one_way');
    expect(smsSenderCapability(ONE_WAY_ALPHA, defaultOffEnv)).toBe('one_way');

    // Alphanumeric sender can never become two-way even if listed in SMS_TWO_WAY_NUMBERS.
    const alphaListedEnv = {
      SMS_CHANNEL_SENDERS: `${TWO_WAY_NUMBER},${ONE_WAY_ALPHA}`,
      SMS_TWO_WAY_NUMBERS: `${TWO_WAY_NUMBER},${ONE_WAY_ALPHA}`,
    };
    expect(configuredTwoWayNumbers(alphaListedEnv)).toEqual([TWO_WAY_NUMBER]);
    expect(smsSenderCapability(TWO_WAY_NUMBER, alphaListedEnv)).toBe('two_way');
    expect(smsSenderCapability(ONE_WAY_ALPHA, alphaListedEnv)).toBe('one_way');

    // One-way copy requires visible staffed opt-out contact and forbids "reply STOP".
    expect(oneWaySmsPolicyError('Pool villa ready.', undefined)).toContain('SMS_HELP_CONTACT');
    expect(oneWaySmsPolicyError('Pool villa ready. Reply STOP to opt out.', HELP_CONTACT)).toContain('one-way');
    expect(oneWaySmsPolicyError('Pool villa ready for check-in.', HELP_CONTACT)).toContain(HELP_CONTACT);
    expect(oneWaySmsPolicyError(`Pool villa ready. To opt out, email ${HELP_CONTACT}.`, HELP_CONTACT)).toBeNull();
  });

  it('normalizes Thai local and international phones to strict E.164', () => {
    expect(normalizeSmsDestination('081-234-5678')).toBe('+66812345678');
    expect(normalizeSmsDestination('+66 81 234 5678')).toBe('+66812345678');
    expect(normalizeSmsDestination('not-a-phone')).toBeUndefined();
  });
});

describe('Twilio signed inbound webhook, host-injection defense, dedup and STOP/START/HELP', () => {
  it('drops deliveries while disabled, fails closed without a trusted URL, and rejects spoofed host/signature', async () => {
    const t = createHarness(convexTest);
    const params = {
      MessageSid: 'SM00000000000000000000000000000001',
      AccountSid: ACCOUNT_SID,
      From: GUEST_TH,
      To: TWO_WAY_NUMBER,
      Body: 'Hello',
    };

    // Disabled -> 200 with empty TwiML, nothing stored.
    vi.stubEnv('SMS_CHANNEL_INBOUND_ENABLED', '0');
    expect((await postSignedSms(t, params)).status).toBe(200);
    expect(await t.run(ctx => ctx.db.query('staffChannelInbound').take(5))).toHaveLength(0);

    // Missing or non-HTTPS trusted webhook URL -> 503.
    vi.stubEnv('SMS_CHANNEL_INBOUND_ENABLED', '1');
    vi.stubEnv('SMS_TWILIO_WEBHOOK_URL', 'http://insecure.example/sms/webhook');
    expect((await postSignedSms(t, params)).status).toBe(503);

    // Host injection attempt: attacker signs against evil Host header instead of configured trusted URL -> 401.
    vi.stubEnv('SMS_TWILIO_WEBHOOK_URL', WEBHOOK_URL);
    const spoofed = await postSignedSms(t, params, {
      signUrl: 'https://evil.attacker.example/sms/webhook',
      extraHeaders: { host: 'evil.attacker.example', 'x-forwarded-host': 'evil.attacker.example' },
    });
    expect(spoofed.status).toBe(401);
    expect(await verifyTwilioSignature(Object.entries(params), 'invalid', process.env)).toBe(false);

    // Spoofed AccountSid -> 400.
    const wrongAccount = await postSignedSms(t, { ...params, AccountSid: 'AC99999999999999999999999999999999' });
    expect(wrongAccount.status).toBe(400);

    // Unverified E.164 sender (not in SMS_TWO_WAY_NUMBERS) -> ignored with empty TwiML, zero records stored.
    const unverifiedTo = await postSignedSms(t, { ...params, To: UNVERIFIED_NUMBER });
    expect(unverifiedTo.status).toBe(200);
    expect(await unverifiedTo.text()).toBe('<?xml version="1.0" encoding="UTF-8"?><Response/>');
    expect(await t.run((ctx) => ctx.db.query('conversations').take(5))).toHaveLength(0);
  });

  it('deduplicates inbound MessageSid, never triggers AI, and preserves consent state on normal messages', async () => {
    const t = createHarness(convexTest);
    const params = {
      MessageSid: 'SM00000000000000000000000000000010',
      AccountSid: ACCOUNT_SID,
      From: GUEST_TH,
      To: TWO_WAY_NUMBER,
      Body: 'Is early check-in possible?',
    };

    const first = await postSignedSms(t, params);
    expect(first.status).toBe(200);
    expect(await first.text()).toBe('<?xml version="1.0" encoding="UTF-8"?><Response/>');

    const duplicate = await postSignedSms(t, params);
    expect(duplicate.status).toBe(200);
    expect(await duplicate.text()).toBe('<?xml version="1.0" encoding="UTF-8"?><Response/>');

    const sessions = await t.run((ctx) => ctx.db.query('conversations').take(5));
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      channel: 'sms',
      visitorPhone: GUEST_TH,
      staffChannelAddress: TWO_WAY_NUMBER,
      aiPaused: true,
      inboxState: 'needs_staff',
    });
    expect(sessions[0].smsConsent).toBeUndefined();
    expect(await t.run((ctx) => ctx.db.query('messages').take(5))).toHaveLength(1);
    expect(await t.run((ctx) => ctx.db.query('channelEvents').take(5))).toHaveLength(0);
  });

  it('handles STOP, START and HELP accurately — empty TwiML when OptOutType present, deterministic TwiML when absent', async () => {
    const t = createHarness(convexTest);

    // 1. Signed STOP without OptOutType -> records opt-out AND sends compliance TwiML.
    const stopDirect = await postSignedSms(t, {
      MessageSid: 'SM00000000000000000000000000000020',
      AccountSid: ACCOUNT_SID,
      From: GUEST_TH,
      To: TWO_WAY_NUMBER,
      Body: 'STOP',
    });
    expect(stopDirect.status).toBe(200);
    expect(await stopDirect.text()).toContain('<Message>You have been opted out of SMS messages');
    const afterStop = await t.run((ctx) =>
      ctx.db.query('smsConsents').withIndex('by_accountAddress_and_phoneE164', (q) =>
        q.eq('accountAddress', TWO_WAY_NUMBER).eq('phoneE164', GUEST_TH),
      ).unique(),
    );
    expect(afterStop).toMatchObject({ status: 'opted_out', source: 'inbound_stop' });

    // 2. Signed HELP without OptOutType -> does NOT alter opted_out status, returns help TwiML with contact.
    const helpDirect = await postSignedSms(t, {
      MessageSid: 'SM00000000000000000000000000000021',
      AccountSid: ACCOUNT_SID,
      From: GUEST_TH,
      To: TWO_WAY_NUMBER,
      Body: 'HELP',
    });
    expect(helpDirect.status).toBe(200);
    expect(await helpDirect.text()).toContain(HELP_CONTACT);
    const afterHelp = await t.run((ctx) =>
      ctx.db.query('smsConsents').withIndex('by_accountAddress_and_phoneE164', (q) =>
        q.eq('accountAddress', TWO_WAY_NUMBER).eq('phoneE164', GUEST_TH),
      ).unique(),
    );
    expect(afterHelp?.status).toBe('opted_out');

    // 3. Signed START without OptOutType -> opts back in AND sends compliance TwiML.
    const startDirect = await postSignedSms(t, {
      MessageSid: 'SM00000000000000000000000000000022',
      AccountSid: ACCOUNT_SID,
      From: GUEST_TH,
      To: TWO_WAY_NUMBER,
      Body: 'START',
    });
    expect(startDirect.status).toBe(200);
    expect(await startDirect.text()).toContain('<Message>You are opted in to SMS follow-ups');
    const afterStart = await t.run((ctx) =>
      ctx.db.query('smsConsents').withIndex('by_accountAddress_and_phoneE164', (q) =>
        q.eq('accountAddress', TWO_WAY_NUMBER).eq('phoneE164', GUEST_TH),
      ).unique(),
    );
    expect(afterStart).toMatchObject({ status: 'opted_in', source: 'inbound_start' });

    // 4. Signed STOP WITH Twilio OptOutType=STOP -> persists opt-out AND returns EMPTY TwiML (no double confirmation).
    const stopProvider = await postSignedSms(t, {
      MessageSid: 'SM00000000000000000000000000000023',
      AccountSid: ACCOUNT_SID,
      From: GUEST_TH,
      To: TWO_WAY_NUMBER,
      Body: 'STOP',
      OptOutType: 'STOP',
    });
    expect(stopProvider.status).toBe(200);
    expect(await stopProvider.text()).toBe('<?xml version="1.0" encoding="UTF-8"?><Response/>');
    const afterProviderStop = await t.run((ctx) =>
      ctx.db.query('smsConsents').withIndex('by_accountAddress_and_phoneE164', (q) =>
        q.eq('accountAddress', TWO_WAY_NUMBER).eq('phoneE164', GUEST_TH),
      ).unique(),
    );
    expect(afterProviderStop).toMatchObject({ status: 'opted_out', source: 'inbound_stop' });

    // 5. Signed START WITH Twilio OptOutType=START -> persists opt-in AND returns EMPTY TwiML.
    const startProvider = await postSignedSms(t, {
      MessageSid: 'SM00000000000000000000000000000024',
      AccountSid: ACCOUNT_SID,
      From: GUEST_TH,
      To: TWO_WAY_NUMBER,
      Body: 'START',
      OptOutType: 'START',
    });
    expect(startProvider.status).toBe(200);
    expect(await startProvider.text()).toBe('<?xml version="1.0" encoding="UTF-8"?><Response/>');
    const afterProviderStart = await t.run((ctx) =>
      ctx.db.query('smsConsents').withIndex('by_accountAddress_and_phoneE164', (q) =>
        q.eq('accountAddress', TWO_WAY_NUMBER).eq('phoneE164', GUEST_TH),
      ).unique(),
    );
    expect(afterProviderStart).toMatchObject({ status: 'opted_in', source: 'inbound_start' });
  });
});

describe('Staff SMS pilot consent ledger, fail-closed guards and Twilio delivery pipeline', () => {
  it('supports desk consent recording, follow-up start, guarded send, idempotent retry and STOP blocking', async () => {
    const t = createHarness(convexTest);
    const admin = await asAdmin(t);

    const recorded = await admin.mutation(api.messaging.smsPilot.recordSmsConsent, {
      phone: '081-234-5678',
      accountAddress: TWO_WAY_NUMBER,
      status: 'opted_in',
      source: 'in_person',
      wordingVersion: SMS_CONSENT_WORDING_V1.version,
      guestName: 'Hana Tanaka',
    });
    expect(recorded.phoneE164).toBe(GUEST_TH);

    const listed = await admin.query(api.messaging.smsPilot.listConsentedContacts, { status: 'opted_in' });
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      phoneE164: GUEST_TH,
      accountAddress: TWO_WAY_NUMBER,
      senderCapability: 'two_way',
      status: 'opted_in',
    });

    const { sessionId } = await admin.mutation(api.messaging.smsPilot.startSmsFollowUp, { consentId: recorded.consentId });
    const twilioFetch = vi.fn(async () => Response.json({ sid: 'SM_SENT_001' }));
    vi.stubGlobal('fetch', twilioFetch);

    // Thailand shortened URL rejected at claim before touching Twilio.
    await expect(admin.mutation(api.messaging.adminReply.claim, {
      sessionId,
      requestId: '185ffc23-8ed4-4319-80c8-51c10083533d',
      content: 'See villa: https://bit.ly/villa',
    })).rejects.toThrow(/Shortened URLs/i);
    expect(twilioFetch).not.toHaveBeenCalled();

    // Valid full registered HTTPS URL claims and delivers once via Twilio.
    const requestId = '25a9dc48-d0c7-40ee-8d5a-906227e3ad3c';
    const content = 'Auralis Cove: Your pool villa is ready. Tour: https://auraliscove.example/rooms/pool-villa';
    const claimed = await admin.mutation(api.messaging.adminReply.claim, { sessionId, requestId, content });
    expect(claimed).toMatchObject({ state: 'new', channel: 'sms', recipient: GUEST_TH });

    await admin.action(api.messaging.staffInbox.deliverReply, { requestId });
    expect(twilioFetch).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = twilioFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(calledUrl).toBe(`https://api.twilio.com/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`);
    const sentBody = new URLSearchParams(String(calledInit.body));
    expect(sentBody.get('To')).toBe(GUEST_TH);
    expect(sentBody.get('From')).toBe(TWO_WAY_NUMBER);
    expect(sentBody.get('Body')).toBe(content);

    // Retrying the same requestId is idempotent and does not call Twilio again.
    const retryClaim = await admin.mutation(api.messaging.adminReply.claim, { sessionId, requestId, content });
    expect(retryClaim.state).toBe('sent');
    await admin.action(api.messaging.staffInbox.deliverReply, { requestId });
    expect(twilioFetch).toHaveBeenCalledTimes(1);

    // Guest sends STOP -> subsequent send fails closed!
    await postSignedSms(t, {
      MessageSid: 'SM00000000000000000000000000000030',
      AccountSid: ACCOUNT_SID,
      From: GUEST_TH,
      To: TWO_WAY_NUMBER,
      Body: 'STOP',
    });
    await expect(admin.mutation(api.messaging.adminReply.claim, {
      sessionId,
      requestId: 'a7b8bbbb-9079-4e5d-8c4a-27ee720c366c',
      content: 'Following up again.',
    })).rejects.toThrow(/opted out/i);
  });

  it('fails closed when authoritative consent ledger row is missing or mismatched on a preexisting cached session', async () => {
    const t = createHarness(convexTest);
    const admin = await asAdmin(t);

    // Preexisting conversation with cached opted_in snapshot but NO row in smsConsents ledger.
    const cachedSessionId = await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert('conversations', {
        channel: 'sms',
        visitorId: `sms:${GUEST_TH}`,
        visitorPhone: GUEST_TH,
        visitorContactHandle: GUEST_TH,
        staffChannelAddress: TWO_WAY_NUMBER,
        smsConsent: {
          phoneE164: GUEST_TH,
          accountAddress: TWO_WAY_NUMBER,
          status: 'opted_in',
          at: now,
          source: 'in_person',
        },
        aiPaused: true,
        createdAt: now,
        lastSeenAt: now,
        messageCount: 0,
        adminSortAt: now,
      });
    });

    await expect(admin.mutation(api.messaging.adminReply.claim, {
      sessionId: cachedSessionId,
      requestId: '3a61d4f7-8341-41f9-8500-18637e75decd',
      content: 'Hello from resort',
    })).rejects.toThrow(/SMS consent is not recorded/i);

    // Record consent bound to GUEST_TH; editing the conversation's phone or contact handle to GUEST_OTHER must fail closed.
    await admin.mutation(api.messaging.smsPilot.recordSmsConsent, {
      phone: GUEST_TH,
      accountAddress: TWO_WAY_NUMBER,
      status: 'opted_in',
      source: 'in_person',
      wordingVersion: SMS_CONSENT_WORDING_V1.version,
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(cachedSessionId, { visitorContactHandle: GUEST_OTHER });
    });
    await expect(admin.mutation(api.messaging.adminReply.claim, {
      sessionId: cachedSessionId,
      requestId: '68a75af3-8e3f-4b75-8f5b-354b11e51b21',
      content: 'Hello from resort',
    })).rejects.toThrow(/does not match|not recorded/i);
  });

  it('enforces one-way guest-visible opt-out route and desk opt-out on alphanumeric senders', async () => {
    const t = createHarness(convexTest);
    const admin = await asAdmin(t);

    const recorded = await admin.mutation(api.messaging.smsPilot.recordSmsConsent, {
      phone: GUEST_TH,
      accountAddress: ONE_WAY_ALPHA,
      status: 'opted_in',
      source: 'written_form',
      wordingVersion: SMS_CONSENT_WORDING_V1.version,
    });
    const { sessionId } = await admin.mutation(api.messaging.smsPilot.startSmsFollowUp, { consentId: recorded.consentId });

    // Missing visible opt-out route on one-way sender -> blocked.
    await expect(admin.mutation(api.messaging.adminReply.claim, {
      sessionId,
      requestId: '1f9aa3e4-1b38-4a72-85c9-09eca29ac0c3',
      content: 'Your room is ready at 3 PM.',
    })).rejects.toThrow(/opt-out route/i);

    // With visible staffed opt-out route -> succeeds.
    const twilioFetch = vi.fn(async () => Response.json({ sid: 'SM_ONEWAY_1' }));
    vi.stubGlobal('fetch', twilioFetch);
    const okContent = `Your room is ready at 3 PM. To opt out of SMS, contact ${HELP_CONTACT}.`;
    await admin.mutation(api.messaging.adminReply.claim, {
      sessionId,
      requestId: 'aebdbcdc-03c7-4e8f-8bb6-96b71f38f228',
      content: okContent,
    });
    await admin.action(api.messaging.staffInbox.deliverReply, { requestId: 'aebdbcdc-03c7-4e8f-8bb6-96b71f38f228' });
    expect(twilioFetch).toHaveBeenCalledTimes(1);

    // Desk records opt-out for one-way route -> immediately blocks future sends & follow-ups.
    await admin.mutation(api.messaging.smsPilot.recordSmsConsent, {
      phone: GUEST_TH,
      accountAddress: ONE_WAY_ALPHA,
      status: 'opted_out',
      source: 'staff_opt_out',
      sessionId,
    });
    await expect(admin.mutation(api.messaging.smsPilot.startSmsFollowUp, { consentId: recorded.consentId }))
      .rejects.toThrow(/opted out/i);
    await expect(admin.mutation(api.messaging.adminReply.claim, {
      sessionId,
      requestId: '2ef10096-ca64-4407-8639-4a960b99636e',
      content: okContent,
    })).rejects.toThrow(/opted out/i);
  });

  it('distinguishes uncertain Twilio timeouts/5xx from confirmed rejections', async () => {
    const t = createHarness(convexTest);
    const admin = await asAdmin(t);
    const recorded = await admin.mutation(api.messaging.smsPilot.recordSmsConsent, {
      phone: GUEST_TH,
      accountAddress: TWO_WAY_NUMBER,
      status: 'opted_in',
      source: 'in_person',
      wordingVersion: SMS_CONSENT_WORDING_V1.version,
    });
    const { sessionId } = await admin.mutation(api.messaging.smsPilot.startSmsFollowUp, { consentId: recorded.consentId });
    const session = (await t.run((ctx) => ctx.db.get('conversations', sessionId)))!;

    await expect(sendSmsReply({
      requestId: 'd2b58ec6-c9a8-4c45-8ecc-2c92337c6f2e',
      to: GUEST_TH,
      from: TWO_WAY_NUMBER,
      text: 'Hello',
      session,
      env: process.env,
      transport: async () => { throw new Error('network reset'); },
    })).rejects.toBeInstanceOf(SmsUncertainError);

    await expect(sendSmsReply({
      requestId: '83017e09-af5d-440a-8237-48d15dc96593',
      to: GUEST_TH,
      from: TWO_WAY_NUMBER,
      text: 'Hello',
      session,
      env: process.env,
      transport: async () => new Response('', { status: 503 }),
    })).rejects.toThrow(/Check the Twilio message log before resending/i);

    await expect(sendSmsReply({
      requestId: 'e755526d-6fe1-4dce-8d08-47480453d3d9',
      to: GUEST_TH,
      from: TWO_WAY_NUMBER,
      text: 'Hello',
      session,
      env: process.env,
      transport: async () => new Response(JSON.stringify({ code: 21610 }), { status: 400 }),
    })).rejects.toThrow(/21610/);
  });

  it('rejects unauthenticated callers and fails closed when consent property scope mismatches the session', async () => {
    const t = createHarness(convexTest);
    await expect(t.query(api.messaging.smsPilot.getPilotConfig, {})).rejects.toThrow();
    await expect(t.query(api.messaging.smsPilot.listConsentedContacts, {})).rejects.toThrow();

    const admin = await asAdmin(t);
    const [propA, propB] = await t.run(async (ctx) => {
      const base = {
        tagline: 'Private pool villa',
        description: 'Villa',
        pricePerNight: 1000000,
        currency: 'THB',
        maxGuests: 2,
        bedrooms: 1,
        bathrooms: 1,
        area: 120,
        amenities: [],
        images: [],
        tourRoomIds: [],
        directDiscountPercent: 10,
        status: 'active' as const,
      };
      const a = await ctx.db.insert('properties', { ...base, slug: 'villa-a', name: 'Villa A' });
      const b = await ctx.db.insert('properties', { ...base, slug: 'villa-b', name: 'Villa B' });
      return [a, b] as const;
    });

    const recorded = await admin.mutation(api.messaging.smsPilot.recordSmsConsent, {
      phone: GUEST_TH,
      accountAddress: TWO_WAY_NUMBER,
      status: 'opted_in',
      source: 'in_person',
      wordingVersion: SMS_CONSENT_WORDING_V1.version,
      propertyId: propA,
    });
    const { sessionId } = await admin.mutation(api.messaging.smsPilot.startSmsFollowUp, { consentId: recorded.consentId });
    await t.run(async (ctx) => {
      await ctx.db.patch(sessionId, { propertyId: propB });
    });

    await expect(admin.mutation(api.messaging.adminReply.claim, {
      sessionId,
      requestId: '338403cb-bfa0-40a6-86c0-c2b61096d3b8',
      content: 'Hello from Villa B',
    })).rejects.toThrow(/SMS consent is not recorded/i);
  });
});
