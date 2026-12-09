// invariant-only: plain Errors here are provider API failures and channel configuration. User-facing refusals use shared/refuse.
// Twilio SMS channel: signed webhook verification, sender capabilities, Thailand full-URL policy,
// per-resort E.164 consent enforcement and outbound delivery.
// Plain functions only (no ctx); Convex registrations live in ../smsPilot.ts and ../staffInbox.ts.
import type { Doc } from '../../_generated/dataModel';
import {
  MAX_SMS_INBOUND_LENGTH,
  checkSmsUrlPolicy,
  classifySmsKeyword,
  classifySmsSender,
  normalizeSmsDestination,
  oneWaySmsPolicyError,
  type SmsInboundKeyword,
} from '../../shared/sms';

export type SmsEnv = Readonly<Record<string, string | undefined>>;

export const TWILIO_API_BASE = 'https://api.twilio.com';
const TWILIO_SID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const BASE64_SHA1_PATTERN = /^[A-Za-z0-9+/]{27}=$/;

/** Thrown when Twilio delivery may have occurred (timeout, network error, 5xx). Never auto-retry. */
export class SmsUncertainError extends Error {
  constructor(message = 'SMS delivery could not be confirmed. Check the Twilio message log before resending.') {
    super(message);
    this.name = 'SmsUncertainError';
  }
}

export type SmsSenderCapability = 'two_way' | 'one_way';

export type ConfiguredSmsSender = {
  address: string;
  capability: SmsSenderCapability;
};

/** Parses SMS_CHANNEL_SENDERS (comma-separated E.164 numbers or 1-11 char alphanumeric sender IDs). */
export function configuredSmsSenders(env: SmsEnv): string[] {
  const seen = new Set<string>();
  const rawList = [env.SMS_CHANNEL_SENDERS, env.SMS_DEFAULT_SENDER]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .join(',');
  for (const part of rawList.split(',')) {
    const classified = classifySmsSender(part);
    if (classified.kind !== 'invalid') seen.add(classified.normalized);
  }
  return [...seen];
}

/**
 * Two-way resort SMS numbers that are explicitly verified to accept inbound replies and STOP/START/HELP.
 * Explicit allowlist only (default off): empty or unset SMS_TWO_WAY_NUMBERS means NO sender is treated
 * as two-way. Alphanumeric sender IDs are always one-way and are never included here.
 */
export function configuredTwoWayNumbers(env: SmsEnv): string[] {
  const explicitRaw = env.SMS_TWO_WAY_NUMBERS?.trim();
  if (!explicitRaw) return [];
  const senders = configuredSmsSenders(env);
  if (senders.length === 0) return [];
  const seen = new Set<string>();
  for (const part of explicitRaw.split(',')) {
    const classified = classifySmsSender(part);
    if (classified.kind === 'two_way_number' && senders.includes(classified.normalized)) {
      seen.add(classified.normalized);
    }
  }
  return [...seen];
}

export function isTwoWaySmsSender(sender: string | undefined, env: SmsEnv): boolean {
  if (!sender) return false;
  const classified = classifySmsSender(sender);
  return classified.kind === 'two_way_number' && configuredTwoWayNumbers(env).includes(classified.normalized);
}

export function smsSenderCapability(sender: string | undefined, env: SmsEnv): SmsSenderCapability {
  return isTwoWaySmsSender(sender, env) ? 'two_way' : 'one_way';
}

export function configuredSmsSenderDetails(env: SmsEnv): ConfiguredSmsSender[] {
  return configuredSmsSenders(env).map((address) => ({
    address,
    capability: smsSenderCapability(address, env),
  }));
}

export function defaultSmsSender(env: SmsEnv): string | null {
  const explicit = classifySmsSender(env.SMS_DEFAULT_SENDER);
  const senders = configuredSmsSenders(env);
  if (explicit.kind !== 'invalid' && senders.includes(explicit.normalized)) return explicit.normalized;
  return senders[0] ?? null;
}

