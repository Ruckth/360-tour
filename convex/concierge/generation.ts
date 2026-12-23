import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { type ActionCtx } from '../auth/model';
import { asksAboutCoupon, unverifiedCouponReply } from '../shared/chatCouponCopy';
import { proposalIdentity } from '../shared/chatWriteGuard';
import { serviceProposalIdentity } from '../shared/serviceChatContact';
import { handoffAccepted, type ReplyOutcome } from '../messaging/model';
import { handoffAcceptedReply, staffReplyHoursFor } from '../shared/handoffCopy';
import { propertyMediaHost } from '../shared/imageUrls';
import { isCardTool, replyCardFromTool, type ReplyCard } from '../shared/replyCards';
import type { EffectiveSettings } from '../shared/siteSettings';
import { detectReplyLocale } from "../shared/conciergeCopy";
import type { DurableTool } from '../messaging/model';
import { loadTurnContext } from './context';
import { cancellationPolicyReply, capabilityReply, checkTimeReply, getResortRealityDisclosure, getUnknownFallbackResponse, unknownHandoffReply, isCancellationPolicyQuestion, isCheckTimeQuestion, replyLocale } from '../shared/conciergeCopy';
import type { LlmCallTrace } from './llm';
import { callAI, classifyComplexity, DEFAULT_AI_API_BASE_URL, DEFAULT_AI_MODEL } from './llm';
import { addPromptChars, createTurnId, emitConciergeTurnLog, recordModelRequest, recordStage, recordTool, startTurnMetrics, type TurnMetrics } from './metrics';
import { BOOKING_TOOLS, SERVICE_BOOKING_TOOLS, TOOLS } from './tools/metadata';
import { executeTool } from './tools/dispatcher';
import { conciergeReplyOutcome } from './outcome';
import { planLookups } from './lookups';
import { buildPrompt } from './prompt';
import { addFactEvidence, factEvidenceFromResult, staffDraftFor, type FactEvidence, type StaffDraft } from './staffDraft';
import { runConciergeTurn } from './turn';
import { readEnv } from '../lib/env';

export type GenerateConciergeReplyArgs = {
  sessionId: Id<'conversations'>;
  userMessage: string;
  replyToMessageId?: Id<'messages'>;
  propertySlug?: string;
  locale?: string;
  channel?: 'web' | 'line' | 'facebook' | 'whatsapp' | 'instagram';
  siteUrl?: string;
  bookingFlow?: boolean;
  /** Correlation id for turn metrics; generated here when absent. */
  turnId?: string;
  /** Collects each tool call of this turn (used by the booking eval). */
  toolTrace?: Array<{ name: string; args: Record<string, unknown>; result: string }>;
  /** Collects this turn's timings and AI calls; started here when absent (used by the booking eval). */
  metrics?: TurnMetrics;
  durableTurn?: Pick<DurableTool, 'eventId' | 'claimToken'>;
  /**
   * P1-4: every guest line a coalesced turn answers, joined oldest first. Guards and heuristics read it instead of
   * the newest line, and single-question canned replies never cut such a turn short.
   */
  burstText?: string;
  /** Worked out while the guest was still inside the quiet window; the AI is then not asked again. */
  thought?: ConciergeThought;
};

/** An early draft gives up sooner than a turn: past this, answering normally is no slower. */
const DRAFT_DEADLINE_MS = 10_000;

async function recordUnknownFallback(
  ctx: ActionCtx,
  args: Pick<
    GenerateConciergeReplyArgs,
    "sessionId" | "userMessage" | "propertySlug" | "locale" | "replyToMessageId" | "durableTurn" | "burstText"
  >,
  session: Doc<"conversations">,
  staffReplyHours: number,
) {
  const guestText = args.burstText ?? args.userMessage;
  await ctx.runMutation(internal.concierge.knowledge.recordUnknownQuestion, {
    sessionId: args.sessionId,
    ...(args.durableTurn ? { durableTurn: args.durableTurn } : {}),
    userQuestion: guestText,
    replyToMessageId: args.replyToMessageId,
    propertySlug: args.propertySlug ?? session.propertySlug,
    pageUrl: session.currentPath,
  });

  // Promise a callback only when the handoff was recorded (not superseded, closed or archived).
  const after = await ctx.runQuery(internal.messaging.chat.getSessionInternal, { sessionId: args.sessionId });
  return {
    response: after && handoffAccepted(after) && (!args.replyToMessageId || args.replyToMessageId === after.handoffAcceptedMessageId)
      ? unknownHandoffReply(guestText, args.locale, after.handoffPromisedHours ?? staffReplyHours)
      : getUnknownFallbackResponse(guestText, args.locale),
    model: "unknown_fallback",
  };
}

