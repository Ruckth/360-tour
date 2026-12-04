import { v } from 'convex/values';
import { canonicalPhone } from './phone';

/**
 * Pure SMS rules shared by Convex backend and admin UI:
 * - GSM-7 vs UCS-2 realistic segment counting (matching Twilio/SMPP boundaries)
 * - E.164 destination normalization and sender capability classification
 * - Thailand pilot full-URL policy (no shorteners, HTTPS only, optional registered-domain allowlist)
 * - STOP / START / HELP keyword classification and SMS pilot consent wording
 */

export const MAX_SMS_INBOUND_LENGTH = 2000;
export const SMS_RECOMMENDED_MAX_SEGMENTS = 3;

export const SMS_CONSENT_WORDING_V1 = {
  version: 'sms-pilot-v1',
  text: 'May we send you SMS follow-ups about your stay or enquiry to this phone number? Standard messaging rates may apply. On two-way numbers you can reply STOP at any time to opt out; on one-way sender routes, contact our resort desk to stop SMS messages immediately.',
} as const;

export const SMS_CONSENT_SOURCES = ['in_person', 'phone_call', 'written_form', 'guest_message'] as const;
export type SmsConsentRecordSource = (typeof SMS_CONSENT_SOURCES)[number];
export type SmsConsentStoredSource = SmsConsentRecordSource | 'inbound_start' | 'inbound_stop' | 'staff_opt_out';

export const smsConsentStatusValidator = v.union(v.literal('opted_in'), v.literal('opted_out'));
export type SmsConsentStatus = 'opted_in' | 'opted_out';

export const smsConsentRecordSourceValidator = v.union(
  v.literal('in_person'),
  v.literal('phone_call'),
  v.literal('written_form'),
  v.literal('guest_message'),
  v.literal('staff_opt_out'),
);

export const conversationSmsConsentValidator = v.object({
  phoneE164: v.string(),
  accountAddress: v.string(),
  status: smsConsentStatusValidator,
  at: v.number(),
  source: v.string(),
  recordedBy: v.optional(v.string()),
  wordingVersion: v.optional(v.string()),
});

export const SMS_CONSENT_SOURCE_LABELS: Record<SmsConsentStoredSource, string> = {
  in_person: 'In person',
  phone_call: 'Phone call',
  written_form: 'Written form',
  guest_message: 'Message from the guest',
  inbound_start: 'Guest replied START',
  inbound_stop: 'Guest replied STOP',
  staff_opt_out: 'Staff recorded opt-out',
};

// Strict E.164: leading '+', country code 1-9, 7 to 15 total digits.
const STRICT_E164 = /^\+[1-9]\d{6,14}$/;
// Alphanumeric Sender ID (Twilio / GSM): 1-11 ASCII letters, digits, or spaces, containing at least one letter.
const ALPHANUMERIC_SENDER = /^(?=.*[A-Za-z])[A-Za-z0-9 ]{1,11}$/;

/** Normalizes a phone number to strict E.164 (Thailand default for national digits), or undefined if invalid. */
export function normalizeSmsDestination(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (STRICT_E164.test(trimmed)) return trimmed;
  const canonical = canonicalPhone(trimmed);
  return canonical && STRICT_E164.test(canonical) ? canonical : undefined;
}

export type SmsSenderKind = 'two_way_number' | 'one_way_alphanumeric' | 'invalid';

export type ClassifiedSmsSender =
  | { kind: 'two_way_number'; normalized: string }
  | { kind: 'one_way_alphanumeric'; normalized: string }
  | { kind: 'invalid'; normalized: '' };

/** Classifies a resort SMS sender as either an E.164 number or a one-way alphanumeric sender ID. */
export function classifySmsSender(value: string | undefined): ClassifiedSmsSender {
  if (!value) return { kind: 'invalid', normalized: '' };
  const trimmed = value.trim();
  if (!trimmed) return { kind: 'invalid', normalized: '' };
  if (STRICT_E164.test(trimmed)) {
    return { kind: 'two_way_number', normalized: trimmed };
  }
  const collapsed = trimmed.replace(/\s+/g, ' ');
  if (ALPHANUMERIC_SENDER.test(collapsed) && collapsed.length <= 11) {
    return { kind: 'one_way_alphanumeric', normalized: collapsed };
  }
  return { kind: 'invalid', normalized: '' };
}