/** Allowed registered HTTPS domains for Thailand SMS full-URL policy (SMS_ALLOWED_URL_DOMAINS + SITE_URL host). */
export function configuredSmsAllowedUrlDomains(env: SmsEnv): string[] {
  const domains = new Set<string>();
  for (const part of (env.SMS_ALLOWED_URL_DOMAINS ?? '').split(',')) {
    const cleaned = part.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^\.+|\.+$/g, '');
    if (cleaned && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(cleaned)) domains.add(cleaned);
  }
  const siteUrl = env.SITE_URL?.trim();
  if (siteUrl) {
    try {
      const parsed = new URL(siteUrl);
      if (parsed.protocol === 'https:' && parsed.hostname && parsed.hostname !== 'localhost') {
        domains.add(parsed.hostname.toLowerCase());
      }
    } catch { /* Ignore non-URL SITE_URL. */ }
  }
  return [...domains];
}

/** Validates and returns the configured trusted public Twilio webhook URL. Never derived from request headers. */
export function trustedTwilioWebhookUrl(env: SmsEnv): string | null {
  const raw = env.SMS_TWILIO_WEBHOOK_URL?.trim();
  if (!raw || /\s/.test(raw)) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return raw;
  } catch {
    return null;
  }
}

/** Builds Twilio's canonical signing string: trustedUrl + sorted form parameter key/value pairs. */
export function twilioSignaturePayload(trustedUrl: string, params: ReadonlyArray<readonly [string, string]>): string {
  const grouped = new Map<string, string[]>();
  for (const [key, value] of params) {
    const list = grouped.get(key);
    if (list) list.push(value);
    else grouped.set(key, [value]);
  }
  const sortedKeys = [...grouped.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  let payload = trustedUrl;
  for (const key of sortedKeys) {
    for (const value of grouped.get(key)!) {
      payload += `${key}${value}`;
    }
  }
  return payload;
}

/** Computes a Twilio X-Twilio-Signature (base64 HMAC-SHA1) over a trusted URL and form params. */
export async function computeTwilioSignature(
  trustedUrl: string,
  params: ReadonlyArray<readonly [string, string]>,
  authToken: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(authToken),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(twilioSignaturePayload(trustedUrl, params)));
  let binary = '';
  for (const byte of new Uint8Array(mac)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Verifies Twilio's X-Twilio-Signature header using ONLY the configured trusted public URL
 * (SMS_TWILIO_WEBHOOK_URL), never trusting request.url, Host, or X-Forwarded-Host.
 */
export async function verifyTwilioSignature(
  params: ReadonlyArray<readonly [string, string]>,
  signature: string | null,
  env: SmsEnv,
): Promise<boolean> {
  const authToken = env.TWILIO_AUTH_TOKEN?.trim();
  const trustedUrl = trustedTwilioWebhookUrl(env);
  if (!authToken || !trustedUrl || !signature || !BASE64_SHA1_PATTERN.test(signature)) return false;
  try {
    const sigBytes = Uint8Array.from(atob(signature), (char) => char.charCodeAt(0));
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(authToken),
      { name: 'HMAC', hash: 'SHA-1' },
      false,
      ['verify'],
    );
    const data = new TextEncoder().encode(twilioSignaturePayload(trustedUrl, params));
    return await crypto.subtle.verify('HMAC', key, sigBytes, data);
  } catch {
    return false;
  }
}

export type ParsedTwilioInbound = {
  messageSid: string;
  accountSid?: string;
  from: string;
  to: string;
  body: string;
  keyword: SmsInboundKeyword;
  /** True when Twilio Advanced Opt-Out (`OptOutType`) already sent a carrier confirmation SMS. */
  handledByProvider: boolean;
  profileName?: string;
  numMedia: number;
};

function cleanInboundText(raw: string): string {
  const cleaned = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
  return cleaned.length > MAX_SMS_INBOUND_LENGTH ? `${cleaned.slice(0, MAX_SMS_INBOUND_LENGTH - 1)}…` : cleaned;
}

/** Parses and validates a verified Twilio inbound SMS form payload. Returns null if malformed or spoofed. */
export function parseTwilioInbound(
  params: URLSearchParams,
  env: SmsEnv,
): ParsedTwilioInbound | null {
  const messageSid = params.get('MessageSid')?.trim() ?? '';
  if (!TWILIO_SID_PATTERN.test(messageSid)) return null;

  const expectedAccountSid = env.TWILIO_ACCOUNT_SID?.trim();
  const accountSid = params.get('AccountSid')?.trim() || undefined;
  if (expectedAccountSid && accountSid !== expectedAccountSid) return null;

  const from = normalizeSmsDestination(params.get('From') ?? undefined);
  const to = normalizeSmsDestination(params.get('To') ?? undefined);
  if (!from || !to) return null;

  const numMediaRaw = Number(params.get('NumMedia') ?? '0');
  const numMedia = Number.isSafeInteger(numMediaRaw) && numMediaRaw > 0 ? numMediaRaw : 0;
  const rawBody = cleanInboundText(params.get('Body') ?? '');
  const body = rawBody || (numMedia > 0 ? '[Guest sent MMS attachment — media not supported in SMS pilot]' : '');
  if (!body) return null;

  const optOutType = params.get('OptOutType')?.trim().toUpperCase();
  const handledByProvider = optOutType === 'STOP' || optOutType === 'START' || optOutType === 'HELP';
  const keyword = classifySmsKeyword(rawBody, optOutType);
  const profileNameRaw = params.get('ProfileName')?.replace(/[\r\n\t]+/g, ' ').trim();
  const profileName = profileNameRaw && profileNameRaw.length <= 80 ? profileNameRaw : undefined;

  return {
    messageSid,
    ...(accountSid ? { accountSid } : {}),
    from,
    to,
    body,
    keyword,
    handledByProvider,
    ...(profileName ? { profileName } : {}),
    numMedia,
  };
}

function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]!);
}

