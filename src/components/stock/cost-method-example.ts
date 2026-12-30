import type { CostMethod } from "convex/shared/commerce/stockCost";

/** Units in each delivery of the picture, and how many it sells. */
export const EACH = 5;
export const SOLD = 3;

/** What selling 3 of two deliveries of 5 costs under each method, and what the 7 left are worth, in satang. */
export function methodResult(method: CostMethod, [older, newer]: readonly [number, number]) {
  const whole = EACH * (older + newer);
  const average = method === "average" ? Math.round((older + newer) / 2) : null;
  const used = method === "average" ? Math.round(whole * SOLD / (EACH * 2)) : SOLD * older;
  return { used, left: whole - used, average };
}