async function policyReply(
  ctx: Pick<ActionCtx, 'runQuery'>,
  userMessage: string,
  siteUrl?: string,
  locale?: string,
): Promise<string | null> {
  const reality = getResortRealityDisclosure(userMessage, siteUrl);
  const capability = capabilityReply(userMessage);
  if (!reality && capability) return capability;
  if (
    !reality &&
    !isCheckTimeQuestion(userMessage) &&
    !isCancellationPolicyQuestion(userMessage)
  )
    return null;
  const settings: EffectiveSettings = await ctx.runQuery(
    internal.settings.settings.effective,
    {},
  );
  // 'live' (the owner's launch switch, W11): no demo framing and Settings facts are policy. A reality
  // question then gets the resort's own-site answer, which never claims independent verification.
  const live = settings.siteMode === "live";
  if (reality) return live ? getResortRealityDisclosure(userMessage, siteUrl, settings.businessName) : reality;
  const guestLocale = locale ?? replyLocale(userMessage);
  // A saved policy is authoritative text; let the concierge translate it when needed.
  if (
    isCancellationPolicyQuestion(userMessage) &&
    guestLocale !== (detectReplyLocale(settings.cancellationPolicy) ?? "en")
  )
    return null;
  const policy =
    checkTimeReply(userMessage, settings, guestLocale) ??
    cancellationPolicyReply(userMessage, settings);
  const defaultFields =
    settings.demoDefaultFields ??
    (settings.updatedAt === null
      ? ["checkInTime", "checkOutTime", "timezone", "cancellationPolicy"]
      : []);
  const usesDefault = isCheckTimeQuestion(userMessage)
    ? defaultFields.some((field) =>
      ["checkInTime", "checkOutTime", "timezone"].includes(field),
    )
    : defaultFields.includes("cancellationPolicy");
  if (live || !usesDefault || !policy) return policy;
  const label =
    guestLocale === "th"
      ? "ค่าเริ่มต้นสำหรับเดโม ยังไม่ใช่นโยบายที่เจ้าของยืนยัน: "
      : guestLocale === "ko"
        ? "데모 기본값이며 호스트가 확인한 정책은 아닙니다: "
        : "Demo default, not a host-confirmed policy: ";
  return label + policy;
}

/** committed is present when a booking/service/cancellation write succeeded in this turn. */
export type ConciergeReply = { response: string; model: string; outcome?: ReplyOutcome; card?: ReplyCard; committed?: { tool: string };
  /** Staff-only: approved facts frozen as this turn received them (B5). */
  evidence?: FactEvidence[];
  /** Staff-only: editable proposal for a needs_staff turn; never sent automatically (B6). */
  staffDraft?: StaffDraft };

export function withReplyOutcome(reply: ConciergeReply): ConciergeReply {
  return { ...reply, ...conciergeReplyOutcome(reply.response, reply.model), ...(reply.outcome ? { outcome: reply.outcome } : {}) };
}

/**
 * What the AI worked out for one turn, before anything about it is saved or sent. Plain JSON: an early
 * draft waits with its event until the guest has stopped typing (messaging/earlyDraft).
 */
export type ConciergeThought = {
  content: string | null;
  /** `tool_fallback` when the turn failed and `content` is the canned reply. */
  model: string;
  outcome?: 'answered' | 'awaiting_guest';
  committedTool?: string;
  card?: ReplyCard;
  evidence: FactEvidence[];
  answerPropertySlug?: string;
  staffReplyHours: number;
};

type TurnTiming = { metrics: TurnMetrics; startedAt: number };

