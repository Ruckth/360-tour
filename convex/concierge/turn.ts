// invariant-only: plain Errors here are AI turn and tool plumbing, read by the model rather than a person. User-facing refusals use shared/refuse.
import { asksAboutCoupon, hasUnverifiedOfferClaim, mentionsCoupon, rememberDirectOffer, unverifiedCouponReply } from '../shared/chatCouponCopy';
import { bookingStatusReply, committedReply, hasTransactionCompletionClaim, proposalReply, replyLocale, toolFailureReply } from '../shared/conciergeCopy';
import { confirmsBooking, confirmsCancellation, isCancellationRequest } from '../shared/guestIntent';
import { InvalidAiResponseError, type ChatMessage, type LlmResponse, type ToolDef } from './llm';
import { toolError } from './tools/validation';

type TurnOptions = {
  message: string;
  messages: ChatMessage[];
  tools: ToolDef[];
  request: (messages: ChatMessage[], tools: ToolDef[], timeoutMs: number) => Promise<LlmResponse>;
  execute: (name: string, args: unknown, invocationKey: string) => Promise<string>;
  onTool?: (trace: { name: string; args: Record<string, unknown>; result: string }) => void | Promise<void>;
  invalidateProposal?: (name: string, invocationKey: string) => Promise<void>;
  deadlineAt: number;
  /** Optional metrics sink. Records each model request (ms) and each tool (name, ms, ok). */
  metrics?: {
    recordModelRequest?: (ms: number) => void;
    recordTool?: (name: string, ms: number, ok: boolean) => void;
  };
};

/** What a preparation is about: a later success for the same target in the same round corrects an earlier failure. */
function preparationTarget(name: string, args: unknown): string {
  if (name !== 'prepare_service_booking' || !args || typeof args !== 'object') return name;
  const { action, item, serviceSlug, guestName } = args as Record<string, unknown>;
  return action === 'change' || action === 'remove'
    ? JSON.stringify([name, 'item', item])
    : JSON.stringify([name, String(serviceSlug ?? '').trim(), String(guestName ?? '').trim().toLowerCase()]);
}

