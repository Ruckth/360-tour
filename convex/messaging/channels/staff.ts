// Shared rules for staff-owned channels (email, SMS). These channels never receive automatic replies.
import type { Doc } from '../../_generated/dataModel';
import { emailReplyBlocked } from './email';
import { smsReplyBlocked } from './sms';

type Env = Readonly<Record<string, string | undefined>>;
export type StaffChannel = 'email' | 'sms';

export function isStaffChannel(channel: Doc<'conversations'>['channel']): channel is StaffChannel {
  return channel === 'email' || channel === 'sms';
}

/** Delivery may have happened; the attempt is failed with a "check before resending" message, never retried. */
export class StaffChannelUncertain extends Error {}

/** Checked in the reply claim so a disabled channel never leaves the inbox in "sending". */
export function staffChannelReplyBlocked(session: Doc<'conversations'>, env: Env, content?: string): string | null {
  if (session.channel === 'email') return emailReplyBlocked(session, env);
  if (session.channel === 'sms') return smsReplyBlocked(session, env, content);
  return null;
}
