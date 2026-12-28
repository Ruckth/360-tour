// Resend email channel: verified inbound mail, safe body extraction, reply threading and staff sends.
// Plain functions only (no ctx); registrations live in ../staffInbox.ts.
type Env = Readonly<Record<string, string | undefined>>;

const EMAIL_WEBHOOK_TOLERANCE_S = 300;
const MAX_EMAIL_CONTENT = 4000;
const RESEND_API = 'https://api.resend.com';
const ADDRESS = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const TOKEN = /^[a-z0-9]{24}$/;
const MESSAGE_ID = /<[^<>\s"]{3,250}>/g;
const HTML_COMMENT = new RegExp('<!--.*?-->', 'gs');

/** Resend signs webhooks with Standard Webhooks (Svix): HMAC-SHA256 over `id.timestamp.body`. */
export async function verifyResendWebhook(raw: string, headers: Headers, secret: string | undefined, nowMs = Date.now()) {
  const id = headers.get('svix-id') ?? headers.get('webhook-id');
  const timestamp = headers.get('svix-timestamp') ?? headers.get('webhook-timestamp');
  const signatures = headers.get('svix-signature') ?? headers.get('webhook-signature');
  if (!secret?.startsWith('whsec_') || !id || !timestamp || !signatures || !/^\d{1,12}$/.test(timestamp)) return false;
  // Replay protection: reject stale or future-dated deliveries; duplicates inside the window are deduplicated by email id.
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > EMAIL_WEBHOOK_TOLERANCE_S) return false;
  try {
    const keyBytes = Uint8Array.from(atob(secret.slice(6)), char => char.charCodeAt(0));
    const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    const signed = new TextEncoder().encode(`${id}.${timestamp}.${raw}`);
    for (const part of signatures.split(' ')) {
      const [version, value] = part.split(',', 2);
      if (version !== 'v1' || !value || !/^[A-Za-z0-9+/]{43}=$/.test(value)) continue;
      const signature = Uint8Array.from(atob(value), char => char.charCodeAt(0));
      if (await crypto.subtle.verify('HMAC', key, signature, signed)) return true;
    }
  } catch { /* Malformed secret or signature. */ }
  return false;
}

function normalizeAddress(value: unknown) {
  if (typeof value !== 'string') return undefined;
  const bracketed = /<([^<>]+)>\s*$/.exec(value);
  const address = (bracketed ? bracketed[1] : value).trim().toLowerCase();
  return address.length <= 254 && ADDRESS.test(address) ? address : undefined;
}

function configuredAddresses(env: Env) {
  return (env.EMAIL_CHANNEL_ADDRESSES ?? '').split(',').map(normalizeAddress).filter((a): a is string => !!a);
}

/** The resort's own address that takes email into the inbox: the first one set up. */
export const inboundEmailAddress = (env: Env): string | undefined => configuredAddresses(env)[0];

/** Matches a recipient to a configured resort address, including its `local+token@domain` reply alias. */
export function resortRecipient(recipients: unknown[], env: Env): { address: string; token?: string } | null {
  const addresses = configuredAddresses(env);
  for (const recipient of recipients) {
    const address = normalizeAddress(recipient);
    if (!address) continue;
    if (addresses.includes(address)) return { address };
    const alias = /^([^+@]+)\+([^@]+)@(.+)$/.exec(address);
    const base = alias && `${alias[1]}@${alias[3]}`;
    if (base && addresses.includes(base)) return { address: base, ...(TOKEN.test(alias![2]) ? { token: alias![2] } : {}) };
  }
  return null;
}

export function replyAlias(address: string, token: string) {
  const at = address.lastIndexOf('@');
  return `${address.slice(0, at)}+${token}${address.slice(at)}`;
}

export function createReplyToken() {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => alphabet[byte % 36]).join('');
}

/**
 * Thread references are scoped to one verified guest address on one resort address, so a Message-ID copied
 * by another sender, or reused across independent resorts, can never resolve to someone else's conversation.
 */
export const threadRefKey = (resortAddress: string, guestAddress: string, messageId: string) => `msgid:${resortAddress} ${guestAddress} ${messageId}`;
export const tokenRefKey = (resortAddress: string, guestAddress: string, token: string) => `token:${resortAddress} ${guestAddress} ${token}`;
/** Resend's API id for an accepted send. It is NOT an RFC Message-ID; it only waits for the real one. */
export const outboundRefKey = (resendId: string) => `resend:${resendId}`;
export const threadIdFromRefKey = (refKey: string) => refKey.startsWith('msgid:') ? refKey.slice(refKey.lastIndexOf(' ') + 1) : undefined;

