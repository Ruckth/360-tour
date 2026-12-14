// invariant-only: plain Errors here are provider HTTP failures; adminReply curates what staff see. User-facing refusals use shared/refuse.
import { graphSend, graphUrl, requestJson } from './channels/graphClient';
import { INSTAGRAM_TEXT_BYTE_LIMIT, utf8ByteLength, whatsappAddressFields } from '../shared/richMessages';
import { MAX_ADMIN_REPLY_LENGTH } from '../shared/adminReply';
import { channelDisplayName, resolveMetaAccount, resolveWhatsAppAccount } from '../shared/socialAccounts';

export type FollowUpChannel = 'facebook' | 'instagram' | 'whatsapp';
export type UtilityTemplate = { name: string; language: string; text: string };
type Env = Readonly<Record<string, string | undefined>>;

/** Thrown only when validation or account/token matching fails before any external request is made. */
export class FollowUpPreSendError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FollowUpPreSendError';
  }
}

/** Meta answered and refused the follow-up; `code` is Meta's error code when it gave one. */
export class FollowUpProviderError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message);
    this.name = 'FollowUpProviderError';
  }
}

/** WhatsApp template errors that mean the cached template list is out of date: missing, paused or disabled. */
const TEMPLATE_UNAVAILABLE_CODES = new Set([132001, 132015, 132016]);
export const templateUnavailable = (error: unknown) => error instanceof FollowUpProviderError && error.code !== undefined && TEMPLATE_UNAVAILABLE_CODES.has(error.code);

export function permittedFollowUp(channel: string, lastGuestAt: number | undefined, now: number, env: Env, accountId?: string | null) {
  if (lastGuestAt === undefined || lastGuestAt > now) return null;
  const age = now - lastGuestAt;
  const day = 86_400_000;
  if (age <= day) return null;
  if (channel === 'whatsapp') {
    const account = resolveWhatsAppAccount(accountId, env, { requireConfiguredPhoneId: true });
    return account.ok && env.WHATSAPP_BUSINESS_ACCOUNT_ID?.trim() ? 'utility' as const : null;
  }
  const approved = env.MESSAGING_HUMAN_AGENT_CHANNELS?.split(',').map(value => value.trim());
  if ((channel === 'facebook' || channel === 'instagram') && age < 7 * day && approved?.includes(channel)) {
    const account = resolveMetaAccount(channel, accountId, env);
    return account.ok ? 'manual' as const : null;
  }
  return null;
}

type ProviderTemplate = {
  name?: string; language?: string; status?: string; category?: string;
  components?: { type?: string; format?: string; text?: string }[];
};

export function staticUtilityTemplate(template: ProviderTemplate): UtilityTemplate | null {
  const components = template.components;
  if (!template.name || !template.language || template.status !== 'APPROVED' || template.category !== 'UTILITY'
    || !components?.some(c => c.type === 'BODY')) return null;
  if (!components.every(c => ['HEADER', 'BODY', 'FOOTER'].includes(c.type ?? '') && (!c.format || c.format === 'TEXT')
    && typeof c.text === 'string' && c.text.trim() && !c.text.includes('{{'))) return null;
  const text = components.map(c => c.text).join('\n');
  return text.length <= MAX_ADMIN_REPLY_LENGTH ? { name: template.name, language: template.language, text } : null;
}

export async function approvedUtilityTemplates(env: Env, send = fetch): Promise<UtilityTemplate[]> {
  const account = env.WHATSAPP_BUSINESS_ACCOUNT_ID?.trim();
  const resolved = resolveWhatsAppAccount(env.WHATSAPP_PHONE_NUMBER_ID, env, { requireConfiguredPhoneId: true });
  const token = resolved.ok ? resolved.token : env.WHATSAPP_ACCESS_TOKEN?.trim();
  if (!account || !/^\d+$/.test(account) || !token) return [];
  const url = new URL(graphUrl('whatsapp', env, `${account}/message_templates`));
  url.search = new URLSearchParams({ fields: 'name,language,status,category,components', category: '["UTILITY"]', status: '["APPROVED"]', limit: '100' }).toString();
  const templates: UtilityTemplate[] = [];
  const cursors = new Set<string>();
  for (;;) {
    const response = await requestJson(url, token, undefined, { transport: send, timeoutMs: 10_000 });
    const page = response.body as { data?: ProviderTemplate[]; paging?: { next?: string; cursors?: { after?: string } } } | undefined;
    if (!response.ok || !Array.isArray(page?.data)) throw new Error('WhatsApp could not verify approved templates. Try again later.');
    for (const item of page.data) {
      const template = staticUtilityTemplate(item);
      if (template) templates.push(template);
    }
    const cursor = page.paging?.cursors?.after;
    if (!page.paging?.next || !cursor || cursors.has(cursor)) return templates;
    cursors.add(cursor);
    url.searchParams.set('after', cursor);
  }
}

/** Returns the provider message id (mid / wamid) when Meta reports one. */
export async function deliverFollowUp(channel: FollowUpChannel, recipient: string, text: string, template: UtilityTemplate | undefined, env: Env, accountId?: string | null, send = fetch): Promise<string | undefined> {
  let url: string;
  let token: string;
  let body: object;
  if (channel === 'whatsapp') {
    if (!template) throw new FollowUpPreSendError('Select an approved utility template.');
    const account = resolveWhatsAppAccount(accountId, env, { requireConfiguredPhoneId: true });
    if (!account.ok) throw new FollowUpPreSendError(account.reason);
    url = graphUrl('whatsapp', env, `${account.pathId}/messages`);
    token = account.token;
    body = { messaging_product: 'whatsapp', ...whatsappAddressFields(recipient), type: 'template', template: { name: template.name, language: { code: template.language } } };
  } else {
    const facebook = channel === 'facebook';
    if (!facebook && utf8ByteLength(text) > INSTAGRAM_TEXT_BYTE_LIMIT) {
      throw new FollowUpPreSendError('Instagram follow-ups are limited to 1,000 UTF-8 bytes.');
    }
    const account = resolveMetaAccount(channel, accountId, env);
    if (!account.ok) throw new FollowUpPreSendError(account.reason);
    url = graphUrl(channel, env, `${account.pathId}/messages`);
    token = account.token;
    body = { ...(facebook ? { messaging_type: 'MESSAGE_TAG' } : {}), tag: 'HUMAN_AGENT', recipient: { id: recipient }, message: { text } };
  }
  const result = await graphSend(url, token, body, { transport: send });
  if (result.state === 'sent') return result.providerMessageId;
  // No HTTP answer (network failure or timeout): adminReply reports it as unconfirmed.
  if (result.status === undefined) throw new Error(result.reason);
  // Classified reasons end in '.' or ')'; only the bare 5xx wording needs its full stop.
  const reason = /[.)]$/.test(result.reason ?? '') ? result.reason : `${result.reason}.`;
  throw new FollowUpProviderError(`${channelDisplayName(channel)} returned HTTP ${result.status}. ${reason} Check the channel before trying again.`, result.code);
}
