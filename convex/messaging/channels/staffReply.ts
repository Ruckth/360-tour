import { graphSend, graphUrl } from './graphClient';
import { providerRequest, type SendResult } from './adapter';
import { splitInstagramStaffReply } from '../../shared/adminReply';
import { whatsappAddressFields } from '../../shared/richMessages';
import { channelDisplayName, resolveLineAccount, resolveMetaAccount, resolveWhatsAppAccount, type EnvMap } from '../../shared/socialAccounts';

export type StaffReplyChannel = 'line' | 'facebook' | 'instagram' | 'whatsapp';
export type StaffReply = { channel: StaffReplyChannel; recipient: string; accountId: string | null; content: string; requestId: string };
/** `failed` holds the staff-readable error; `providerMessageIds` are the parts the channel accepted either way. */
export type StaffReplyResult = { partsSent: number; providerMessageIds: string[]; failed?: string };

/** The staff-readable wording for one failed provider call: unconfirmed (never retried) or rejected. */
function failure(channel: StaffReplyChannel, result: SendResult): string {
  const label = channelDisplayName(channel);
  if (result.state === 'uncertain') {
    return result.status === undefined
      ? `${label} delivery could not be confirmed. Check ${label} before resending.`
      : `${label} did not confirm delivery (${result.status}). Check ${label} before resending.`;
  }
  const reason = channel === 'line' ? undefined : result.reason;
  return `${label} rejected the reply (${result.status})${reason ? `: ${reason}` : ''}`;
}

/**
 * Sends an in-window staff reply once, from Convex (which holds the channel tokens). Never retries: a
 * multipart Instagram reply stops at the first failed part and reports the parts already accepted.
 * Accepted Meta ids are pushed into `providerMessageIds` as they arrive, so a caller keeps them even if this throws.
 */
export async function sendStaffReply(reply: StaffReply, env: EnvMap, transport: typeof fetch = fetch, providerMessageIds: string[] = []): Promise<StaffReplyResult> {
  const { channel, recipient, content } = reply;
  let token: string;
  let url: string;
  let bodies: object[];
  if (channel === 'line') {
    const account = resolveLineAccount(reply.accountId, env);
    if (!account.ok) return { partsSent: 0, providerMessageIds: [], failed: account.reason };
    token = account.token;
    url = 'https://api.line.me/v2/bot/message/push';
    bodies = [{ to: recipient, messages: [{ type: 'text', text: content }] }];
  } else {
    const account = channel === 'whatsapp' ? resolveWhatsAppAccount(reply.accountId, env) : resolveMetaAccount(channel, reply.accountId, env);
    if (!account.ok) return { partsSent: 0, providerMessageIds: [], failed: account.reason };
    token = account.token;
    url = graphUrl(channel, env, `${account.pathId}/messages`);
    bodies = channel === 'whatsapp'
      ? [{ messaging_product: 'whatsapp', recipient_type: 'individual', ...whatsappAddressFields(recipient), type: 'text', text: { preview_url: true, body: content } }]
      : channel === 'facebook'
        ? [{ messaging_type: 'RESPONSE', recipient: { id: recipient }, message: { text: content } }]
        : splitInstagramStaffReply(content).map(text => ({ recipient: { id: recipient }, message: { text } }));
  }
  for (const [index, body] of bodies.entries()) {
    const result = channel === 'line'
      // The retry key lets LINE drop a duplicate push of this same reply.
      ? await providerRequest(url, token, body, transport, { 'x-line-retry-key': reply.requestId })
      : await graphSend(url, token, body, { transport });
    if (result.state !== 'sent') {
      const detail = failure(channel, result);
      if (result.state === 'rejected') console.error('Staff channel reply rejected', { channel, status: result.status, code: result.code, fbtraceId: result.fbtraceId });
      if (index === 0) return { partsSent: 0, providerMessageIds, failed: detail };
      const label = channelDisplayName(channel);
      return {
        partsSent: index, providerMessageIds,
        failed: `${label} accepted ${index} of ${bodies.length} message parts before failing. Check ${label} before resending. (${detail})`,
      };
    }
    if (channel !== 'line' && result.providerMessageId) providerMessageIds.push(result.providerMessageId);
  }
  return { partsSent: bodies.length, providerMessageIds };
}