// GSM 03.38 7-bit default alphabet (1 septet each).
const GSM7_BASIC = new Set([
  '@', '£', '$', '¥', 'è', 'é', 'ù', 'ì', 'ò', 'Ç', '\n', 'Ø', 'ø', '\r', 'Å', 'å',
  'Δ', '_', 'Φ', 'Γ', 'Λ', 'Ω', 'Π', 'Ψ', 'Σ', 'Θ', 'Ξ', 'Æ', 'æ', 'ß', 'É', ' ',
  '!', '"', '#', '¤', '%', '&', "'", '(', ')', '*', '+', ',', '-', '.', '/',
  '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', ':', ';', '<', '=', '>', '?',
  '¡', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O',
  'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z', 'Ä', 'Ö', 'Ñ', 'Ü', '§',
  '¿', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o',
  'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z', 'ä', 'ö', 'ñ', 'ü', 'à',
]);

// GSM 03.38 extension table (2 septets each: ESC + code).
const GSM7_EXTENDED = new Set(['\f', '^', '{', '}', '\\', '[', '~', ']', '|', '€']);

export type SmsEncoding = 'GSM-7' | 'UCS-2';

export type SmsSegmentAnalysis = {
  encoding: SmsEncoding;
  /** GSM-7 septets (counting extended chars as 2) or UTF-16 code units for UCS-2. */
  units: number;
  /** Number of billed SMS segments (0 for empty string). */
  segments: number;
  /** Maximum units per segment in the active single or concatenated mode (160/153 or 70/67). */
  perSegment: number;
  /** Units remaining in the current segment before another billed segment starts. */
  remaining: number;
  /** First few unique non-GSM-7 characters that forced UCS-2, if any. */
  nonGsmChars: string[];
};

/**
 * Realistic GSM-7 / UCS-2 SMS segment calculator matching Twilio/SMPP packing:
 * - GSM-7: 160 septets single, 153 septets per concatenated part (never splits a 2-septet extended char across parts)
 * - UCS-2: 70 UTF-16 code units single, 67 UTF-16 code units per concatenated part (never splits a surrogate pair across parts)
 */
export function analyzeSmsSegments(text: string): SmsSegmentAnalysis {
  if (!text) {
    return { encoding: 'GSM-7', units: 0, segments: 0, perSegment: 160, remaining: 160, nonGsmChars: [] };
  }

  let isGsm7 = true;
  let gsmUnits = 0;
  const gsmCharWidths: number[] = [];
  const nonGsmSet = new Set<string>();

  for (const char of text) {
    if (GSM7_BASIC.has(char)) {
      gsmUnits += 1;
      gsmCharWidths.push(1);
    } else if (GSM7_EXTENDED.has(char)) {
      gsmUnits += 2;
      gsmCharWidths.push(2);
    } else {
      isGsm7 = false;
      if (nonGsmSet.size < 5) nonGsmSet.add(char);
    }
  }

  if (isGsm7) {
    if (gsmUnits <= 160) {
      return {
        encoding: 'GSM-7',
        units: gsmUnits,
        segments: 1,
        perSegment: 160,
        remaining: 160 - gsmUnits,
        nonGsmChars: [],
      };
    }
    let segments = 1;
    let usedInCurrent = 0;
    for (const width of gsmCharWidths) {
      if (usedInCurrent + width > 153) {
        segments += 1;
        usedInCurrent = width;
      } else {
        usedInCurrent += width;
      }
    }
    return {
      encoding: 'GSM-7',
      units: gsmUnits,
      segments,
      perSegment: 153,
      remaining: 153 - usedInCurrent,
      nonGsmChars: [],
    };
  }

  // UCS-2: JS string length equals UTF-16 code units (1 for BMP/Thai, 2 for astral emoji).
  const ucsUnits = text.length;
  if (ucsUnits <= 70) {
    return {
      encoding: 'UCS-2',
      units: ucsUnits,
      segments: 1,
      perSegment: 70,
      remaining: 70 - ucsUnits,
      nonGsmChars: [...nonGsmSet],
    };
  }
  let segments = 1;
  let usedInCurrent = 0;
  for (const char of text) {
    const width = char.length; // 1 for BMP, 2 for surrogate pair
    if (usedInCurrent + width > 67) {
      segments += 1;
      usedInCurrent = width;
    } else {
      usedInCurrent += width;
    }
  }
  return {
    encoding: 'UCS-2',
    units: ucsUnits,
    segments,
    perSegment: 67,
    remaining: 67 - usedInCurrent,
    nonGsmChars: [...nonGsmSet],
  };
}

