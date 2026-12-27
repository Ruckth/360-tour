// invariant-only: plain Errors here are AI turn and tool plumbing, read by the model rather than a person. User-facing refusals use shared/refuse.
import { asksAboutCoupon, hasUnverifiedOfferClaim, mentionsCoupon, rememberDirectOffer, unverifiedCouponReply } from '../shared/chatCouponCopy';
import { hasTransactionCompletionClaim } from '../shared/completionClaim';
import { bookingStatusReply, committedReply, proposalReply, replyLocale, toolFailureReply } from '../shared/conciergeCopy';
import { carriesOutCancellation, confirmsBooking, confirmsCancellation, isCancellationRequest } from '../shared/guestIntent';
import { InvalidAiResponseError, type LlmResponse } from './llm';
import type { Lookup } from './lookups';
import { runLoop, type Finish, type LoopCall, type LoopOptions } from './loop';
import { isPlainRead, isWrite } from './tools/metadata';
import { toolError } from './tools/validation';

/** Per guest turn: answers that may run tools, tool calls (also in one answer), and one question's time. */
const GUEST_LIMITS = { rounds: 3, toolCalls: 12, callMs: 15_000 } as const;

/**
 * After an answer that sounds as if something was booked. The check reads words, so it also stops honest prices and
 * policies, most of all in Thai and Korean: the AI writes its answer once more, and the new one goes through the same checks.
 */
const WRITE_AGAIN = {
  booking_claim: `The guest did not get your last answer, because it can be read as saying that something was done. Nothing was booked, paid, changed, cancelled or refunded in this message. Write the same answer again in the same language, without saying or suggesting that. Prices and policies may stay. If a villa is taken on some dates, say that it is not available then. Next to a word for booking, payment or cancellation, leave out แล้ว, เรียบร้อย and สำเร็จ in Thai and 완료 in Korean, also when you mean a price or a condition.`,
  offer_claim: `The guest did not get your last answer, because it named a discount, saving, offer or code that no look-up in this conversation has shown. Write the same answer again in the same language without it. Prices, taxes, deposits and discounts that a look-up has shown may stay, with exactly its numbers. Do not ask for a coupon code.`,
} as const;

const succeeded = (result: string) => { const value = JSON.parse(result) as { error?: unknown; ok?: unknown }; return !value.error && value.ok !== false; };

type TurnOptions = Omit<LoopOptions, 'onModel' | 'now'> & {
  message: string;
  execute: (name: string, args: unknown, invocationKey: string) => Promise<string>;
  onTool?: (trace: { name: string; args: Record<string, unknown>; result: string }) => void | Promise<void>;
  invalidateProposal?: (name: string, invocationKey: string) => Promise<void>;
  /** The guest was asked "Cancel this booking?", so a cancel call now ends the booking instead of asking. */
  cancellationAsked?: boolean;
  /** An early draft: the turn stops at the first call that is not a plain read, so nothing is ever written. */
  readsOnly?: boolean;
  /** Read calls made before the first model request (see ./lookups). A failed one is dropped: the model then looks for itself. */
  lookups?: Lookup[];
  /** Optional metrics sink. Records each model request (ms) and each tool (name, ms, ok). */
  metrics?: {
    recordModelRequest?: (ms: number) => void;
    recordTool?: (name: string, ms: number, ok: boolean) => void;
  };
};

/** The check that kept the AI's own words from the guest. A name for the logs, which never hold the words themselves. */
type Refusal = 'cut_short' | 'booking_claim' | 'offer_claim' | 'tools_after_limit' | 'too_many_tools' | 'invalid_answer' | 'no_answer';
type TurnEnd = {
  content: string | null; failed: boolean; outcome?: 'answered' | 'awaiting_guest'; committedTool?: string;
  /** The guest got the app's own sentence instead. */
  refused?: Refusal;
  /** The guest got the AI's second answer: this check stopped its first. */
  rewritten?: Refusal;
};

/** What a preparation is about: a later success for the same target in the same round corrects an earlier failure. */
function preparationTarget(name: string, args: Record<string, unknown> | null): string {
  if (name !== 'prepare_service_booking' || !args) return name;
  const { action, item, serviceSlug, guestName } = args;
  return action === 'change' || action === 'remove'
    ? JSON.stringify([name, 'item', item])
    : JSON.stringify([name, String(serviceSlug ?? '').trim(), String(guestName ?? '').trim().toLowerCase()]);
}

/**
 * Guest chat's rules for the shared AI loop (./loop): nothing is booked or cancelled without the guest's own yes, writes run
 * alone and are never retried here, and only checked words leave. A booking, a summary and a booking list have the app's own words.
 */