const RFC_MESSAGE_ID = /^<[^<>\s"]{3,250}>$/;
export function rfcMessageId(value: unknown) {
  return typeof value === 'string' && RFC_MESSAGE_ID.test(value.trim()) ? value.trim() : undefined;
}

const RESEND_ID = /^[A-Za-z0-9-]{1,100}$/;
export const isResendId = (value: unknown): value is string => typeof value === 'string' && RESEND_ID.test(value);
const stringList = (value: unknown) => Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').slice(0, 50) : [];

type ReceivedEventRef = { emailId: string; recipients: string[] };
/** `email.received` carries only an id and its direct To/Cc recipients; content is fetched separately. */
export function receivedEvent(body: unknown): ReceivedEventRef | null {
  const event = body && typeof body === 'object' ? body as { type?: unknown; data?: Record<string, unknown> } : {};
  const data = event.data;
  if (event.type !== 'email.received' || !data || !isResendId(data.email_id)) return null;
  return { emailId: data.email_id, recipients: [...stringList(data.to), ...stringList(data.cc)] };
}

export type SentEmailRef = { emailId: string; messageId: string; from?: string; to: string[] };
/** `email.sent` reports the RFC Message-ID Resend assigned to one of our accepted sends. */
export function sentEvent(body: unknown): SentEmailRef | null {
  const event = body && typeof body === 'object' ? body as { type?: unknown; data?: Record<string, unknown> } : {};
  const data = event.data;
  if (event.type !== 'email.sent' || !data || !isResendId(data.email_id)) return null;
  const messageId = rfcMessageId(data.message_id);
  return messageId ? { emailId: data.email_id, messageId, from: normalizeAddress(data.from), to: stringList(data.to).map(normalizeAddress).filter((a): a is string => !!a) } : null;
}

/** What became of an email the provider had taken. `failed`: it did not arrive this time, the address itself may be fine. */
export type ReturnedEmail = { emailId: string; how: 'returned' | 'failed' | 'complained' };
export function returnedEvent(body: unknown): ReturnedEmail | null {
  const event = body && typeof body === 'object' ? body as { type?: unknown; data?: Record<string, unknown> } : {};
  const data = event.data;
  if (!data || !isResendId(data.email_id)) return null;
  const bounce = data.bounce && typeof data.bounce === 'object' ? data.bounce as { type?: unknown } : {};
  // `suppressed`: the provider no longer sends there, after an earlier bounce or complaint.
  const how = event.type === 'email.complained' ? 'complained' as const : event.type === 'email.suppressed' ? 'returned' as const : event.type === 'email.failed' ? 'failed' as const
    : event.type === 'email.bounced' ? bounce.type === 'Permanent' ? 'returned' as const : 'failed' as const : null;
  return how && { emailId: data.email_id, how };
}

/** True only when the provider's report names exactly the resort→guest pair we stored for this send. */
export function sentPairMatches(sent: Pick<SentEmailRef, 'from' | 'to'>, pair: { resortAddress: string; guestAddress: string }) {
  return sent.from === pair.resortAddress && sent.to.includes(pair.guestAddress);
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decodeEntities(text: string) {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    const code = lower.startsWith('#x') ? parseInt(lower.slice(2), 16) : lower.startsWith('#') ? parseInt(lower.slice(1), 10) : NaN;
    if (Number.isFinite(code)) return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : '';
    return ENTITIES[lower] ?? match;
  });
}

