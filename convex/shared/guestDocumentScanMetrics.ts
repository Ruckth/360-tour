import { v, type Infer } from "convex/values";

export const scanDeviceValidator = v.union(v.literal("touch"), v.literal("pointer"));
export const scanOutcomeValidator = v.union(v.literal("applied"), v.literal("unreadable"), v.literal("timeout"), v.literal("cancelled"), v.literal("retaken"));
export const scanLatencyValidator = v.union(v.literal("under3s"), v.literal("under10s"), v.literal("atLeast10s"));
export const scanFallbackValidator = v.union(v.literal("cameraUnavailable"), v.literal("unreadable"), v.literal("timeout"), v.literal("other"));
export const scanCorrectionValidator = v.union(v.literal("legalName"), v.literal("documentNumber"), v.literal("nationality"), v.literal("dateOfBirth"));

export const scanEventValidator = v.union(
  v.object({
    type: v.literal("attempt"),
    outcome: scanOutcomeValidator,
    latency: scanLatencyValidator,
    corrections: v.array(scanCorrectionValidator),
  }),
  v.object({ type: v.literal("manualFallback"), reason: scanFallbackValidator }),
);

export type ScanEvent = Infer<typeof scanEventValidator>;
export type ScanDevice = Infer<typeof scanDeviceValidator>;
export type ScanOutcome = Infer<typeof scanOutcomeValidator>;
export type ScanCorrection = Infer<typeof scanCorrectionValidator>;
export type ScanFallback = Infer<typeof scanFallbackValidator>;

export const scanCountsValidator = v.object({
  attempts: v.number(),
  applied: v.number(),
  unreadable: v.number(),
  timeout: v.number(),
  cancelled: v.number(),
  retaken: v.number(),
  manualFallbacks: v.number(),
  latency: v.object({ under3s: v.number(), under10s: v.number(), atLeast10s: v.number() }),
  fallbackReasons: v.object({ cameraUnavailable: v.number(), unreadable: v.number(), timeout: v.number(), other: v.number() }),
  corrections: v.object({ legalName: v.number(), documentNumber: v.number(), nationality: v.number(), dateOfBirth: v.number() }),
});

type ScanCounts = Infer<typeof scanCountsValidator>;
const MAX_DAILY_EVENTS = 100_000;

export function accumulateScanEvent(counts: ScanCounts | undefined, event: ScanEvent): ScanCounts {
  const next: ScanCounts = counts ?? {
    attempts: 0, applied: 0, unreadable: 0, timeout: 0, cancelled: 0, retaken: 0, manualFallbacks: 0,
    latency: { under3s: 0, under10s: 0, atLeast10s: 0 },
    fallbackReasons: { cameraUnavailable: 0, unreadable: 0, timeout: 0, other: 0 },
    corrections: { legalName: 0, documentNumber: 0, nationality: 0, dateOfBirth: 0 },
  };
  if (event.type === "manualFallback") {
    if (next.manualFallbacks >= MAX_DAILY_EVENTS) return next;
    return {
      ...next,
      manualFallbacks: next.manualFallbacks + 1,
      fallbackReasons: { ...next.fallbackReasons, [event.reason]: next.fallbackReasons[event.reason] + 1 },
    };
  }
  if (next.attempts >= MAX_DAILY_EVENTS) return next;
  const corrections = { ...next.corrections };
  for (const field of event.corrections) corrections[field]++;
  return {
    ...next,
    attempts: next.attempts + 1,
    [event.outcome]: next[event.outcome] + 1,
    latency: { ...next.latency, [event.latency]: next.latency[event.latency] + 1 },
    corrections,
  };
}

export function scanLatencyBucket(elapsedMs: number): Infer<typeof scanLatencyValidator> {
  return elapsedMs < 3000 ? "under3s" : elapsedMs < 10000 ? "under10s" : "atLeast10s";
}