/** One line on what the AI was given and what each call cost. Sizes, names and ids only, never guest text. */
function logContext({ draft, calls, ...turn }: {
  channel: string; draft: boolean; model: string; promptChars: number; latencyMs: number; tools: string[];
  facts: Array<{ factId: string; revision: number }>; status: string; calls: LlmCallTrace[];
}) {
  console.info(JSON.stringify({
    event: 'concierge_context', promptVersion: 3, ...turn, ...(draft ? { draft } : {}),
    calls: calls.map(call => ({
      model: call.model, serviceTier: call.serviceTier, latencyMs: call.latencyMs,
      promptTokens: call.usage?.prompt_tokens, cachedTokens: call.usage?.prompt_tokens_details?.cached_tokens,
      completionTokens: call.usage?.completion_tokens, cost: call.usage?.cost,
    })),
  }));
}

/** Loads the turn's context, looks up the clear facts and runs the AI. `draft`: reads only; null when it needs more than that. */
async function think(ctx: ActionCtx, args: GenerateConciergeReplyArgs, session: Doc<'conversations'>, { metrics, startedAt }: TurnTiming, draft: boolean): Promise<ConciergeThought | null> {
  const guestText = args.burstText ?? args.userMessage;
  const deadlineAt = startedAt + (draft ? DRAFT_DEADLINE_MS : 20_000);
  const channel = args.channel ?? session.channel;
  const isMessaging = channel !== 'web';
  // Independent of each other; no write depends on the reads.
  const contextStartedAt = Date.now();
  const [{ properties, settings, recentHistory }] = await Promise.all([loadTurnContext(ctx, args), draft ? null : touchBookingFlow(ctx, args, isMessaging)]);
  recordStage(metrics, 'context', Date.now() - contextStartedAt);
  const tools = [...TOOLS, ...(isMessaging ? BOOKING_TOOLS : SERVICE_BOOKING_TOOLS)];

  const apiMessages = buildPrompt(args, session, properties, settings, recentHistory, startedAt);
  const systemPrompt = String(apiMessages[0].content);

  // A size only — never the prompt text; keeps the turn log leak-free.
  addPromptChars(metrics, apiMessages.reduce((sum, m) => sum + (typeof m.content === 'string' ? m.content.length : 0), 0));

  const complexity = classifyComplexity(guestText);

  const apiKey = readEnv('AI_API_KEY');
  const apiBase = readEnv('AI_API_BASE_URL') || DEFAULT_AI_API_BASE_URL;
  const simpleModel = readEnv('AI_SIMPLE_MODEL')?.trim() || DEFAULT_AI_MODEL;
  const complexModel = readEnv('AI_COMPLEX_MODEL')?.trim() || simpleModel;
  const staffReplyHours = staffReplyHoursFor(properties, session.propertySlug);

  if (!apiKey) return draft ? null : { content: null, model: 'unconfigured', evidence: [], staffReplyHours };

  const selectedModel = complexity === 'simple' ? simpleModel : complexModel;
  let answerPropertySlug = args.propertySlug ?? session.propertySlug;
  const calls: LlmCallTrace[] = [];
  const toolsUsed: string[] = [];
  let card: ReplyCard | undefined;
  const factRevisions: Array<{ factId: string; revision: number }> = [];
  const frozen: FactEvidence[] = [];
  const response = await runConciergeTurn({
    message: guestText,
    messages: apiMessages,
    tools,
    deadlineAt,
    readsOnly: draft,
    cancellationAsked: [session.pendingCancellation, session.pendingServiceCancellation].some(asked => asked && startedAt - asked.createdAt < settings.bookingRules.chatQuoteValidityMinutes * 60_000),
    lookups: planLookups({ message: guestText, history: recentHistory, properties, pageSlug: args.propertySlug ?? session.propertySlug, isMessaging }),
    request: (messages, requestTools, timeoutMs) => callAI(apiBase, apiKey, selectedModel, messages, requestTools, trace => { calls.push(trace); }, { timeoutMs, fast: settings.ai.fastReplies }),
    ...(draft ? {} : { invalidateProposal: async (name: string, key: string) => { await ctx.runMutation(internal.bookings.bookings.invalidateChatProposal, { sessionId: args.sessionId, kind: name === 'prepare_booking' ? 'villa' : 'service', deadlineAt, ...(args.durableTurn ? { durableTool: { ...args.durableTurn, key, name } } : {}) }); } }),
    execute: (name, toolArgs, key) => executeTool(ctx, name, toolArgs, properties, { sessionId: args.sessionId, siteUrl: args.siteUrl, turnStartedAt: startedAt, deadlineAt, ...(args.durableTurn ? { durableTool: { ...args.durableTurn, key, name } } : {}), bookingProposal: proposalIdentity(session.pendingBookingQuote), serviceProposal: serviceProposalIdentity(session) }),
    metrics: {
      recordModelRequest: ms => recordModelRequest(metrics, ms),
      recordTool: (name, ms, ok) => recordTool(metrics, name, ms, ok)
    },
    onTool: async trace => {
      args.toolTrace?.push(trace);
      if (isCardTool(trace.name)) card = replyCardFromTool(trace, { siteUrl: args.siteUrl, locale: args.locale, mediaHost: propertyMediaHost(readEnv('R2_PUBLIC_BASE_URL')) });
      toolsUsed.push(trace.name);
      if (trace.name === 'search_business_facts') {
        const evidence = JSON.parse(trace.result) as { error?: string; facts?: Array<{ factId: string; revision: number }> };
        if (!evidence.error && typeof trace.args.propertySlug === 'string') answerPropertySlug = trace.args.propertySlug;
        factRevisions.push(...(evidence.facts ?? []).map(({ factId, revision }) => ({ factId, revision })));
        addFactEvidence(frozen, factEvidenceFromResult(trace.result));
      }
      // Only a refused cancellation says this, and a draft never cancels.
      if (!draft && trace.result.includes('Offer to connect the guest with the host.')) {
        await ctx.runMutation(internal.messaging.staffHandoff.alertStaffForHandoff, { sessionId: args.sessionId, ...(args.durableTurn ? { durableTurn: args.durableTurn } : {}), lastMessage: guestText, replyToMessageId: args.replyToMessageId })
          .catch(error => console.error('Could not queue staff handoff alert:', error));
      }
    }
  });
  logContext({
    channel, draft, model: selectedModel, promptChars: systemPrompt.length, latencyMs: Date.now() - startedAt, tools: toolsUsed, facts: factRevisions,
    status: response.failed ? 'failed' : response.content?.includes('[[UNKNOWN]]') || !response.content?.trim() ? 'missing_context' : 'answered', calls,
  });
  // A failed draft is worth one real attempt.
  if (draft && response.failed) return null;
  return {
    content: response.content, model: response.failed ? 'tool_fallback' : selectedModel,
    ...(response.outcome ? { outcome: response.outcome } : {}), ...(response.committedTool ? { committedTool: response.committedTool } : {}),
    ...(card ? { card } : {}), evidence: frozen, ...(answerPropertySlug ? { answerPropertySlug } : {}), staffReplyHours,
  };
}