/** Bounded model/tool orchestration; writes stay sequential and are never retried here. */
export async function runConciergeTurn(options: TurnOptions): Promise<{ content: string | null; failed: boolean; outcome?: 'answered' | 'awaiting_guest'; committedTool?: string }> {
  const { messages, tools, message } = options;
  const allowed = new Set(tools.map(tool => tool.function.name));
  const prepared = new Set<string>();
  let toolCount = 0;
  let failedTool = false;
  let committed: string | null = null;
  let committedTool: string | undefined;
  let proposal: string | null = null;
  let status: string | null = null;
  let requestCount = 0;
  const reads = new Map<string, string>();
  const directOfferEvidence = { percents: new Set<number>(), savings: new Set<number>() };
  const request = async (offeredTools: ToolDef[]) => {
    const remaining = options.deadlineAt - Date.now();
    if (remaining <= 0) throw new Error('AI turn deadline exceeded');
    const startedAt = Date.now();
    requestCount++;
    try {
      return await options.request(messages, offeredTools, Math.min(remaining, 15_000));
    } finally {
      options.metrics?.recordModelRequest?.(Date.now() - startedAt);
    }
  };
  try {
    let response = await request(tools);
    if (response.finishReason === 'length') return { content: toolFailureReply(message), failed: true };
    for (let round = 0;response.tool_calls?.length && round < 3;round++) {
      if (response.finishReason === 'length') return { content: toolFailureReply(message), failed: true };
      if (response.tool_calls.length > 12) return { content: toolFailureReply(message), failed: true };
      messages.push({ role: 'assistant', content: response.content, tool_calls: response.tool_calls, ...(response.responsesOutput ? { responsesOutput: response.responsesOutput } : {}) });
      // Preparations that failed in this round and were not corrected by a later call for the same target.
      // The model explains them; a later summary (e.g. a family list without one service) must not hide them.
      const failedPreparations = new Set<string>();
      // Whether each preparation tool's latest call in this round succeeded and left a confirmable proposal.
      const preparedOk = new Map<string, boolean>();
      for (const call of response.tool_calls) {
        const name = call.function.name;
        // A model call is distinct from its operation and arguments. The event scopes this key.
        const invocationKey = JSON.stringify([requestCount, call.id]);
        let args: unknown;
        let result: string;
        const toolStartedAt = Date.now();
        try {
          if (++toolCount > 12) throw new Error('Tool call budget exceeded');
          if (!allowed.has(name)) throw new Error(`Unknown function: ${name}`);
          if (Date.now() >= options.deadlineAt) throw new Error('AI turn deadline exceeded');
          if (committed && /^(?:prepare|confirm|cancel)_/.test(name)) throw new Error('A transaction already completed in this turn');
          if (name.startsWith('prepare_')) {
            prepared.add(name);
            await options.invalidateProposal?.(name, invocationKey);
          }
          args = JSON.parse(call.function.arguments);
          if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Tool arguments must be an object');
          if (name.startsWith('confirm_')) {
            if (prepared.has(name.replace('confirm_', 'prepare_'))) throw new Error('Ask the guest to confirm the summary first; confirm after they reply yes.');
            if (!confirmsBooking(message)) throw new Error('Ask the guest to explicitly confirm the current summary first.');
          }
          if (name === 'cancel_booking' && !confirmsCancellation(message) && !isCancellationRequest(message)) throw new Error('Ask the guest to confirm cancellation first.');
          const writes = /^(?:prepare|confirm|cancel)_/.test(name);
          const key = JSON.stringify([name, args]);
          if (writes) reads.clear();
          result = !writes && reads.has(key) ? reads.get(key)! : await options.execute(name, args, invocationKey);
          if (!writes) {
            const value = JSON.parse(result);
            if (!value.error && value.ok !== false) reads.set(key, result);
          }
        } catch (error) {
          result = toolError('TOOL_REJECTED', error instanceof Error ? error.message : 'Tool failed');
        }
        const payload = JSON.parse(result) as Record<string, unknown>;
        const toolOk = !(payload.error || payload.ok === false);
        if (toolOk) rememberDirectOffer(name, payload, directOfferEvidence);
        options.metrics?.recordTool?.(name, Date.now() - toolStartedAt, toolOk);
        failedTool ||= !toolOk;
        if (name.startsWith('prepare_')) {
          proposal = null;
          const target = preparationTarget(name, args);
          if (toolOk) failedPreparations.delete(target);
          else failedPreparations.add(target);
          preparedOk.set(name, toolOk);
        }
        proposal = proposalReply(name, payload, message) ?? proposal;
        if (!committed) {
          committed = committedReply(name, payload, message);
          if (committed) committedTool = name;
        }
        if (name === 'get_my_bookings') status = bookingStatusReply(payload, message);
        await options.onTool?.({ name, args: args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {}, result });
        messages.push({ role: 'tool', content: result, tool_call_id: call.id });
      }
      // A committed transaction has an authoritative reply and needs no further model call.
      if (committed) return { content: committed, failed: false, outcome: 'answered', committedTool };
      if (failedPreparations.size) {
        // The guest reads the model's explanation, not a canonical summary, so a later yes must not confirm
        // that proposal: it waits until a fresh summary is shown.
        proposal = null;
        for (const [name, ok] of preparedOk) {
          if (ok) await options.invalidateProposal?.(name, JSON.stringify([requestCount, 'unresolved-failure', name]));
        }
      }
      if (proposal) return { content: proposal, failed: false, outcome: 'awaiting_guest' };
      if (status && !failedTool) return { content: status, failed: false, outcome: 'answered' };
      response = await request(tools);
    }
    if (response.tool_calls?.some(call => /^(?:prepare|confirm|cancel)_/.test(call.function.name))) return { content: toolFailureReply(message), failed: true };
    if (response.tool_calls?.length || !response.content?.trim()) {
      messages.push({ role: 'system', content: 'Tool budget ended. No remaining tool requests were executed. Explain verified results only; never claim an unexecuted or failed action succeeded.' });
      response = await request([]);
    }
    if (response.finishReason === 'length' || response.tool_calls?.length || hasTransactionCompletionClaim(response.content ?? '')) {
      return { content: toolFailureReply(message), failed: true };
    }
    if (asksAboutCoupon(message) || mentionsCoupon(response.content ?? '') || hasUnverifiedOfferClaim(message, response.content ?? '', directOfferEvidence)) return { content: unverifiedCouponReply(replyLocale(message)), failed: false, outcome: 'awaiting_guest' };
    return { content: response.content, failed: false };
  } catch (error) {
    // A rejected replacement must not leave an old draft available for a later yes.
    if (error instanceof InvalidAiResponseError) {
      for (const name of error.preparationTools) {
        if (!allowed.has(name)) continue;
        try { await options.invalidateProposal?.(name, JSON.stringify([requestCount, 'invalid-response', name])); } catch { /* Keep the original failure response. */ }
      }
    }
    return committed ? { content: committed, failed: false, outcome: 'answered', committedTool } : { content: toolFailureReply(message), failed: true };
  }
}
