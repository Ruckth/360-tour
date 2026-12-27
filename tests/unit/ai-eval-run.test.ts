import { describe, expect, it } from 'vitest';
import { brokenAnswers, Budget, evalEnv, parseEvalArgs, spendLine, spendOfCase, type AiCall } from '../../scripts/lib/ai-eval-run';

const call = (cost: number | null, stop = 'end_turn'): AiCall => ({ ms: 900, firstWordMs: null, stop, tokensIn: 8_000, cached: 6_000, tokensOut: 300, cost });

describe('the dollar limit of an AI eval', () => {
  it('stops while one more case like the dearest still fits, never past the limit', () => {
    const budget = new Budget(1);
    let spent = 0;
    while (!budget.stopped) { budget.add([call(0.1), call(0.2)]); spent += 0.3; }
    expect(spent).toBeCloseTo(0.9, 10);
    expect(budget.spent).toBeCloseTo(0.9, 10);
    expect(budget.stopped).toMatch(/limit of \$1/);
  });

  it('counts a question that got no answer, and a case the backend lost, as money that may be spent', () => {
    const unanswered = new Budget(1);
    unanswered.add([call(0, 'failed:timeout')]);
    unanswered.add([call(0, 'failed:timeout'), call(0, 'failed:connection')]);
    expect(unanswered.stopped).not.toBeNull();
    expect(unanswered.spent).toBe(0);
    // An answer that broke off half-way was billed too; its bill just never came.
    const cutOff = new Budget(1);
    for (let i = 0; i < 4; i++) cutOff.add([call(0, 'failed:SyntaxError')]);
    expect(cutOff.stopped).not.toBeNull();
    const lost = new Budget(1);
    for (let i = 0; i < 4; i++) lost.addUnknown();
    expect(lost.stopped).not.toBeNull();
    // A refused request is not billed.
    const refused = new Budget(1);
    for (let i = 0; i < 20; i++) refused.add([call(0, 'failed:429')]);
    expect(refused.stopped).toBeNull();
  });

  it('stops at once when a cost is not known', () => {
    const budget = new Budget(100);
    budget.add([call(0.01), call(null)]);
    expect(budget.stopped).toMatch(/no known price/);
  });
});

describe('the settings of a run', () => {
  const args = (...argv: string[]) => parseEvalArgs(argv);

  it('names a Claude model only for its own use, with its own key and address', () => {
    const claude = args('2', 'spa', '--model', 'claude-opus-5-6', '--key-file', 'k', '--base-url', 'http://127.0.0.1:1', '--max-usd', '30');
    expect(claude).toMatchObject({ positionals: ['2', 'spa'], maxUsd: 30 });
    expect(evalEnv('guest', claude, 'key-1')).toEqual({ set: { AI_GUEST_MODEL: 'claude-opus-5-6', ANTHROPIC_API_KEY: 'key-1', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' }, unset: [] });
    expect(evalEnv('staff', claude, 'key-1').set).toHaveProperty('AI_STAFF_MODEL', 'claude-opus-5-6');
  });

  it.each([
    ['anthropic:claude-opus-5-6', 'ANTHROPIC'], ['openai:gpt-6-luna', 'OPENAI'], ['openrouter:z-ai/glm-5.3-flash:free', 'OPENROUTER'],
  ])('%s gets the key and address of its own provider', (model, provider) => {
    const run = args('--model', model, '--key-file', 'k', '--base-url', 'http://127.0.0.1:1');
    for (const [suite, own] of [['guest', 'AI_GUEST_MODEL'], ['staff', 'AI_STAFF_MODEL']] as const) {
      expect(evalEnv(suite, run, 'key-1')).toEqual({ set: { [own]: model, [`${provider}_API_KEY`]: 'key-1', [`${provider}_BASE_URL`]: 'http://127.0.0.1:1' }, unset: [] });
    }
  });

  it('tests two guest models of one provider together', () => {
    const pair = args('--model', 'openai:gpt-6-luna', '--hard-model', 'openai:gpt-6.2-sol');
    expect(evalEnv('guest', pair, 'key-1')).toEqual({ set: { AI_SIMPLE_MODEL: 'openai:gpt-6-luna', AI_COMPLEX_MODEL: 'openai:gpt-6.2-sol', OPENAI_API_KEY: 'key-1' }, unset: ['AI_GUEST_MODEL'] });
    expect(() => args('--model', 'openai:gpt-6-luna', '--hard-model', 'openrouter:z-ai/glm-5.3')).toThrow('same provider');
    expect(() => args('--model', 'anthropic:claude-haiku-5-5', '--hard-model', 'anthropic:claude-opus-5-6')).toThrow('not for Claude');
    expect(() => evalEnv('guest', args('--model', 'opanai:gpt-6-luna'))).toThrow('no known provider');
  });

  it('runs a name without a provider on the older key, as it runs today', () => {
    const today = args('--model', 'gpt-6-luna', '--hard-model', 'gpt-6.2-sol', '--base-url', 'https://api.openai.com/v1');
    expect(evalEnv('guest', today, 'key-1')).toEqual({
      set: { AI_SIMPLE_MODEL: 'gpt-6-luna', AI_COMPLEX_MODEL: 'gpt-6.2-sol', AI_API_KEY: 'key-1', AI_API_BASE_URL: 'https://api.openai.com/v1' }, unset: ['AI_GUEST_MODEL'],
    });
    expect(evalEnv('staff', args('--model', 'gpt-6-luna')).set).toEqual({ AI_STAFF_MODEL: 'gpt-6-luna' });
  });

  it('leaves the backend alone without a model, and refuses what makes no sense', () => {
    expect(evalEnv('guest', args('3'))).toEqual({ set: {}, unset: [] });
    expect(args().maxUsd).toBe(5);
    expect(() => args('--key-file', 'k')).toThrow('need --model');
    expect(() => args('--model', 'claude-opus-5-6', '--hard-model', 'x')).toThrow('not for Claude');
    for (const amount of ['0', '-1', 'abc', '']) expect(() => args(`--max-usd=${amount}`)).toThrow('--max-usd');
    // One line of the settings file must stay one setting.
    expect(() => evalEnv('guest', args('--model', 'gpt-6-luna'), 'key\nSITE_URL=x')).toThrow('AI_API_KEY has characters');
    expect(() => args('--modle', 'x')).toThrow();
  });
});

describe('what a case took', () => {
  it('adds its questions, and says a cost is unknown rather than too low', () => {
    expect(spendOfCase([call(0.01), call(0.02)])).toMatchObject({ tokensIn: 16_000, cached: 12_000, tokensOut: 600, cost: 0.03, ttftMs: null });
    expect(spendOfCase([call(0.01), call(null)]).cost).toBeNull();
    // The wait for the first word: the questions before it, and its own start.
    expect(spendOfCase([call(0.01), { ...call(0.02), firstWordMs: 250 }]).ttftMs).toBe(1_150);
    expect(spendOfCase([{ ...call(0.02), firstWordMs: 250 }, call(0.01)]).ttftMs).toBeNull();
    expect(spendOfCase([]).ttftMs).toBeNull();
    expect(spendLine(spendOfCase([call(0.01), call(0.02)]))).toBe('$0.0300; 16,000 tokens in (75% cached), 600 out');
    expect(brokenAnswers(['end_turn', 'tool_use', 'stop', 'tool_calls', 'refusal:bio', 'max_tokens', 'failed:timeout'].map(stop => call(0, stop)))).toEqual(['model: refusal:bio', 'model: max_tokens', 'model: failed:timeout']);
  });
});
