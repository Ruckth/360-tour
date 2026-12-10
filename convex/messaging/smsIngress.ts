// Plain Twilio SMS webhook ingress (no Convex registrations). Re-exported by messaging/model.ts for http.ts.
// Inbound messages only reach staff; no channelEvents are written, so the AI worker can never answer them.
import { internal } from '../_generated/api';
import type { ActionCtx } from '../_generated/server';
import {
  complianceReplyForKeyword,
  configuredTwoWayNumbers,
  parseTwilioInbound,
  trustedTwilioWebhookUrl,
  twimlResponse,
  verifyTwilioSignature,
  type SmsEnv,
} from './channels/sms';
import { runtimeEnv } from '../lib/env';

const MAX_WEBHOOK_BYTES = 64_000;

/**
 * HTTP handler for POST /sms/webhook.
 * - Acknowledges and drops deliveries while SMS inbound is switched off.
 * - Fails closed when the auth token is missing or the trusted public URL is unset.
 * - Verifies Twilio HMAC-SHA1 signature against SMS_TWILIO_WEBHOOK_URL only (no Host/URL injection).
 * - Accepts only configured two-way resort E.164 numbers (rejects spoofed/one-way routes).
 * - Persists and deduplicates by MessageSid in ONE transaction before HTTP 200.
 * - Never triggers AI; returns deterministic TwiML only for STOP / START / HELP.
 */
export async function handleSmsWebhook(
  ctx: Pick<ActionCtx, 'runMutation'>,
  request: Request,
  env: SmsEnv = runtimeEnv(),
): Promise<Response> {
  // Switched off: acknowledge and drop, so Twilio does not retry or flag the number's webhook.
  if (env.SMS_CHANNEL_INBOUND_ENABLED !== '1') return twimlResponse(null);
  if (!env.TWILIO_AUTH_TOKEN?.trim() || !trustedTwilioWebhookUrl(env)) {
    return new Response('SMS webhook is not configured', { status: 503 });
  }

  const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
  if (!contentType.includes('application/x-www-form-urlencoded')) {
    return new Response('Unsupported media type', { status: 400 });
  }

  const raw = await request.text();
  if (raw.length > MAX_WEBHOOK_BYTES) {
    return new Response('Payload too large', { status: 413 });
  }

  const params = new URLSearchParams(raw);
  const entries = [...params.entries()];
  const valid = await verifyTwilioSignature(entries, request.headers.get('x-twilio-signature'), env);
  if (!valid) {
    return new Response('Invalid signature', { status: 401 });
  }

  const parsed = parseTwilioInbound(params, env);
  if (!parsed) {
    return new Response('Invalid SMS payload', { status: 400 });
  }

  // Only verified two-way resort numbers may receive inbound SMS; one-way/unconfigured routes are ignored.
  if (!configuredTwoWayNumbers(env).includes(parsed.to)) {
    return twimlResponse(null);
  }

  try {
    const result = await ctx.runMutation(internal.messaging.smsPilot.receiveInbound, {
      messageSid: parsed.messageSid,
      from: parsed.from,
      to: parsed.to,
      body: parsed.body,
      ...(parsed.keyword ? { keyword: parsed.keyword } : {}),
      ...(parsed.profileName ? { profileName: parsed.profileName } : {}),
    });
    if (result.duplicate || parsed.handledByProvider) {
      // Duplicate MessageSid or Twilio Advanced Opt-Out (OptOutType present): Twilio already acknowledged.
      return twimlResponse(null);
    }
    return twimlResponse(complianceReplyForKeyword(parsed.keyword, env));
  } catch {
    // Never log raw payloads, secrets, or guest message content.
    return new Response('Could not persist SMS delivery', { status: 503 });
  }
}
