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
  durableTurn?: Pick<DurableTool, 'eventId' | 'claimToken'>;
  /**
   * P1-4: every guest line a coalesced turn answers, joined oldest first. Guards and heuristics read it instead of
   * the newest line, and single-question canned replies never cut such a turn short.
   */
  burstText?: string;
};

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

export async function generateConciergeReply(
  ctx: ActionCtx,
  args: GenerateConciergeReplyArgs,
  session: Doc<'conversations'>
): Promise<ConciergeReply> {
  const turnId = args.turnId ?? createTurnId();
  const metrics: TurnMetrics = startTurnMetrics(turnId, args.channel ?? session.channel);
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
  const deadlineAt = turnStartedAt + 20_000;
  // Independent reads, fetched together; no writes happen between them.
  const contextStartedAt = Date.now();
  const { properties, settings, recentHistory } = await loadTurnContext(ctx, args);
  recordStage(metrics, 'context', Date.now() - contextStartedAt);
  const channel = args.channel ?? session.channel;
  const isMessaging = channel !== 'web';
  const tools = [...TOOLS, ...(isMessaging ? BOOKING_TOOLS : SERVICE_BOOKING_TOOLS)];
  if (isMessaging && args.bookingFlow) {
    await ctx.runMutation(internal.bookings.bookings.touchChatBookingFlow, { sessionId: args.sessionId, ...(args.durableTurn ? { durableTurn: args.durableTurn } : {}) });
  }
  const realityDisclosure = args.burstText ? null : getResortRealityDisclosure(args.userMessage, args.siteUrl, settings.siteMode === 'live' ? settings.businessName : undefined);
  if (realityDisclosure) {
    emit('guardrail', 'guardrail');
    return { response: realityDisclosure, model: 'guardrail' };
  }

  const apiMessages = buildPrompt(args, session, properties, settings, recentHistory, turnStartedAt);
  const systemPrompt = String(apiMessages[0].content);

  // A size only — never the prompt text; keeps the turn log leak-free.
  addPromptChars(metrics, apiMessages.reduce((sum, m) => sum + (typeof m.content === 'string' ? m.content.length : 0), 0));

  const complexity = classifyComplexity(guestText);

  const apiKey = readEnv('AI_API_KEY');
  const apiBase = readEnv('AI_API_BASE_URL') || DEFAULT_AI_API_BASE_URL;
  const simpleModel = readEnv('AI_SIMPLE_MODEL')?.trim() || DEFAULT_AI_MODEL;
  const complexModel = readEnv('AI_COMPLEX_MODEL')?.trim() || simpleModel;

  if (!apiKey) {
    if (asksAboutCoupon(guestText)) {
      emit('fallback', 'fallback');
      return { response: unverifiedCouponReply(args.locale ?? replyLocale(guestText)), model: 'fallback', outcome: 'awaiting_guest' };
    }
    emit('unknown_fallback', 'unknown_fallback');
    return await recordUnknownFallback(ctx, args, session, staffReplyHoursFor(properties, session.propertySlug));
  }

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
    lookups: planLookups({ message: guestText, history: recentHistory, properties, pageSlug: args.propertySlug ?? session.propertySlug, isMessaging }),
    request: (messages, requestTools, timeoutMs) => callAI(apiBase, apiKey, selectedModel, messages, requestTools, trace => { calls.push(trace); }, { timeoutMs, fast: settings.ai.fastReplies }),
    invalidateProposal: async (name, key) => { await ctx.runMutation(internal.bookings.bookings.invalidateChatProposal, { sessionId: args.sessionId, kind: name === 'prepare_booking' ? 'villa' : 'service', deadlineAt, ...(args.durableTurn ? { durableTool: { ...args.durableTurn, key, name } } : {}) }); },
    execute: (name, toolArgs, key) => executeTool(ctx, name, toolArgs, properties, { sessionId: args.sessionId, siteUrl: args.siteUrl, turnStartedAt, deadlineAt, ...(args.durableTurn ? { durableTool: { ...args.durableTurn, key, name } } : {}), bookingProposal: proposalIdentity(session.pendingBookingQuote), serviceProposal: serviceProposalIdentity(session) }),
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
      if (trace.result.includes('Offer to connect the guest with the host.')) {
        await ctx.runMutation(internal.messaging.staffHandoff.alertStaffForHandoff, { sessionId: args.sessionId, ...(args.durableTurn ? { durableTurn: args.durableTurn } : {}), lastMessage: guestText, replyToMessageId: args.replyToMessageId })
          .catch(error => console.error('Could not queue staff handoff alert:', error));
      }
    }
  });
  console.info(
    JSON.stringify({
      event: "concierge_context",
      promptVersion: 2,
      channel,
      model: selectedModel,
      promptChars: systemPrompt.length,
      latencyMs: Date.now() - turnStartedAt,
      tools: toolsUsed,
      facts: factRevisions,
      status: response.failed
        ? "failed"
        : response.content?.includes("[[UNKNOWN]]") || !response.content?.trim()
          ? "missing_context"
          : "answered",
      calls: calls.map((call) => ({
        model: call.model,
        serviceTier: call.serviceTier,
        latencyMs: call.latencyMs,
        promptTokens: call.usage?.prompt_tokens,
        completionTokens: call.usage?.completion_tokens,
        cost: call.usage?.cost,
      })),
    }),
  );
  const finalModel = response.failed ? 'tool_fallback' : selectedModel;
  const outcome = response.outcome ?? conciergeReplyOutcome(response.content ?? '', finalModel).outcome;
  if (!response.content?.trim() || response.content.includes('[[UNKNOWN]]')) {
    emit('unknown_fallback', 'unknown_fallback');
    return { ...await recordUnknownFallback(ctx, { ...args, propertySlug: answerPropertySlug }, session, staffReplyHoursFor(properties, session.propertySlug)), evidence: frozen };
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
      : getUnknownFallbackResponse(guestText, args.locale), model: finalModel, outcome, evidence: frozen,
      staffDraft: staffDraftFor(response.failed ? undefined : response.content, guestText, args.locale ?? replyLocale(guestText))};
  }

  emit(response.failed ? 'tool_fallback' : 'ai', finalModel);
  return {
    response: response.content,
    model: finalModel,
    outcome,
    evidence: frozen,
    ...(!response.failed && card ? { card } : {}),
    // Lets a messaging adapter that already timed out see that a write committed.
    ...(response.committedTool ? { committed: { tool: response.committedTool } } : {})
  };
}

export async function getGuardrailReply(ctx: Pick<ActionCtx, 'runQuery'>, args: { userMessage: string; siteUrl?: string; locale?: string }): Promise<string | null> {
  return await policyReply(ctx, args.userMessage, args.siteUrl, args.locale);
}
