import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiModel, aiOverview } from '../../convex/settings/aiProviders';

/** Which AI answers which use, from the settings alone. */

const NAMES = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENROUTER_API_KEY', 'AI_API_KEY', 'AI_API_BASE_URL', 'AI_SIMPLE_MODEL', 'AI_COMPLEX_MODEL', 'AI_GUEST_MODEL', 'AI_STAFF_MODEL'] as const;
const settings = (values: Partial<Record<typeof NAMES[number], string>>) => { for (const name of NAMES) vi.stubEnv(name, values[name] ?? ''); };
beforeEach(() => { settings({}); });
afterEach(() => { vi.unstubAllEnvs(); });

/** "provider model @ address with key", or why the use is off. */
function answers(use: 'guest' | 'staff', hard = false) {
  const { model, connection, problem } = aiModel(use, hard);
  return problem === null ? `${connection.id} ${model} @ ${connection.address} with ${connection.apiKey}` : `off: ${problem}`;
}
const all = () => [answers('guest'), answers('guest', true), answers('staff')];
const KEYS = { ANTHROPIC_API_KEY: 'a-key', OPENAI_API_KEY: 'o-key', OPENROUTER_API_KEY: 'r-key' };

describe('the settings in use today keep answering as they do', () => {
  /** An OpenAI key under the older name, its models in the older pair, and Claude for both uses. */
  const live = { AI_API_KEY: 'old-key', AI_API_BASE_URL: 'https://api.openai.com/v1', AI_SIMPLE_MODEL: 'gpt-6-luna', AI_COMPLEX_MODEL: 'gpt-6.2-sol', ANTHROPIC_API_KEY: 'a-key', AI_GUEST_MODEL: 'claude-haiku-5-5', AI_STAFF_MODEL: 'claude-opus-5-6' };

  it('Claude for both uses, planning questions too', () => {
    settings(live);
    expect(all()).toEqual([
      'anthropic claude-haiku-5-5 @ https://api.anthropic.com with a-key', 'anthropic claude-haiku-5-5 @ https://api.anthropic.com with a-key', 'anthropic claude-opus-5-6 @ https://api.anthropic.com with a-key',
    ]);
    expect(aiOverview()).toMatchObject({ guest: { provider: 'Anthropic', problem: null }, staff: { provider: 'Anthropic', problem: null }, fastReplies: false });
  });

  it('back to the older pair once a use names no model', () => {
    settings({ ...live, AI_GUEST_MODEL: '', AI_STAFF_MODEL: '' });
    expect(all()).toEqual([
      'openai gpt-6-luna @ https://api.openai.com/v1 with old-key', 'openai gpt-6.2-sol @ https://api.openai.com/v1 with old-key', 'openai gpt-6-luna @ https://api.openai.com/v1 with old-key',
    ]);
    expect(aiOverview().fastReplies).toBe(true);
  });

  it('the older pair stays with OpenAI once its key moves to its own name', () => {
    settings({ ...live, AI_GUEST_MODEL: '', AI_STAFF_MODEL: '', AI_API_KEY: '', AI_API_BASE_URL: '', OPENAI_API_KEY: 'o-key', OPENROUTER_API_KEY: 'r-key' });
    expect(all()).toEqual([
      'openai gpt-6-luna @ https://api.openai.com/v1 with o-key', 'openai gpt-6.2-sol @ https://api.openai.com/v1 with o-key', 'openai gpt-6-luna @ https://api.openai.com/v1 with o-key',
    ]);
    // Only OpenRouter names its models this way.
    vi.stubEnv('AI_GUEST_MODEL', 'z-ai/glm-5.3-flash:free');
    expect(answers('guest')).toBe('openrouter z-ai/glm-5.3-flash:free @ https://openrouter.ai/api/v1 with r-key');
  });

  it('a missing Claude key switches the use off and nothing silently on', () => {
    settings({ ...live, ANTHROPIC_API_KEY: ' ' });
    expect(all()).toEqual(Array(3).fill('off: ANTHROPIC_API_KEY is missing'));
  });
});

