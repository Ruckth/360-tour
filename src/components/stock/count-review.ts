import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import type { CountHeader } from "./count-display";

/** The review header (leads and the owner, once a round is sent): units summary, blockers, approver, posting. */
export type CountReview = FunctionReturnType<typeof api.commerce.stockCount.countReview>;
/** A changed line with its system numbers, for leads only. */
export type CountReviewLine = FunctionReturnType<typeof api.commerce.stockCount.countReviewLines>["page"][number];
export type CountSaleRow = FunctionReturnType<typeof api.commerce.stockCount.countSalesWindow>["page"][number];

/**
 * Which page a round opens on:
 * - `sheet`: the count sheet (counting, a recount for counters, new stock still to count in review);
 * - `review`: a lead or the owner reviewing, approving or watching it post;
 * - `waiting`: a counter after sending, with their own counts and no system numbers;
 * - `history`: posted or cancelled, for anyone with a stock role.
 */
export type CountPage = "sheet" | "review" | "waiting" | "history";

export function countPageFor(header: CountHeader): CountPage {
  const { state, permissions } = header;
  if (state === "posted" || state === "cancelled") return "history";
  if ((state === "review" || state === "recount" || state === "posting") && permissions.canLead) return "review";
  if (state === "posting" || (state === "review" && !permissions.canCount)) return "waiting";
  return "sheet";
}

/** Reasons the server takes for a line counted short, or over (setCountReasons). Other needs a note. */
export const SHORT_REASONS = ["damaged", "unrecorded_use", "expired", "entry_error", "other"] as const;
export const OVER_REASONS = ["found", "entry_error", "other"] as const;
export type CountReason = (typeof SHORT_REASONS)[number] | (typeof OVER_REASONS)[number];
export const COUNT_NOTE_MAX = 500;

export function reasonsFor(diff: number | undefined): readonly CountReason[] {
  return (diff ?? 0) < 0 ? SHORT_REASONS : OVER_REASONS;
}

/** Why Approve waits, first match wins; null when it can go ahead (the approver state is shown on its own). */
export type ApproveBlock =
  | { kind: "ticked" }
  | { kind: "reasons"; count: number }
  | { kind: "lotCodeTaken"; count: number }
  | { kind: "tooManyFoundLots" }
  | { kind: "approver" }
  | { kind: "closed" };

export function approveBlock(review: CountReview, ticked: number): ApproveBlock | null {
  if (review.state !== "review") return { kind: "closed" };
  if (ticked > 0) return { kind: "ticked" };
  if (review.totals.missingReasons > 0) return { kind: "reasons", count: review.totals.missingReasons };
  if (review.totals.tooManyFoundLots) return { kind: "tooManyFoundLots" };
  if (review.totals.lotCodeTaken > 0) return { kind: "lotCodeTaken", count: review.totals.lotCodeTaken };
  if (!review.permissions.canApprove) return { kind: "approver" };
  return null;
}

/** A whole-branch round with uncounted new stock can only be approved as partial (the server refuses a full approve). */
export function approvesAsPartial(review: CountReview) {
  return review.scope.kind === "branch" && !review.partial && review.totals.newStock > 0;
}

/** Posting skipped the line: no movement, its item left for a recount. A clamp or bin note posts and is not a skip. */
export function isSkippedLine(line: Pick<CountReviewLine, "postSkip" | "postedDelta">) {
  return line.postSkip !== undefined && line.postedDelta === undefined;
}

/** Skip and posting-note codes the copy names; anything else reads as a plain skip or note. */
export const SKIP_CODES = new Set(["post_failed", "lot_code_taken", "lot_already_listed", "item_missing", "tracking_changed", "not_tracked", "lot_limit"]);
export const NOTE_CODES = new Set(["lot_below_zero", "held_below_zero", "bin_not_moved"]);

/**
 * Lot lines of one item whose changes net to zero: the item total didn't change, so they need no reason. Only said
 * once every changed line has loaded (`complete`), since a line on a later page would change the sum.
 */
export function nettingItems(lines: readonly CountReviewLine[], complete: boolean) {
  const sums = new Map<string, { sum: number; lots: boolean; count: number }>();
  if (!complete) return new Set<string>();
  for (const line of lines) {
    const item = sums.get(line.variantId) ?? { sum: 0, lots: true, count: 0 };
    item.sum += line.diff ?? 0;
    item.lots &&= Boolean(line.lotId || line.foundLot);
    item.count += 1;
    sums.set(line.variantId, item);
  }
  return new Set([...sums].filter(([, item]) => item.lots && item.count > 1 && item.sum === 0).map(([variantId]) => variantId));
}
