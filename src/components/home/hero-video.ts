/**
 * Pure decision for whether the home hero should load video at all. Kept framework-free so it
 * can be unit-tested without a DOM. The hero shows a still picture and only adds video when none
 * of the constraints below apply:
 *
 * - a narrow screen (a phone) — still picture only.
 * - prefers-reduced-motion: the guest asked for less motion.
 * - Save-Data: the guest opted into data saving.
 * - a slow effective connection (3g and below).
 *
 * When video is skipped, no video source is attached or downloaded.
 */
export type HeroVideoConditions = {
  narrow?: boolean;
  reducedMotion?: boolean;
  saveData?: boolean;
  /** navigator.connection.effectiveType, e.g. "4g", "3g", "2g", "slow-2g". */
  effectiveType?: string | null;
};

const SLOW_EFFECTIVE_TYPES = new Set(["slow-2g", "2g", "3g"]);

export function isSlowEffectiveType(effectiveType?: string | null): boolean {
  return !!effectiveType && SLOW_EFFECTIVE_TYPES.has(effectiveType);
}

export function shouldLoadHeroVideo({
  narrow = false,
  reducedMotion = false,
  saveData = false,
  effectiveType = null,
}: HeroVideoConditions = {}): boolean {
  if (narrow || reducedMotion) return false;
  if (saveData) return false;
  if (isSlowEffectiveType(effectiveType)) return false;
  return true;
}
