import type { LlmCallTrace } from './llm';

/** US dollars for a million tokens: input, input read from the cache, input written to the cache, output (reasoning included). */
type Price = { input: number; cached: number; written: number; output: number };

/**
 * List prices, looked up on 2026-12-27 at platform.claude.com and developers.openai.com. The only place they are kept.
 * Prompts here stay far below the sizes with a higher price (100K tokens on Haiku, 272K on the OpenAI models).
 */
const PRICES: Record<string, Price> = {
  'claude-opus-5-6': { input: 4, cached: 0.2, written: 5, output: 20 },
  'claude-sonnet-5-6': { input: 2, cached: 0.1, written: 2.5, output: 10 },
  'claude-haiku-5-5': { input: 0.1, cached: 0.01, written: 0.125, output: 0.5 },
  'gpt-6.3-astra': { input: 8, cached: 0.4, written: 10, output: 40 },
  'gpt-6.1-terra': { input: 1, cached: 0.05, written: 1.25, output: 5 },
  'gpt-6-luna': { input: 0.1, cached: 0.01, written: 0.125, output: 0.5 },
  'gpt-6.1-sol': { input: 2, cached: 0.1, written: 2.5, output: 10 },
  'gpt-6.2-sol': { input: 2, cached: 0.1, written: 2.5, output: 10 },
};

/** A dated name (`gpt-6-luna-2026-11-01`) has the price of its model; another name (`gpt-6-luna-pro`) does not. */
const priceOf = (model: string): Price | undefined => PRICES[model.replace(/^[^/]+\//, '').replace(/-\d{4}-?\d{2}-?\d{2}$/, '')];

/** What one call cost in US dollars: the provider's own figure when it sends one, else the list price; undefined when neither is known. */
export function callCost({ model, serviceTier, usage }: LlmCallTrace): number | undefined {
  if (!usage) return undefined;
  if (typeof usage.cost === 'number') return usage.cost;
  const price = priceOf(model);
  if (!price) return undefined;
  const cached = usage.prompt_tokens_details?.cached_tokens ?? 0, written = usage.prompt_tokens_details?.cache_write_tokens ?? 0;
  const fresh = Math.max(0, (usage.prompt_tokens ?? 0) - cached - written);
  const dollars = (fresh * price.input + cached * price.cached + written * price.written + (usage.completion_tokens ?? 0) * price.output) / 1_000_000;
  // OpenAI bills its fast tier double, and calls it by either name.
  return serviceTier === 'fast' || serviceTier === 'priority' ? dollars * 2 : dollars;
}

export type AiSpend = { tokensIn: number; cached: number; tokensOut: number; cost: number | null };

/** The calls of one turn added up. `cost` is null when an answer has no known price; a call that got no answer counts as free. */
export function spendOf(calls: readonly LlmCallTrace[]): AiSpend {
  const total: AiSpend = { tokensIn: 0, cached: 0, tokensOut: 0, cost: 0 };
  for (const call of calls) {
    total.tokensIn += call.usage?.prompt_tokens ?? 0;
    total.cached += call.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    total.tokensOut += call.usage?.completion_tokens ?? 0;
    const cost = call.finishReason?.startsWith('failed:') ? 0 : callCost(call);
    total.cost = total.cost === null || cost === undefined ? null : total.cost + cost;
  }
  return total;
}

/** One call for the evals: its time (`firstWordMs` null when it was not streamed, or had no words), how it ended, and what it cost. */
export const callRow = (call: LlmCallTrace) => ({ ms: call.latencyMs, firstWordMs: call.firstWordMs ?? null, stop: call.finishReason ?? 'unknown', ...spendOf([call]) });