/** Converts untrusted HTML to plain text. HTML is never stored or rendered. */
function htmlToText(html: string) {
  return decodeEntities(html.slice(0, 200_000)
    .replace(/<(script|style|head|title|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(HTML_COMMENT, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, ''));
}

/** Drops quoted history so a reply chain shows each guest turn once. Falls back to the full text. */
function stripQuotedReply(text: string) {
  const lines = text.split('\n');
  const cut = lines.findIndex(line => /^\s*On\b.{1,300}\bwrote:\s*$/.test(line) || /^\s*-{2,}\s*Original Message\s*-{2,}/i.test(line));
  const kept = (cut >= 0 ? lines.slice(0, cut) : lines).filter(line => !/^\s*>/.test(line)).join('\n').trim();
  return kept || text.trim();
}

export function cleanBody(text: string | null | undefined, html: string | null | undefined) {
  const source = text?.trim() ? text : html ? htmlToText(html) : '';
  const plain = stripQuotedReply(source.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n'));
  return plain.length > MAX_EMAIL_CONTENT ? `${plain.slice(0, MAX_EMAIL_CONTENT - 1)}…` : plain;
}

function cleanSubject(subject: unknown) {
  const value = typeof subject === 'string' ? subject.replace(/[\r\n\t]+/g, ' ').trim() : '';
  return value.replace(/^((re|fwd?|aw|sv)\s*:\s*)+/i, '').slice(0, 200) || '(no subject)';
}

function messageIds(value: unknown, limit = 20) {
  return typeof value === 'string' ? (value.match(MESSAGE_ID) ?? []).slice(-limit) : [];
}

function header(headers: unknown, name: string) {
  if (!headers || typeof headers !== 'object') return undefined;
  const entry = Object.entries(headers as Record<string, unknown>).find(([key]) => key.toLowerCase() === name);
  return typeof entry?.[1] === 'string' ? entry[1] : undefined;
}

function displayName(fromHeader: string | undefined) {
  const match = fromHeader && /^\s*"?([^"<]{1,80}?)"?\s*</.exec(fromHeader);
  const name = match?.[1].replace(/[\r\n]/g, ' ').trim();
  return name && !name.includes('@') ? name : undefined;
}

type InboundEmail = {
  sender: string; name?: string; recipients: string[]; subject: string; content: string;
  messageId?: string; threadIds: string[]; senderVerified: boolean; authFailed: boolean;
};
/** Normalizes Resend's received-email resource. Authentication comes from Resend's receiving server, not message headers. */
export function normalizeReceivedEmail(resource: unknown): InboundEmail | null {
  const email = resource && typeof resource === 'object' ? resource as Record<string, unknown> : {};
  const sender = normalizeAddress(email.from);
  if (!sender) return null;
  const auth = email.authentication && typeof email.authentication === 'object' ? email.authentication as Record<string, unknown> : {};
  const list = (value: unknown) => Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').slice(0, 50) : [];
  return {
    sender, name: displayName(header(email.headers, 'from')),
    recipients: [...list(email.to), ...list(email.cc)],
    subject: cleanSubject(email.subject),
    content: cleanBody(typeof email.text === 'string' ? email.text : null, typeof email.html === 'string' ? email.html : null),
    messageId: messageIds(email.message_id, 1)[0],
    threadIds: [...messageIds(header(email.headers, 'references')), ...messageIds(header(email.headers, 'in-reply-to'))].slice(-20),
    senderVerified: auth.dmarc === 'pass',
    authFailed: auth.dmarc === 'fail' || (auth.spf === 'fail' && auth.dkim === 'fail'),
  };
}

export class EmailFetchError extends Error {
  constructor(message: string, readonly retryable: boolean) { super(message); }
}
export async function fetchReceivedEmail(emailId: string, env: Env, transport: typeof fetch = fetch) {
  if (!env.RESEND_API_KEY) throw new EmailFetchError('RESEND_API_KEY is not set in Convex', true);
  let response: Response;
  try {
    // We display text only. Keep embedded images as references instead of downloading their base64 data.
    response = await transport(`${RESEND_API}/emails/receiving/${encodeURIComponent(emailId)}?html_format=cid`, {
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}` }, signal: AbortSignal.timeout(15_000),
    });
  } catch { throw new EmailFetchError('Resend could not be reached', true); }
  // 404 can be briefly eventual after the webhook; keep it retryable within the attempt budget.
  if (!response.ok) throw new EmailFetchError(`Resend returned HTTP ${response.status}`, response.status === 404 || response.status === 429 || response.status >= 500);
  return await response.json() as unknown;
}

/** Reads one sent email (`GET /emails/{id}`). Read-only: a failure here can never resend anything. */
export async function fetchSentEmail(emailId: string, env: Env, transport: typeof fetch = fetch): Promise<Omit<SentEmailRef, 'messageId'> & { messageId?: string }> {
  if (!env.RESEND_API_KEY) throw new EmailFetchError('RESEND_API_KEY is not set in Convex', true);
  let response: Response;
  try {
    response = await transport(`${RESEND_API}/emails/${encodeURIComponent(emailId)}`, {
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}` }, signal: AbortSignal.timeout(15_000),
    });
  } catch { throw new EmailFetchError('Resend could not be reached', true); }
  if (!response.ok) throw new EmailFetchError(`Resend returned HTTP ${response.status}`, response.status === 404 || response.status === 429 || response.status >= 500);
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  return {
    emailId, messageId: rfcMessageId(body.message_id), from: normalizeAddress(body.from),
    to: stringList(body.to).map(normalizeAddress).filter((a): a is string => !!a),
  };
}