/** Builds a TwiML XML response. Empty `<Response/>` for normal messages (zero auto-reply). */
export function twimlResponse(message?: string | null): Response {
  const xml = message
    ? `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${escapeXml(message)}</Message></Response>`
    : '<?xml version="1.0" encoding="UTF-8"?><Response/>';
  return new Response(xml, {
    status: 200,
    headers: { 'content-type': 'text/xml; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/** Deterministic compliance reply text for STOP / START / HELP keywords only (never AI). */
export function complianceReplyForKeyword(keyword: SmsInboundKeyword, env: SmsEnv): string | null {
  if (keyword === 'stop') {
    return 'You have been opted out of SMS messages from this resort. Reply START to opt back in.';
  }
  if (keyword === 'start') {
    return 'You are opted in to SMS follow-ups from this resort. Reply STOP at any time to opt out.';
  }
  if (keyword === 'help') {
    const contact = env.SMS_HELP_CONTACT?.trim();
    return contact
      ? `Resort guest services: ${contact}. Reply STOP to opt out.`
      : 'Resort guest services SMS follow-up. Reply STOP to opt out.';
  }
  return null;
}

type SmsSessionCheck = Pick<Doc<'conversations'>, 'staffChannelAddress' | 'visitorPhone' | 'visitorContactHandle' | 'visitorId' | 'smsConsent'>;

/**
 * Synchronous fail-closed precheck called in both adminReply.claim and staffInbox.deliverReply.
 * Verifies deployment enablement, Twilio credentials, configured sender, strict E.164 destination,
 * recorded per-resort SMS consent bound to the exact E.164 destination, and Thailand full-URL policy.
 */
export function smsReplyBlocked(
  session: SmsSessionCheck,
  env: SmsEnv,
  content?: string,
): string | null {
  if (env.SMS_CHANNEL_REPLY_ENABLED !== '1') {
    return 'SMS replies are turned off for this deployment.';
  }
  if (!env.TWILIO_ACCOUNT_SID?.trim() || !env.TWILIO_AUTH_TOKEN?.trim()) {
    return 'SMS replies are not configured. Set TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN in Convex.';
  }
  const senders = configuredSmsSenders(env);
  if (!session.staffChannelAddress || !senders.includes(session.staffChannelAddress)) {
    return 'This SMS sender is not configured for this resort. Check SMS_CHANNEL_SENDERS.';
  }
  const destination = normalizeSmsDestination(session.visitorPhone);
  if (!destination) {
    return 'This SMS conversation has no valid E.164 guest phone number.';
  }
  if (session.visitorContactHandle !== undefined) {
    const handlePhone = normalizeSmsDestination(session.visitorContactHandle);
    if (!handlePhone || handlePhone !== destination) {
      return 'SMS contact handle does not match the conversation E.164 phone number.';
    }
  }
  if (session.visitorId?.startsWith('sms:') && session.visitorId !== `sms:${destination}`) {
    return 'SMS visitor routing ID does not match the conversation E.164 phone number.';
  }
  const consent = session.smsConsent;
  if (!consent) {
    return 'SMS consent is not recorded for this phone number. Record guest permission before sending.';
  }
  if (consent.status !== 'opted_in') {
    return 'This guest opted out of SMS messages. Do not send unless they opt back in.';
  }
  if (consent.phoneE164 !== destination) {
    return 'Recorded SMS consent does not match this destination E.164 phone number.';
  }
  if (consent.accountAddress !== session.staffChannelAddress) {
    return 'Recorded SMS consent is bound to a different resort SMS sender.';
  }
  if (!isTwoWaySmsSender(session.staffChannelAddress, env)) {
    const oneWayError = oneWaySmsPolicyError(content, env.SMS_HELP_CONTACT);
    if (oneWayError) return oneWayError;
  }
  if (content !== undefined) {
    const trimmed = content.trim();
    if (!trimmed) return 'SMS message cannot be empty.';
    const urlPolicy = checkSmsUrlPolicy(trimmed, {
      destinationE164: destination,
      allowedDomains: configuredSmsAllowedUrlDomains(env),
    });
    if (!urlPolicy.ok) return urlPolicy.reason;
  }
  return null;
}

/**
 * Sends one staff-approved SMS via Twilio Messages REST API.
 * - Fails closed on missing config, missing/mismatched consent, opt-out, or Thailand URL policy violation.
 * - Throws `Error` for confirmed rejections (4xx, 429, policy block) so attempt is marked `failed`.
 * - Throws `SmsUncertainError` for network/timeout/5xx so staff see "check before resending".
 */
export async function sendSmsReply(args: {
  requestId: string;
  to: string;
  from: string;
  text: string;
  session: Doc<'conversations'>;
  env: SmsEnv;
  transport?: typeof fetch;
}): Promise<{ providerId?: string }> {
  const { to, from, text, session, env, transport = fetch } = args;
  const blocked = smsReplyBlocked(session, env, text);
  if (blocked) throw new Error(blocked);

  const normalizedTo = normalizeSmsDestination(to);
  const sessionDestination = normalizeSmsDestination(session.visitorPhone);
  if (!normalizedTo || normalizedTo !== sessionDestination) {
    throw new Error('SMS recipient does not match the conversation E.164 phone number.');
  }
  if (from !== session.staffChannelAddress) {
    throw new Error('SMS sender does not match the conversation resort sender.');
  }

  const accountSid = env.TWILIO_ACCOUNT_SID!.trim();
  const authToken = env.TWILIO_AUTH_TOKEN!.trim();
  const url = `${TWILIO_API_BASE}/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`;
  const form = new URLSearchParams({
    To: normalizedTo,
    From: from,
    Body: text.trim(),
  });

  let response: Response;
  try {
    response = await transport(url, {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
      headers: {
        authorization: `Basic ${btoa(`${accountSid}:${authToken}`)}`,
        'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
      },
      body: form.toString(),
    });
  } catch {
    throw new SmsUncertainError();
  }

  if (response.ok) {
    let providerId: string | undefined;
    try {
      const payload = (await response.json()) as { sid?: unknown };
      if (typeof payload.sid === 'string' && payload.sid.trim()) providerId = payload.sid.trim();
    } catch { /* Accepted without readable JSON body. */ }
    return providerId ? { providerId } : {};
  }

  if (response.status === 408 || response.status >= 500) {
    throw new SmsUncertainError(`SMS delivery could not be confirmed (Twilio HTTP ${response.status}). Check the Twilio message log before resending.`);
  }

  let twilioCode: number | undefined;
  try {
    const errBody = (await response.json()) as { code?: unknown };
    if (typeof errBody.code === 'number') twilioCode = errBody.code;
  } catch { /* Non-JSON rejection. */ }

  if (twilioCode === 21610) {
    throw new Error('Twilio rejected this SMS because the recipient previously sent STOP (code 21610).');
  }
  if (response.status === 429) {
    throw new Error('Twilio rate limit reached (HTTP 429). Wait a moment before retrying.');
  }
  throw new Error(
    twilioCode
      ? `Twilio rejected the SMS (HTTP ${response.status}, code ${twilioCode}).`
      : `Twilio rejected the SMS (HTTP ${response.status}).`,
  );
}