// Known public URL shortener domains prohibited by Thailand SMS carrier/Twilio guidelines.
const URL_SHORTENER_DOMAINS = new Set([
  'bit.ly', 'bitly.com', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly', 'is.gd', 'buff.ly',
  'rb.gy', 'cutt.ly', 'shorturl.at', 'rebrand.ly', 'tiny.cc', 's.id', 'lnkd.in',
  'bl.ink', 'v.gd', 'qr.ae', 'adf.ly', 'soo.gd', 'clck.ru', 'short.io', 't.ly',
  'linktr.ee', 'l.facebook.com', 'fb.me', 'g.co', 'amzn.to', 'youtu.be',
]);

const EXPLICIT_URL_PATTERN = /\bhttps?:\/\/[^\s<>()]+/gi;
const BARE_URL_PATTERN = /(^|[\s(])((?:www\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?:\.(?:com|net|org|co|io|th|me|ly|gl|gd|gy|cc|to|be|ee|at|id|in|ru|ae|de|uk|app|dev|site|hotel|resort|example)(?:\/[^\s<>()]*)?|\.[a-z]{2,}\/[^\s<>()]+))/gi;

function trimTrailingUrlPunctuation(raw: string) {
  return raw.replace(/[.,!?;:'")\]}]+$/, '');
}

function normalizeDomain(domain: string) {
  return domain.trim().toLowerCase().replace(/^\.+|\.+$/g, '');
}

function hostMatchesAllowed(host: string, allowedDomains: readonly string[]) {
  const normalizedHost = normalizeDomain(host);
  return allowedDomains.some((entry) => {
    const allowed = normalizeDomain(entry);
    return !!allowed && (normalizedHost === allowed || normalizedHost.endsWith(`.${allowed}`));
  });
}

function isShortenerHost(host: string) {
  const normalizedHost = normalizeDomain(host);
  return URL_SHORTENER_DOMAINS.has(normalizedHost)
    || [...URL_SHORTENER_DOMAINS].some((shortener) => normalizedHost.endsWith(`.${shortener}`));
}

export type SmsUrlPolicyResult =
  | { ok: true; urls: string[] }
  | { ok: false; code: 'shortened_url' | 'insecure_url' | 'bare_url' | 'unregistered_domain'; reason: string; url: string };

/**
 * Thailand SMS full-URL policy for pilot sends:
 * - Shortened URLs are always blocked.
 * - Links must use full `https://` URLs (no `http://`, no bare domain links).
 * - For Thai (+66) destinations, or whenever allowedDomains is non-empty, every URL host must be on the registered domain allowlist.
 */
export function checkSmsUrlPolicy(
  text: string,
  options?: { destinationE164?: string; allowedDomains?: readonly string[] },
): SmsUrlPolicyResult {
  const allowedDomains = (options?.allowedDomains ?? []).map(normalizeDomain).filter(Boolean);
  const isThaiDestination = Boolean(options?.destinationE164?.startsWith('+66'));
  const explicitUrls: string[] = [];

  for (const match of text.matchAll(EXPLICIT_URL_PATTERN)) {
    const raw = trimTrailingUrlPunctuation(match[0]);
    explicitUrls.push(raw);
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      return {
        ok: false,
        code: 'insecure_url',
        url: raw,
        reason: `Use a valid full https:// URL instead of "${raw}".`,
      };
    }
    const host = parsed.hostname.toLowerCase();
    if (isShortenerHost(host)) {
      return {
        ok: false,
        code: 'shortened_url',
        url: raw,
        reason: `Shortened URLs (${host}) are blocked under Thailand SMS policy. Use the full registered https:// link.`,
      };
    }
    if (parsed.protocol !== 'https:') {
      return {
        ok: false,
        code: 'insecure_url',
        url: raw,
        reason: `SMS links must use full https:// URLs (${raw}).`,
      };
    }
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':')) {
      return {
        ok: false,
        code: 'unregistered_domain',
        url: raw,
        reason: 'IP-address URLs are not permitted in SMS messages. Use a registered https:// domain.',
      };
    }
    if (allowedDomains.length > 0 && !hostMatchesAllowed(host, allowedDomains)) {
      return {
        ok: false,
        code: 'unregistered_domain',
        url: raw,
        reason: `URL domain "${host}" is not in the registered SMS URL allowlist (${allowedDomains.join(', ')}).`,
      };
    }
    if (isThaiDestination && allowedDomains.length === 0) {
      return {
        ok: false,
        code: 'unregistered_domain',
        url: raw,
        reason: 'Thailand SMS links require a registered domain in SMS_ALLOWED_URL_DOMAINS (or SITE_URL). Remove the link or configure allowed domains.',
      };
    }
  }

  // Strip explicit URLs and email addresses before checking for bare/schemeless links like `bit.ly/abc` or `example.com/book`.
  const withoutExplicit = text
    .replace(EXPLICIT_URL_PATTERN, ' ')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, ' ');

  for (const match of withoutExplicit.matchAll(BARE_URL_PATTERN)) {
    const raw = trimTrailingUrlPunctuation(match[2] ?? '');
    if (!raw) continue;
    const host = raw.split('/')[0].toLowerCase().replace(/^www\./, '');
    if (isShortenerHost(host)) {
      return {
        ok: false,
        code: 'shortened_url',
        url: raw,
        reason: `Shortened URLs (${host}) are blocked under Thailand SMS policy. Use the full registered https:// link.`,
      };
    }
    return {
      ok: false,
      code: 'bare_url',
      url: raw,
      reason: `Write "${raw}" as a full registered https:// URL for SMS delivery.`,
    };
  }

  return { ok: true, urls: explicitUrls };
}

