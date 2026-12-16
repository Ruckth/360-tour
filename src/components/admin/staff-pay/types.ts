import type { MetricUnit } from "@/lib/staff-pay/format";

/** A level on the owner's ladder, in the customer tier card's metals. */
export type LevelView = { id: string; name: string; metal: "bronze" | "silver" | "gold" | "platinum" };

/**
 * One level-up condition and where this month stands: `money` in satang, `percent` in basis points,
 * `count` as an integer. `info` explains the metric (shown behind ⓘ).
 */
export type ConditionView = { id: string; label: string; op: "gte" | "lte"; target: number; now: number; unit: MetricUnit; info?: string };
