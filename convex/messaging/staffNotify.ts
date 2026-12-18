// Staff notifications: HTML email through Resend and a text push to the staff LINE (STAFF_LINE_USER_ID).
// Plain helpers for actions, no registrations: the guest handoff alert and the morning stock digest share them.
// Resend's fetch API runs in the default Convex runtime.
import { Resend } from 'resend';
import { LINE_TEXT_MAX } from '../shared/lineQuota';
import type { EffectiveSettings } from '../shared/siteSettings';
import { resolveLineAccount } from '../shared/socialAccounts';
import { fromHeader } from '../lib/email';
import { readEnv, runtimeEnv } from '../lib/env';
import { fetchLinePushQuota } from './channels/lineQuota';

/** What happened to one staff notification. `skipped`: not configured, nobody to send it to, or held back. Never throws. */
export type StaffDelivery = 'sent' | 'skipped' | 'failed';

/** The most addresses one staff email goes to, one message each (Resend's batch takes up to 100). */
export const STAFF_EMAIL_MAX_RECIPIENTS = 50;

/** Whether staff email can go out: a Resend key and a sender address. */
export function staffEmailConfigured() {
  return Boolean(readEnv('RESEND_API_KEY') && readEnv('EMAIL_FROM'));
}

/** Whether there is a staff LINE user to push to. */
export function staffLineConfigured() {
  return Boolean(readEnv('STAFF_LINE_USER_ID')?.trim());
}

/** The admin page at `path` (an app path) on this site, or undefined when SITE_URL isn't set. */
export function staffLink(path: string) {
  const site = readEnv('SITE_URL')?.trim().replace(/\/+$/, '');
  return site ? `${site}${path}` : undefined;
}

/**
 * Sends an email from EMAIL_FROM (display name from Settings). A list of addresses gets one message each, in one
 * Resend batch, so no one sees who else it went to. `idempotencyKey` makes a retried send a no-op at Resend.
 * `label` names it in the logs.
 */
export async function sendStaffEmail(
  settings: EffectiveSettings,
  message: { to: string | readonly string[]; subject: string; html: string },
  label: string,
  idempotencyKey?: string,
): Promise<StaffDelivery> {
  const apiKey = readEnv('RESEND_API_KEY');
  const from = readEnv('EMAIL_FROM');
  if (!apiKey || !from) {
    console.warn(`RESEND_API_KEY or EMAIL_FROM not configured, skipping ${label}`);
    return 'skipped';
  }
  const sender = fromHeader(from, settings);
  const options = idempotencyKey ? { idempotencyKey } : undefined;
  try {
    const resend = new Resend(apiKey);
    let error: unknown;
    if (typeof message.to === 'string') {
      ({ error } = await resend.emails.send({ from: sender, to: message.to, subject: message.subject, html: message.html }, options));
    } else {
      const to = message.to.slice(0, STAFF_EMAIL_MAX_RECIPIENTS);
      if (!to.length) return 'skipped';
      ({ error } = await resend.batch.send(to.map(address => ({ from: sender, to: address, subject: message.subject, html: message.html })), options));
    }
    if (!error) return 'sent';
    console.error(`Failed to send ${label}:`, error);
  } catch (error) {
    console.error(`Failed to send ${label}:`, error);
  }
  return 'failed';
}

/**
 * Pushes one text message (cut at LINE_TEXT_MAX) to the staff LINE user through the resolved LINE account.
 * `spareQuota`: a routine message that steps aside when this month's push quota is low or used up, so guest
 * replies and alerts keep what is left. A quota that can't be read doesn't stop it.
 */
export async function pushStaffLine(text: string, label: string, { spareQuota = false } = {}): Promise<StaffDelivery> {
  const lineUserId = readEnv('STAFF_LINE_USER_ID')?.trim();
  if (!lineUserId) return 'skipped';
  const lineAccount = resolveLineAccount(undefined, runtimeEnv());
  if (!lineAccount.ok) {
    console.warn(`${lineAccount.reason}; skipping ${label}`);
    return 'skipped';
  }
  if (spareQuota) {
    try {
      const quota = await fetchLinePushQuota({ token: lineAccount.token });
      if (quota.state === 'limited' && (quota.low || quota.exhausted)) {
        console.warn(`LINE push quota is low (${quota.remaining} of ${quota.limit} left); skipping ${label}`);
        return 'skipped';
      }
    } catch (error) {
      console.warn(`Could not read the LINE push quota before ${label}:`, error);
    }
  }
  try {
    const response = await fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST',
      headers: { authorization: `Bearer ${lineAccount.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ to: lineUserId, messages: [{ type: 'text', text: text.slice(0, LINE_TEXT_MAX) }] }),
      signal: AbortSignal.timeout(15000),
    });
    if (response.ok) return 'sent';
    console.error(`Failed to send ${label}:`, response.status);
  } catch (error) {
    console.error(`Failed to send ${label}:`, error);
  }
  return 'failed';
}