export type SmsInboundKeyword = 'stop' | 'start' | 'help' | null;

const STOP_KEYWORDS = new Set(['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT']);
const START_KEYWORDS = new Set(['START', 'UNSTOP']);
const HELP_KEYWORDS = new Set(['HELP', 'INFO']);

/** Classifies deterministic CTIA/Twilio inbound SMS compliance keywords. */
export function classifySmsKeyword(text: string | undefined, optOutType?: string | undefined): SmsInboundKeyword {
  const providerType = optOutType?.trim().toUpperCase();
  if (providerType === 'STOP') return 'stop';
  if (providerType === 'START') return 'start';
  if (providerType === 'HELP') return 'help';

  const normalized = (text ?? '').trim().replace(/[.!?]+$/, '').trim().toUpperCase();
  if (!normalized) return null;
  if (STOP_KEYWORDS.has(normalized)) return 'stop';
  if (START_KEYWORDS.has(normalized)) return 'start';
  if (HELP_KEYWORDS.has(normalized)) return 'help';
  return null;
}

const ONE_WAY_SMS_REPLY_PROMPT = /\b(?:reply|text\s+back)\s+(?:stop|start|help|[0-9])\b/i;

/**
 * Validates outbound copy for one-way SMS routes (alphanumeric senders or unverified E.164 numbers):
 * - Requires a configured staffed contact route (`helpContact`) so the guest can withdraw consent.
 * - Rejects misleading "reply STOP" / "reply 1" instructions that fail on one-way senders.
 * - Requires the staffed opt-out contact route to be visible in the SMS text sent to the guest.
 */
export function oneWaySmsPolicyError(text: string | undefined, helpContact: string | null | undefined): string | null {
  const contact = helpContact?.trim();
  if (!contact) {
    return 'One-way SMS routes require SMS_HELP_CONTACT so guests receive a visible staffed opt-out route.';
  }
  if (text === undefined) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (ONE_WAY_SMS_REPLY_PROMPT.test(trimmed)) {
    return `This SMS sender is one-way and cannot receive replies. Remove "reply" prompts and direct guests to ${contact} instead.`;
  }
  if (!trimmed.toLowerCase().includes(contact.toLowerCase())) {
    return `One-way SMS must show the guest a staffed opt-out route (${contact}).`;
  }
  return null;
}