describe('each use picks its own provider', () => {
  it.each([
    ['anthropic:claude-haiku-5-5', 'anthropic claude-haiku-5-5 @ https://api.anthropic.com with a-key'],
    ['claude-haiku-5-5', 'anthropic claude-haiku-5-5 @ https://api.anthropic.com with a-key'],
    ['openai:gpt-6-luna', 'openai gpt-6-luna @ https://api.openai.com/v1 with o-key'],
    ['openrouter:z-ai/glm-5.3-flash', 'openrouter z-ai/glm-5.3-flash @ https://openrouter.ai/api/v1 with r-key'],
    [' OpenRouter: z-ai/glm-5.3-flash:free ', 'openrouter z-ai/glm-5.3-flash:free @ https://openrouter.ai/api/v1 with r-key'],
    // Claude through OpenRouter is a model of OpenRouter.
    ['openrouter:anthropic/claude-opus-5-6', 'openrouter anthropic/claude-opus-5-6 @ https://openrouter.ai/api/v1 with r-key'],
  ])('%s', (value, answer) => {
    settings({ ...KEYS, AI_GUEST_MODEL: value });
    expect([answers('guest'), answers('guest', true)]).toEqual([answer, answer]);
    settings({ ...KEYS, AI_STAFF_MODEL: value });
    expect(answers('staff')).toBe(answer);
  });

  it('two providers at once, each with its own key', () => {
    settings({ ...KEYS, AI_GUEST_MODEL: 'openai:gpt-6-luna', AI_STAFF_MODEL: 'openrouter:openai/gpt-6-luna' });
    expect(aiOverview()).toEqual({
      providers: [{ id: 'anthropic', name: 'Anthropic', hasKey: true }, { id: 'openai', name: 'OpenAI', hasKey: true }, { id: 'openrouter', name: 'OpenRouter', hasKey: true }],
      guest: { model: 'gpt-6-luna', provider: 'OpenAI', problem: null }, staff: { model: 'openai/gpt-6-luna', provider: 'OpenRouter', problem: null }, planning: null, fastReplies: true,
    });
  });

  it.each([
    ['openai:gpt-6-luna', 'OPENAI_API_KEY is missing'], ['openrouter:z-ai/glm-5.3-flash', 'OPENROUTER_API_KEY is missing'], ['claude-haiku-5-5', 'ANTHROPIC_API_KEY is missing'],
    ['gemini:flash', 'AI_GUEST_MODEL must be anthropic:<model> or openai:<model> or openrouter:<model>'], ['openai:', 'AI_GUEST_MODEL must be anthropic:<model> or openai:<model> or openrouter:<model>'],
  ])('%s without what it needs is off, and says why', (value, problem) => {
    settings({ AI_GUEST_MODEL: value });
    expect(answers('guest')).toBe(`off: ${problem}`);
    expect(aiOverview().guest).toMatchObject({ problem });
  });

  it('Settings names the model of planning questions, and says when nobody can answer them', () => {
    settings({ OPENAI_API_KEY: 'o-key', AI_SIMPLE_MODEL: 'openai:gpt-6-luna', AI_COMPLEX_MODEL: 'openrouter:z-ai/glm-5.3' });
    expect(all()).toEqual(['openai gpt-6-luna @ https://api.openai.com/v1 with o-key', 'off: OPENROUTER_API_KEY is missing', 'openai gpt-6-luna @ https://api.openai.com/v1 with o-key']);
    expect(aiOverview()).toMatchObject({ guest: { problem: null }, planning: { model: 'z-ai/glm-5.3', provider: 'OpenRouter', problem: 'OPENROUTER_API_KEY is missing' }, staff: { problem: null }, fastReplies: true });
  });

  it('never hands out a key', () => {
    settings({ ...KEYS, AI_API_KEY: 'old-key' });
    expect(JSON.stringify(aiOverview())).not.toMatch(/-key/);
  });
});

