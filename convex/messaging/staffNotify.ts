// Staff notifications: an HTML email through Resend and a text push to the staff LINE (STAFF_LINE_USER_ID).
// Plain helpers for actions, no registrations: the guest handoff alert and the morning stock digest share them.
// Resend's fetch API runs in the default Convex runtime.
import { Resend } from 'resend';
import type { EffectiveSettings } from '../shared/siteSettings';
import { resolveLineAccount } from '../shared/socialAccounts';
import { fromHeader } from '../lib/email';
import { readEnv, runtimeEnv } from '../lib/env';

/** What happened to one staff notification. `skipped`: not configured, or nobody to send it to. Never throws. */
export type StaffDelivery = 'sent' | 'skipped' | 'failed';

/** Resend's limit on addresses in one email's `to`. */
export const STAFF_EMAIL_MAX_RECIPIENTS = 50;

/** Whether either staff channel is set up at all: Resend email, or a staff LINE user to push to. */
export function staffNotifyConfigured() {
  return Boolean((readEnv('RESEND_API_KEY') && readEnv('EMAIL_FROM')) || readEnv('STAFF_LINE_USER_ID')?.trim());
}

/** Sends one email to `to` from EMAIL_FROM (display name from Settings). `label` names it in the logs. */
export async function sendStaffEmail(
  settings: EffectiveSettings,
  message: { to: string | string[]; subject: string; html: string },
  label: string,
): Promise<StaffDelivery> {
  const apiKey = readEnv('RESEND_API_KEY');
  const from = readEnv('EMAIL_FROM');
  const to = typeof message.to === 'string' ? message.to : message.to.slice(0, STAFF_EMAIL_MAX_RECIPIENTS);
  if (!apiKey || !from) {
    console.warn(`RESEND_API_KEY or EMAIL_FROM not configured, skipping ${label}`);
    return 'skipped';
  }
  if (!to.length) return 'skipped';
  try {
    const { error } = await new Resend(apiKey).emails.send({ from: fromHeader(from, settings), to, subject: message.subject, html: message.html });
    if (!error) return 'sent';
    console.error(`Failed to send ${label}:`, error);
  } catch (error) {
    console.error(`Failed to send ${label}:`, error);
  }
  return 'failed';
}

/** Pushes one text message (at most 5,000 characters) to the staff LINE user through the resolved LINE account. */
export async function pushStaffLine(text: string, label: string): Promise<StaffDelivery> {
  const lineUserId = readEnv('STAFF_LINE_USER_ID')?.trim();
  if (!lineUserId) return 'skipped';
  const lineAccount = resolveLineAccount(undefined, runtimeEnv());
  if (!lineAccount.ok) {
    console.warn(`${lineAccount.reason}; skipping ${label}`);
    return 'skipped';
  }
  try {
    const response = await fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST',
      headers: { authorization: `Bearer ${lineAccount.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ to: lineUserId, messages: [{ type: 'text', text: text.slice(0, 5000) }] }),
      signal: AbortSignal.timeout(15000),
    });
    if (response.ok) return 'sent';
    console.error(`Failed to send ${label}:`, response.status);
  } catch (error) {
    console.error(`Failed to send ${label}:`, error);
  }
  return 'failed';
}