export async function runConciergeTurn(options: TurnOptions): Promise<TurnEnd> {
  const { messages, message } = options;
  const allowed = new Set(options.tools.map(tool => tool.function.name));
  const prepared = new Set<string>();
  let failedTool = false;
  let committed: string | null = null;
  let committedTool: string | undefined;
  let proposal: string | null = null;
  let status: string | null = null;
  /** Set once the AI was asked to write its answer again; that happens one time in a turn. */
  let rewriting: keyof typeof WRITE_AGAIN | undefined;
  let requestCount = 0;
  /** What was read in this turn, by tool and arguments: the same question is not asked twice until something is written. */
  const reads = new Map<string, Promise<string>>();
  /** This answer's preparations that failed and were not corrected by a later call for the same target. The model explains
   * them; a later summary (e.g. a family list without one service) must not hide them. */
  const failedPreparations = new Set<string>();
  /** Whether each preparation tool's latest call in this answer succeeded and left a confirmable proposal. */
  const preparedOk = new Map<string, boolean>();
  const directOfferEvidence = { percents: new Set<number>(), savings: new Set<number>() };

  /** A model call is distinct from its operation and arguments. The event scopes this key. */
  const invocationKey = ({ asked, id }: Pick<LoopCall, 'asked' | 'id'>) => JSON.stringify([asked, id]);
  const fail = (refused: Refusal): TurnEnd => ({ content: toolFailureReply(message), failed: true, refused });
  /** The model's own words, once they passed the checks. */
  const checked = (response: LlmResponse): Finish<TurnEnd> => {
    const content = response.content ?? '';
    if (response.finishReason === 'length') return { end: fail('cut_short') };
    if (response.tool_calls?.length) return { end: fail('tools_after_limit') };
    if (hasTransactionCompletionClaim(content)) {
      if (rewriting) return { end: fail('booking_claim') };
      rewriting = 'booking_claim';
      return { again: WRITE_AGAIN.booking_claim };
    }
    const asksForCoupon = asksAboutCoupon(message);
    if (asksForCoupon || mentionsCoupon(content) || hasUnverifiedOfferClaim(message, content, directOfferEvidence)) {
      // A guest who asks about a coupon is asked for its code at once.
      if (asksForCoupon || rewriting) return { end: { content: unverifiedCouponReply(replyLocale(message)), failed: false, outcome: 'awaiting_guest', refused: 'offer_claim' } };
      rewriting = 'offer_claim';
      return { again: WRITE_AGAIN.offer_claim };
    }
    return { end: { content: response.content, failed: false, ...(rewriting ? { rewritten: rewriting } : {}) } };
  };

  /** Runs the look-ups together and hands them over as calls already answered. */
  const lookUpFirst = async (lookups: Lookup[]) => {
    const done = await Promise.all(lookups.filter(({ name }) => allowed.has(name)).map(async ({ name, args }, index) => {
      const startedAt = Date.now();
      const result = await options.execute(name, args, JSON.stringify([0, `lookup-${index + 1}`])).catch(() => null);
      const ok = result !== null && succeeded(result);
      options.metrics?.recordTool?.(name, Date.now() - startedAt, ok);
      return ok ? { name, args, result: result! } : null;
    }));
    const found = done.filter(lookup => lookup !== null);
    if (!found.length) return;
    messages.push({ role: 'assistant', content: null, tool_calls: found.map(({ name, args }, index) => ({ id: `lookup_${index + 1}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) });
    for (const [index, { name, args, result }] of found.entries()) {
      reads.set(JSON.stringify([name, args]), Promise.resolve(result));
      rememberDirectOffer(name, JSON.parse(result) as Record<string, unknown>, directOfferEvidence);
      await options.onTool?.({ name, args, result });
      messages.push({ role: 'tool', content: result, tool_call_id: `lookup_${index + 1}` });
    }
  };

  try {
    if (options.lookups?.length) await lookUpFirst(options.lookups);
    return await runLoop<TurnEnd>({
      messages, tools: options.tools, deadlineAt: options.deadlineAt, onModel: options.metrics?.recordModelRequest,
      request: (...question) => { requestCount++; return options.request(...question); },
    }, {
      limits: GUEST_LIMITS,
      closing: 'Tool budget ended. No remaining tool requests were executed. Explain verified results only; never claim an unexecuted or failed action succeeded.',
      answered(response, asked) {
        const names = response.tool_calls?.map(call => call.function.name) ?? [];
        const mayRun = names.length > 0 && asked <= GUEST_LIMITS.rounds;
        if (response.finishReason === 'length' && (asked === 1 || mayRun)) return { end: fail('cut_short') };
        if (!mayRun) {
          if (names.some(isWrite)) return { end: fail('tools_after_limit') };
          return names.length || !response.content?.trim() ? 'close' : checked(response);
        }
        if (names.length > GUEST_LIMITS.toolCalls) return { end: fail('too_many_tools') };
        if (options.readsOnly && !names.every(isPlainRead)) return { end: { content: null, failed: true } };
        return 'run';
      },
      last: checked,
      alone: name => !isPlainRead(name),
      async refuse(call, { overBudget, late }) {
        const { name } = call;
        if (overBudget) throw new Error('Tool call budget exceeded');
        if (!allowed.has(name)) throw new Error(`Unknown function: ${name}`);
        if (late) throw new Error('AI turn deadline exceeded');
        if (committed && isWrite(name)) throw new Error('A transaction already completed in this turn');
        if (name.startsWith('prepare_')) {
          prepared.add(name);
          await options.invalidateProposal?.(name, invocationKey(call));
        }
        if (name.startsWith('confirm_')) {
          if (prepared.has(name.replace('confirm_', 'prepare_'))) throw new Error('Ask the guest to confirm the summary first; confirm after they reply yes.');
          if (!confirmsBooking(message)) throw new Error('Ask the guest to explicitly confirm the current summary first.');
        }
        if (name === 'cancel_booking' && !(options.cancellationAsked ? carriesOutCancellation(message) : confirmsCancellation(message) || isCancellationRequest(message))) throw new Error('Ask the guest to confirm cancellation first.');
        return null;
      },
      execute(call) {
        const { name, args } = call;
        const run = () => options.execute(name, args, invocationKey(call));
        if (isWrite(name)) {
          reads.clear();
          return run();
        }
        const question = JSON.stringify([name, args]);
        const known = reads.get(question) ?? run();
        reads.set(question, known);
        return known;
      },
      failed: error => toolError('TOOL_REJECTED', error instanceof Error ? error.message : 'Tool failed'),
      async result({ name, args }, result, ms) {
        const payload = JSON.parse(result) as Record<string, unknown>;
        const ok = succeeded(result);
        if (ok) rememberDirectOffer(name, payload, directOfferEvidence);
        // A failed look-up may be asked again.
        else reads.delete(JSON.stringify([name, args]));
        options.metrics?.recordTool?.(name, ms, ok);
        failedTool ||= !ok;
        if (name.startsWith('prepare_')) {
          proposal = null;
          const target = preparationTarget(name, args);
          if (ok) failedPreparations.delete(target);
          else failedPreparations.add(target);
          preparedOk.set(name, ok);
        }
        proposal = proposalReply(name, payload, message) ?? proposal;
        if (!committed) {
          committed = committedReply(name, payload, message);
          if (committed) committedTool = name;
        }
        if (name === 'get_my_bookings') status = bookingStatusReply(payload, message);
        await options.onTool?.({ name, args: args ?? {}, result });
      },
      async next({ asked }) {
        // A committed transaction has an authoritative reply and needs no further model call.
        if (committed) return { end: { content: committed, failed: false, outcome: 'answered', committedTool } };
        if (failedPreparations.size) {
          // The guest reads the model's explanation, not a canonical summary, so a later yes must not confirm
          // that proposal: it waits until a fresh summary is shown.
          proposal = null;
          for (const [name, ok] of preparedOk) {
            if (ok) await options.invalidateProposal?.(name, JSON.stringify([asked, 'unresolved-failure', name]));
          }
        }
        failedPreparations.clear();
        preparedOk.clear();
        if (proposal) return { end: { content: proposal, failed: false, outcome: 'awaiting_guest' } };
        if (status && !failedTool) return { end: { content: status, failed: false, outcome: 'answered' } };
        return 'ask';
      },
    });
  } catch (error) {
    // A rejected replacement must not leave an old draft available for a later yes.
    if (error instanceof InvalidAiResponseError) {
      for (const name of error.toolNames) {
        if (!name.startsWith('prepare_') || !allowed.has(name)) continue;
        try { await options.invalidateProposal?.(name, JSON.stringify([requestCount, 'invalid-response', name])); } catch { /* Keep the original failure response. */ }
      }
    }
    return committed ? { content: committed, failed: false, outcome: 'answered', committedTool } : fail(rewriting ?? (error instanceof InvalidAiResponseError ? 'invalid_answer' : 'no_answer'));
  }
}