async function touchBookingFlow(ctx: ActionCtx, args: GenerateConciergeReplyArgs, isMessaging: boolean) {
  if (isMessaging && args.bookingFlow) {
    await ctx.runMutation(internal.bookings.bookings.touchChatBookingFlow, { sessionId: args.sessionId, ...(args.durableTurn ? { durableTurn: args.durableTurn } : {}) });
  }
}

/** Thinks ahead while the guest may still be typing. Writes nothing and promises nothing; null means "answer it the normal way". */
export async function thinkAhead(ctx: ActionCtx, args: GenerateConciergeReplyArgs, session: Doc<'conversations'>): Promise<ConciergeThought | null> {
  const timing: TurnTiming = { metrics: startTurnMetrics(args.turnId ?? createTurnId(), args.channel ?? session.channel), startedAt: Date.now() };
  // Fixed replies need no AI, so there is nothing to prepare.
  if (!args.burstText && await policyReply(ctx, args.userMessage, args.siteUrl, args.locale)) return null;
  const thought = await think(ctx, args, session, timing, true);
  recordStage(timing.metrics, 'total', Date.now() - timing.startedAt);
  emitConciergeTurnLog({ metrics: timing.metrics, outcome: thought ? 'draft' : 'draft_dropped', model: thought?.model });
  return thought;
}

