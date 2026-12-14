import { graphUrl, requestJson } from './graphClient';
import { resolveMetaAccount, resolveWhatsAppAccount, type EnvMap } from '../../shared/socialAccounts';
import { runtimeEnv } from '../../lib/env';

export type MetaSignalChannel = 'facebook' | 'instagram' | 'whatsapp';

export const META_TYPING_REFRESH_MS = 15_000;
const SIGNAL_TIMEOUT_MS = 3_000;
const MAX_TYPING_REFRESHES = 4;

async function postMetaSignal(
  url: string,
  token: string,
  body: object,
  transport: typeof fetch,
  parentSignal: AbortSignal,
): Promise<boolean> {
  if (parentSignal.aborted) return false;
  try {
    return (await requestJson(url, token, body, { transport, timeoutMs: SIGNAL_TIMEOUT_MS, signal: parentSignal })).ok;
  } catch {
    return false;
  }
}

function waitForRefresh(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise<boolean>(resolve => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function extractWhatsAppMessageId(eventKey?: string): string | undefined {
  if (!eventKey || !eventKey.startsWith('message:')) return undefined;
  const wamid = eventKey.slice('message:'.length).trim();
  return wamid || undefined;
}

/**
 * Best-effort read receipt + typing indicator for Messenger, Instagram, and WhatsApp while an
 * admitted AI turn is generating. Never throws and never blocks generation or reply dispatch.
 */
export async function startMetaTypingIndicator(
  channel: MetaSignalChannel,
  recipient: string,
  options: {
    accountId?: string | null;
    eventKey?: string;
    env?: EnvMap;
    transport?: typeof fetch;
    controller?: AbortController;
    refreshMs?: number;
  } = {},
): Promise<boolean> {
  const env = options.env ?? runtimeEnv();
  const transport = options.transport ?? fetch;
  const controller = options.controller ?? new AbortController();

  if (channel === 'whatsapp') {
    const wamid = extractWhatsAppMessageId(options.eventKey);
    if (!wamid) return false;
    const account = resolveWhatsAppAccount(options.accountId, env);
    if (!account.ok) return false;
    return await postMetaSignal(
      graphUrl('whatsapp', env, `${account.pathId}/messages`),
      account.token,
      {
        messaging_product: 'whatsapp',
        status: 'read',
        message_id: wamid,
        typing_indicator: { type: 'text' },
      },
      transport,
      controller.signal,
    );
  }

  const trimmedRecipient = recipient.trim();
  if (!trimmedRecipient) return false;
  const account = resolveMetaAccount(channel, options.accountId, env);
  if (!account.ok) return false;
  const url = graphUrl(channel, env, `${account.pathId}/messages`);

  await postMetaSignal(url, account.token, { recipient: { id: trimmedRecipient }, sender_action: 'mark_seen' }, transport, controller.signal);
  if (controller.signal.aborted) return false;

  const typingStarted = await postMetaSignal(
    url,
    account.token,
    { recipient: { id: trimmedRecipient }, sender_action: 'typing_on' },
    transport,
    controller.signal,
  );

  // Refresh typing_on periodically only when the caller supplied an AbortController to stop it.
  const refreshMs = options.refreshMs ?? META_TYPING_REFRESH_MS;
  if (typingStarted && options.controller && refreshMs > 0) {
    for (let refresh = 0; refresh < MAX_TYPING_REFRESHES; refresh++) {
      if (!await waitForRefresh(refreshMs, controller.signal)) break;
      const refreshed = await postMetaSignal(
        url,
        account.token,
        { recipient: { id: trimmedRecipient }, sender_action: 'typing_on' },
        transport,
        controller.signal,
      );
      if (!refreshed) break;
    }
  }

  return typingStarted;
}