function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}

/** A labelled HTTPS link on its own line becomes a keyboard-accessible email action. */
function emailReplyLine(line: string) {
  const action = /^(?:(.{1,80}?)(?:\s*:\s+|\s+[–—-]\s+))?(https:\/\/[^\s<>"']+)$/iu.exec(line.trim());
  if (!action) return escapeHtml(line);
  const [, label, destination] = action;
  try {
    const url = new URL(destination);
    if (!url.hostname || url.username || url.password) return escapeHtml(line);
    return `<a href="${escapeHtml(url.href)}" style="display:inline-block;padding:9px 14px;margin:4px 0;background:#174c50;color:#fff;border-radius:4px;text-decoration:underline">${escapeHtml(label || destination)}</a>`;
  } catch {
    return escapeHtml(line);
  }
}

type EmailReply = { from: string; to: string; replyTo: string; subject: string; text: string; threadIds: string[] };
export function buildReplyPayload(reply: EmailReply) {
  const threadIds = reply.threadIds.filter(id => RFC_MESSAGE_ID.test(id)).slice(-10);
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5">${reply.text.split(/\r?\n/).map(emailReplyLine).join('<br>')}</div>`;
  return {
    from: reply.from, to: [reply.to], reply_to: [reply.replyTo],
    subject: `Re: ${cleanSubject(reply.subject)}`, text: reply.text, html,
    ...(threadIds.length ? { headers: { 'In-Reply-To': threadIds[threadIds.length - 1], References: threadIds.join(' ') } } : {}),
  };
}

type EmailSendResult = { state: 'sent'; id?: string } | { state: 'rejected' | 'uncertain'; reason: string };
/** `Idempotency-Key` makes a retried request for the same staff reply send at most one email. */
export async function sendEmailReply(reply: EmailReply, requestId: string, env: Env, transport: typeof fetch = fetch): Promise<EmailSendResult> {
  if (!env.RESEND_API_KEY) return { state: 'rejected', reason: 'Email replies are not configured. Set RESEND_API_KEY in Convex.' };
  let response: Response;
  try {
    response = await transport(`${RESEND_API}/emails`, {
      method: 'POST', signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json', 'idempotency-key': `staff-reply/${requestId}` },
      body: JSON.stringify(buildReplyPayload(reply)),
    });
  } catch { return { state: 'uncertain', reason: 'Email delivery could not be confirmed. Check the Resend log before resending.' }; }
  if (response.ok) {
    let id: string | undefined;
    try { const body = await response.json() as { id?: unknown }; id = typeof body.id === 'string' ? body.id : undefined; } catch { /* Accepted without a readable id. */ }
    return { state: 'sent', ...(id ? { id } : {}) };
  }
  if (response.status === 409 || response.status >= 500) return { state: 'uncertain', reason: 'Email delivery could not be confirmed. Check the Resend log before resending.' };
  return { state: 'rejected', reason: `Resend rejected the email (HTTP ${response.status}).` };
}

export function emailReplyBlocked(session: { staffChannelAddress?: string; emailThread?: { replyToken: string }; visitorEmail?: string }, env: Env) {
  if (env.EMAIL_CHANNEL_REPLY_ENABLED !== '1') return 'Email replies are turned off for this deployment.';
  if (!env.RESEND_API_KEY) return 'Email replies are not configured. Set RESEND_API_KEY in Convex.';
  if (!session.staffChannelAddress || !configuredAddresses(env).includes(session.staffChannelAddress)) return 'This resort address no longer receives email. Reply from your mail client.';
  if (!session.emailThread || !normalizeAddress(session.visitorEmail)) return 'This email conversation has no reply address.';
  return null;
}
