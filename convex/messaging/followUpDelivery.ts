import { graphVersion } from './channels/adapter';
import { whatsappAddressFields } from '../shared/richMessages';
import { MAX_ADMIN_REPLY_LENGTH } from '../shared/adminReply';

export type FollowUpChannel = 'facebook' | 'instagram' | 'whatsapp';
export type UtilityTemplate = { name: string; language: string; text: string };
type Env = Readonly<Record<string, string | undefined>>;

export function permittedFollowUp(channel: string, lastGuestAt: number | undefined, now: number, env: Env, accountId?: string | null) {
  if (lastGuestAt === undefined || lastGuestAt > now) return null;
  const age = now - lastGuestAt;
  const day = 86_400_000;
  if (age <= day) return null;
  if (channel === 'whatsapp' && (!accountId || accountId === env.WHATSAPP_PHONE_NUMBER_ID) && env.WHATSAPP_ACCESS_TOKEN && env.WHATSAPP_BUSINESS_ACCOUNT_ID && env.WHATSAPP_PHONE_NUMBER_ID) return 'utility' as const;
  const approved = env.MESSAGING_HUMAN_AGENT_CHANNELS?.split(',').map(value => value.trim());
  if ((channel === 'facebook' || channel === 'instagram') && age < 7 * day && approved?.includes(channel)
    && env[channel === 'facebook' ? 'FACEBOOK_ACCESS_TOKEN' : 'INSTAGRAM_ACCESS_TOKEN']) return 'manual' as const;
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
  const account = env.WHATSAPP_BUSINESS_ACCOUNT_ID;
  const token = env.WHATSAPP_ACCESS_TOKEN;
  if (!account || !/^\d+$/.test(account) || !token) return [];
  const url = new URL(`https://graph.facebook.com/${graphVersion(env.WHATSAPP_GRAPH_API_VERSION)}/${account}/message_templates`);
  url.search = new URLSearchParams({ fields: 'name,language,status,category,components', category: '["UTILITY"]', status: '["APPROVED"]', limit: '100' }).toString();
  const templates: UtilityTemplate[] = [];
  const cursors = new Set<string>();
  for (;;) {
    const response = await send(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('WhatsApp could not verify approved templates. Try again later.');
    const page: { data: ProviderTemplate[]; paging?: { next?: string; cursors?: { after?: string } } } = await response.json();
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

export async function deliverFollowUp(channel: FollowUpChannel, recipient: string, text: string, template: UtilityTemplate | undefined, env: Env, accountId?: string | null, send = fetch) {
  let url: string;
  let token: string | undefined;
  let body: object;
  if (channel === 'whatsapp') {
    if (!template || !env.WHATSAPP_PHONE_NUMBER_ID) throw new Error('Select an approved utility template.');
    url = `https://graph.facebook.com/${graphVersion(env.WHATSAPP_GRAPH_API_VERSION)}/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`;
    token = env.WHATSAPP_ACCESS_TOKEN;
    body = { messaging_product: 'whatsapp', ...whatsappAddressFields(recipient), type: 'template', template: { name: template.name, language: { code: template.language } } };
  } else {
    const facebook = channel === 'facebook';
    if (!facebook && new TextEncoder().encode(text).length > 1000) throw new Error('Instagram follow-ups are limited to 1,000 UTF-8 bytes.');
    url = `https://graph.${facebook ? 'facebook' : 'instagram'}.com/${graphVersion(facebook ? env.FACEBOOK_GRAPH_API_VERSION : env.INSTAGRAM_GRAPH_API_VERSION)}/${accountId ? encodeURIComponent(accountId) : "me"}/messages`;
    token = facebook ? env.FACEBOOK_ACCESS_TOKEN : env.INSTAGRAM_ACCESS_TOKEN;
    body = { ...(facebook ? { messaging_type: 'MESSAGE_TAG' } : {}), tag: 'HUMAN_AGENT', recipient: { id: recipient }, message: {text} };
  }
  const response = await send(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`The channel returned HTTP ${response.status}. Check the channel before trying again.`);
}