describe('the older key', () => {
  it.each([
    ['no address', '', 'openrouter openai/gpt-6-luna @ https://openrouter.ai/api/v1 with old-key'],
    ["OpenRouter's address", 'https://openrouter.ai/api/v1', 'openrouter openai/gpt-6-luna @ https://openrouter.ai/api/v1 with old-key'],
    ["OpenAI's address in Europe", 'https://eu.api.openai.com/v1', 'openai openai/gpt-6-luna @ https://eu.api.openai.com/v1 with old-key'],
    ['any other service', 'https://ai.example.test/v1', 'other openai/gpt-6-luna @ https://ai.example.test/v1 with old-key'],
    ['a name that only looks like it', 'https://notapi.openai.com.example.test/v1', 'other openai/gpt-6-luna @ https://notapi.openai.com.example.test/v1 with old-key'],
    ['not an address', 'nowhere', 'other openai/gpt-6-luna @ nowhere with old-key'],
  ])('%s: belongs to the provider of its address', (_label, address, answer) => {
    settings({ AI_API_KEY: 'old-key', AI_API_BASE_URL: address });
    expect(answers('guest')).toBe(answer);
  });

  it('of another service: its models may be named `name:tag`, and Sol keeps the API it needs', () => {
    settings({ AI_API_KEY: 'old-key', AI_API_BASE_URL: 'https://ai.example.test/v1', AI_GUEST_MODEL: 'llama:70b', AI_STAFF_MODEL: 'gpt-6.2-sol' });
    expect([answers('guest'), answers('staff')]).toEqual(['other llama:70b @ https://ai.example.test/v1 with old-key', 'other gpt-6.2-sol @ https://ai.example.test/v1 with old-key']);
    expect([aiModel('guest').connection?.kind, aiModel('staff').connection?.kind]).toEqual(['chat', 'responses']);
  });

  it('serves its provider also when a use names it, until that one has its own key', () => {
    settings({ AI_API_KEY: 'old-key', AI_API_BASE_URL: 'https://eu.api.openai.com/v1', AI_GUEST_MODEL: 'openai:gpt-6-luna', AI_STAFF_MODEL: 'openrouter:z-ai/glm-5.3' });
    expect([answers('guest'), answers('staff')]).toEqual(['openai gpt-6-luna @ https://eu.api.openai.com/v1 with old-key', 'off: OPENROUTER_API_KEY is missing']);
    vi.stubEnv('OPENAI_API_KEY', 'o-key');
    expect(answers('guest')).toBe('openai gpt-6-luna @ https://api.openai.com/v1 with o-key');
    // The new key's address is its own setting: the older one goes with the older key.
    vi.stubEnv('OPENAI_BASE_URL', 'https://eu.api.openai.com/v1');
    expect(answers('guest')).toBe('openai gpt-6-luna @ https://eu.api.openai.com/v1 with o-key');
  });

  it('is never taken for a Claude key', () => {
    settings({ AI_API_KEY: 'old-key', AI_API_BASE_URL: 'https://api.anthropic.com', AI_GUEST_MODEL: 'claude-haiku-5-5' });
    expect(answers('guest')).toBe('off: ANTHROPIC_API_KEY is missing');
  });

  it('AI_COMPLEX_MODEL takes only the guest’s planning questions, and only while guest chat names no model', () => {
    settings({ AI_API_KEY: 'old-key', AI_SIMPLE_MODEL: 'z-ai/glm-5.3-flash', AI_COMPLEX_MODEL: 'openai/gpt-6.2-sol' });
    expect(all().map(answer => answer.split(' ')[1])).toEqual(['z-ai/glm-5.3-flash', 'openai/gpt-6.2-sol', 'z-ai/glm-5.3-flash']);
    vi.stubEnv('AI_GUEST_MODEL', 'gpt-6-luna');
    expect(all().map(answer => answer.split(' ')[1])).toEqual(['gpt-6-luna', 'gpt-6-luna', 'z-ai/glm-5.3-flash']);
  });
});