export async function generateConciergeReply(
  ctx: ActionCtx,
  args: GenerateConciergeReplyArgs,
  session: Doc<'conversations'>
): Promise<ConciergeReply> {
  const turnId = args.turnId ?? createTurnId();
  const metrics = args.metrics ?? startTurnMetrics(turnId, args.channel ?? session.channel);
  const turnStartedAt = Date.now();
  const emit = (outcome: string, model?: string) => {
    recordStage(metrics, 'total', Date.now() - turnStartedAt);
    emitConciergeTurnLog({ metrics, outcome, model });
  };

  const guardrailStartedAt = Date.now();
  const guestText = args.burstText ?? args.userMessage;
  const guardrail = args.burstText ? null : await policyReply(ctx, args.userMessage, args.siteUrl, args.locale);
  recordStage(metrics, 'guardrail', Date.now() - guardrailStartedAt);
  if (guardrail) {
    emit('guardrail', 'guardrail');
    return { response: guardrail, model: 'guardrail' };
  }
  if (args.thought) await touchBookingFlow(ctx, args, (args.channel ?? session.channel) !== 'web');
  const thought = args.thought ?? (await think(ctx, args, session, { metrics, startedAt: turnStartedAt }, false))!;
  const { model: finalModel, evidence, card } = thought;
  const failed = finalModel === 'tool_fallback';

  if (finalModel === 'unconfigured') {
    if (asksAboutCoupon(guestText)) {
      emit('fallback', 'fallback');
      return { response: unverifiedCouponReply(args.locale ?? replyLocale(guestText)), model: 'fallback', outcome: 'awaiting_guest' };
    }
    emit('unknown_fallback', 'unknown_fallback');
    return await recordUnknownFallback(ctx, args, session, thought.staffReplyHours);
  }

  const outcome = thought.outcome ?? conciergeReplyOutcome(thought.content ?? '', finalModel).outcome;
  if (!thought.content?.trim() || thought.content.includes('[[UNKNOWN]]')) {
    emit('unknown_fallback', 'unknown_fallback');
    return { ...await recordUnknownFallback(ctx, { ...args, propertySlug: thought.answerPropertySlug }, session, thought.staffReplyHours), evidence };
  }

  if (outcome === 'needs_staff') {
    const accepted = await ctx.runMutation(internal.messaging.staffHandoff.alertStaffForHandoff, {
      sessionId: args.sessionId,
      ...(args.durableTurn ? { durableTurn: args.durableTurn } : {}),
      lastMessage: guestText,
      replyToMessageId: args.replyToMessageId,
    });
    const current = accepted ? await ctx.runQuery(internal.messaging.chat.getSessionInternal, {sessionId: args.sessionId}) : null;
    const recorded = current && handoffAccepted(current) && (!args.replyToMessageId || current.handoffAcceptedMessageId === args.replyToMessageId);
    emit('handoff', finalModel);
    return {response: recorded ? handoffAcceptedReply(args.locale ?? detectReplyLocale(guestText), current.handoffPromisedHours)
      : getUnknownFallbackResponse(guestText, args.locale), model: finalModel, outcome, evidence,
      staffDraft: staffDraftFor(failed ? undefined : thought.content, guestText, args.locale ?? replyLocale(guestText))};
  }

  emit(failed ? 'tool_fallback' : args.thought ? 'ai_drafted' : 'ai', finalModel);
  return {
    response: thought.content,
    model: finalModel,
    outcome,
    evidence,
    ...(!failed && card ? { card } : {}),
    // Lets a messaging adapter that already timed out see that a write committed.
    ...(thought.committedTool ? { committed: { tool: thought.committedTool } } : {})
  };
}

export async function getGuardrailReply(ctx: Pick<ActionCtx, 'runQuery'>, args: { userMessage: string; siteUrl?: string; locale?: string }): Promise<string | null> {
  return await policyReply(ctx, args.userMessage, args.siteUrl, args.locale);
}
