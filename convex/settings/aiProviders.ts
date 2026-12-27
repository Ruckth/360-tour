import { aiProviderEnv, readEnv } from '../lib/env';

/**
 * Who answers the AI's two uses, read from the settings on every call. Each use names its own model as `<provider>:<model>`
 * and each provider has its own key, so several can be at work side by side. concierge/ai asks the one a use chose.
 */
export type AiUse = 'guest' | 'staff';

/** How a provider is spoken to; each has its adapter in concierge/. `chat` is the Chat Completions API, which most services copy. */
type AiKind = 'claude' | 'responses' | 'chat';

/** One more OpenAI-style service is one more line. Its key is `<ID>_API_KEY`; `<ID>_BASE_URL` can name another address. */
const PROVIDERS = {
  anthropic: { name: 'Anthropic', kind: 'claude', address: 'https://api.anthropic.com' },
  openai: { name: 'OpenAI', kind: 'responses', address: 'https://api.openai.com/v1' },
  openrouter: { name: 'OpenRouter', kind: 'chat', address: 'https://openrouter.ai/api/v1' },
} as const satisfies Record<string, { name: string; kind: AiKind; address: string }>;
type ProviderId = keyof typeof PROVIDERS;
const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];

/** `other`: the service behind AI_API_BASE_URL when it is none of the above. */
export type AiConnection = { id: ProviderId | 'other'; name: string; kind: AiKind; address: string; keyName: string; apiKey: string | undefined };
export type AiModel = { model: string } & ({ connection: AiConnection; problem: null } | { connection: AiConnection | null; problem: string });

/** What a use runs on when its settings name nothing. */
const DEFAULT_MODEL = 'openai/gpt-6-luna';

const hostOf = (address: string) => { try { return new URL(address).hostname; } catch { return ''; } };
const set = (value: string | undefined) => value?.trim() || undefined;

/**
 * The key from before each provider had its own: AI_API_KEY belongs to the provider AI_API_BASE_URL is an address of, and
 * without an address to OpenRouter. It works until that provider gets its own key.
 */
function olderKey() {
  const address = set(readEnv('AI_API_BASE_URL')), host = address && hostOf(address);
  const id = host === undefined ? 'openrouter' : PROVIDER_IDS.find(name => {
    const own = hostOf(PROVIDERS[name].address);
    return PROVIDERS[name].kind !== 'claude' && (host === own || host.endsWith(`.${own}`));
  });
  return { id, address, apiKey: set(readEnv('AI_API_KEY')) };
}

function connectionTo(id: ProviderId): AiConnection {
  const { name, kind, address } = PROVIDERS[id], keyName = `${id.toUpperCase()}_API_KEY`;
  const apiKey = set(aiProviderEnv(id, 'API_KEY')), older = olderKey();
  if (!apiKey && older.apiKey && older.id === id) return { id, name, kind, keyName, apiKey: older.apiKey, address: older.address ?? address };
  return { id, name, kind, keyName, apiKey, address: set(aiProviderEnv(id, 'BASE_URL')) ?? address };
}

/**
 * A name without a provider: `claude-…` is Anthropic's, any other belongs to the older key. Where that one is gone,
 * `maker/model` is a name of OpenRouter and any other one of OpenAI.
 */
function connectionOfBareName(model: string): AiConnection {
  if (model.startsWith('claude-')) return connectionTo('anthropic');
  const { id, address, apiKey } = olderKey();
  if (!address && !apiKey) return connectionTo(model.includes('/') ? 'openrouter' : 'openai');
  if (id) return connectionTo(id);
  // Sol thinks and calls tools only in the Responses API, also behind another service's address.
  const kind = /^(?:openai\/)?gpt-6\.\d-sol$/.test(model) ? 'responses' : 'chat';
  return { id: 'other', name: hostOf(address ?? '') || 'AI_API_BASE_URL', kind, address: address ?? '', keyName: 'AI_API_KEY', apiKey };
}

/**
 * The model of one use, and why it cannot answer if it cannot. AI_SIMPLE_MODEL is the model of a use without its own setting;
 * AI_COMPLEX_MODEL then takes the guest's planning questions (`hard`).
 */
export function aiModel(use: AiUse, hard = false): AiModel {
  const names = [use === 'guest' ? 'AI_GUEST_MODEL' : 'AI_STAFF_MODEL', ...(use === 'guest' && hard ? ['AI_COMPLEX_MODEL'] as const : []), 'AI_SIMPLE_MODEL'] as const;
  const setting = names.find(name => set(readEnv(name)));
  const value = (setting && set(readEnv(setting))) ?? DEFAULT_MODEL;
  // OpenRouter's own names can end in `:free`, after a slash.
  const [, provider, named] = /^([\w-]+):\s*(.*)$/.exec(value) ?? [];
  const id = PROVIDER_IDS.find(name => name === provider?.toLowerCase());
  // A service of one's own may name its models `name:tag`.
  if (provider && (id ? !named : olderKey().id)) return { model: value, connection: null, problem: `${setting} must be ${PROVIDER_IDS.map(name => `${name}:<model>`).join(' or ')}` };
  const connection = id ? connectionTo(id) : connectionOfBareName(value);
  const model = id && named ? named : value;
  return connection.apiKey ? { model, connection, problem: null } : { model, connection, problem: `${connection.keyName} is missing` };
}

/** For Settings: the providers that have a key, what each use runs on, and why a use is off. Never a key. */
export function aiOverview() {
  const guest = aiModel('guest'), planning = aiModel('guest', true), staff = aiModel('staff');
  const shown = ({ model, connection, problem }: AiModel) => ({ model, provider: connection?.name ?? null, problem });
  return {
    providers: PROVIDER_IDS.map(id => { const { name, apiKey } = connectionTo(id); return { id, name, hasKey: Boolean(apiKey) }; }),
    guest: shown(guest), staff: shown(staff),
    /** Only when the guest's planning questions have a model of their own. */
    planning: planning.model === guest.model && planning.connection?.id === guest.connection?.id ? null : shown(planning),
    /** Whether Fast replies does anything: only OpenAI has it. */
    fastReplies: [guest, planning, staff].some(({ connection, problem }) => connection?.id === 'openai' && problem === null),
  };
}
