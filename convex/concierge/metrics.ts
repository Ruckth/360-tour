

/**
 * Pure turn-metrics helpers for the concierge.
 *
 * This module is deliberately NOT a Convex function module: it exports plain functions and
 * types, has no `query`/`mutation`/`action`, touches no `ctx`, and performs no I/O beyond a
 * single structured `console.info` line when asked. It can be unit-tested directly.
 *
 * Its one safety job: a turn log carries counts, durations, model id, outcome and a turn
 * correlation id — and NEVER guest text, names, phones, emails, tokens or credentials.
 * `serializeConciergeTurnLog` strips free-text fields and scrubs any residual PII before the
 * payload is stringified, so a message containing a phone/email cannot leak into logs.
 */

export type TurnStageName =
  | "guardrail"
  | "context"
  | "model"
  | "tools"
  | "claim"
  | "generation"
  | "delivery"
  | "total";

export type ToolTiming = {
  name: string;
  ms: number;
  ok: boolean;
};

export type TurnMetrics = {
  turnId: string;
  channel?: string;
  stages: Partial<Record<TurnStageName, number>>;
  tools: ToolTiming[];
  modelRequests: number;
  /**
   * Approximate prompt size in characters. A COUNT only — never the prompt text itself.
   */
  promptChars: number;
  /** The check (./turn), by name, that kept the AI's words from the guest, or after which the AI wrote them again. */
  refused?: string;
  rewritten?: string;
};

export type ConciergeTurnLog = {
  event: "concierge_turn";
  turnId: string;
  channel?: string;
  model?: string;
  outcome: string;
  stages: Partial<Record<TurnStageName, number>>;
  tools: ToolTiming[];
  modelRequests: number;
  promptChars: number;
};

/** Generate an opaque correlation id whose digits cannot be mistaken for phone numbers in logs. */
export function createTurnId(): string {
  const random = typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  // UUID hex uses a–f; g–p encode 0–9 one-to-one, preserving all its entropy while avoiding the
  // privacy scrubber's phone-like numeric runs. The fallback is also encoded before leaving here.
  return `turn_${random.replace(/\d/g, digit => String.fromCharCode(103 + Number(digit)))}`;
}

/** Start a fresh metrics collector for one turn. */
export function startTurnMetrics(turnId: string, channel?: string): TurnMetrics {
  return {
    turnId,
    ...(channel ? { channel } : {}),
    stages: {},
    tools: [],
    modelRequests: 0,
    promptChars: 0,
  };
}

/** Record a stage duration (ms). Repeated calls for the same stage accumulate. */
export function recordStage(metrics: TurnMetrics, stage: TurnStageName, ms: number): void {
  const current = metrics.stages[stage] ?? 0;
  metrics.stages[stage] = current + Math.max(0, Math.round(ms));
}

/** Time an async step, record its duration under `stage`, and return its result. */
export async function timeStage<T>(
  metrics: TurnMetrics,
  stage: TurnStageName,
  fn: () => Promise<T>,
): Promise<T> {
  const started = Date.now();
  try {
    return await fn();
  } finally {
    recordStage(metrics, stage, Date.now() - started);
  }
}

/** Record one model request (count + its latency in ms). */
export function recordModelRequest(metrics: TurnMetrics, ms: number): void {
  metrics.modelRequests += 1;
  recordStage(metrics, "model", ms);
}

/** Record one tool call: name, duration and whether it succeeded. */
export function recordTool(metrics: TurnMetrics, name: string, ms: number, ok: boolean): void {
  metrics.tools.push({ name, ms: Math.max(0, Math.round(ms)), ok: Boolean(ok) });
  recordStage(metrics, "tools", ms);
}

/** Add to the prompt character count (a size, never the text). */
export function addPromptChars(metrics: TurnMetrics, chars: number): void {
  metrics.promptChars += Math.max(0, Math.round(chars));
}

/**
 * Characters allowed in a tool/stage/outcome name once sanitized. Anything else is dropped.
 * Tool names in this codebase are ASCII identifiers (prepare_booking, get_my_bookings…),
 * so this cannot discard a legitimate name while it DOES neutralize an injected value.
 */
const SAFE_NAME = /[^a-zA-Z0-9_./:-]/g;

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

// 7+ consecutive digits (optionally grouped by spaces/dashes/dots/parens): phone-like runs.
const PHONE_RE = /\+?\d(?:[\d\s().-]{5,}\d)/g;

/** Replaces email addresses. */
export function maskEmails(value: string): string {
  return value.replace(EMAIL_RE, "[redacted-email]");
}

/** Replaces email addresses and phone-like numbers, for logs and for guest text shown to the Ask AI model. */
export function scrubValue(value: string): string {
  return maskEmails(value).replace(PHONE_RE, "[redacted-number]");
}

function sanitizeName(value: string): string {
  return scrubValue(value).replace(SAFE_NAME, "").slice(0, 64) || "unknown";
}

/**
 * Build the structured, leak-free turn-log payload. Only counts, durations, enum-like names,
 * the model id, the outcome and the correlation id survive — never any guest-supplied text.
 */
export function serializeConciergeTurnLog(input: {
  metrics: TurnMetrics;
  outcome: string;
  model?: string;
}): ConciergeTurnLog {
  const { metrics } = input;
  return {
    event: "concierge_turn",
    turnId: sanitizeName(metrics.turnId),
    ...(metrics.channel ? { channel: sanitizeName(metrics.channel) } : {}),
    ...(input.model ? { model: sanitizeName(input.model) } : {}),
    outcome: sanitizeName(input.outcome),
    stages: metrics.stages,
    tools: metrics.tools.map((tool) => ({
      name: sanitizeName(tool.name),
      ms: Math.max(0, Math.round(tool.ms)),
      ok: Boolean(tool.ok),
    })),
    modelRequests: metrics.modelRequests,
    promptChars: Math.max(0, Math.round(metrics.promptChars)),
  };
}

/** Serialize to a single JSON string, scrubbing PII one more time as a belt-and-braces pass. */
export function conciergeTurnLogLine(input: {
  metrics: TurnMetrics;
  outcome: string;
  model?: string;
}): string {
  return scrubValue(JSON.stringify(serializeConciergeTurnLog(input)));
}

/**
 * How long the guest waited for one reply, from their (newest) line to the answer sent: waiting for more lines and
 * for the turn, working it out, and sending it. Counts and names only.
 */
export function replyTimingLogLine(input: {
  turnId: string; channel: string; model?: string; outcome?: string; draft?: string;
  arrivedAt: number; claimedAt: number; preparedAt: number; sentAt: number; attempts: number; coalesced: number;
}): string {
  const span = (from: number, to: number) => Math.max(0, Math.round(to - from));
  return scrubValue(JSON.stringify({
    event: "reply_timing", turnId: sanitizeName(input.turnId), channel: sanitizeName(input.channel),
    ...(input.model ? { model: sanitizeName(input.model) } : {}), ...(input.outcome ? { outcome: sanitizeName(input.outcome) } : {}),
    ...(input.draft ? { draft: sanitizeName(input.draft) } : {}),
    waitMs: span(input.arrivedAt, input.claimedAt), generateMs: span(input.claimedAt, input.preparedAt),
    deliverMs: span(input.preparedAt, input.sentAt), totalMs: span(input.arrivedAt, input.sentAt),
    attempts: input.attempts, coalesced: input.coalesced,
  }));
}

/** Emit exactly one structured console line for the turn. */
export function emitConciergeTurnLog(input: {
  metrics: TurnMetrics;
  outcome: string;
  model?: string;
}): void {
  console.info(conciergeTurnLogLine(input));
}
