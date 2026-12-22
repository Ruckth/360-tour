import type { Id } from "convex/_generated/dataModel";
import type { CountReason } from "convex/shared/commerce/stockCount";
import { nettingItems, reasonsFor, type CountReviewLine } from "./count-review";
import { parseStockError } from "./stock-format";

type LineId = Id<"stockCountLines">;
export type ReasonEntry = { lineId: LineId; reasonCode: CountReason; note?: string; expectedRevision: number };
export type ReasonScope = "all" | "short" | "over";
/** One row of the panel: the lines a reason goes to, and the reasons all of them can take. */
export type ReasonGroup = { scope: ReasonScope; count: number; reasons: readonly CountReason[] };

/** What setCountReasons takes in one call. */
export const REASON_BATCH = 50;
/** Refusals about one line. Anything else is about the round or the person, so no other line would go in either. */
const LINE_REFUSALS = new Set(["STALE_COUNT", "COUNT_LINE_UNCHANGED", "COUNT_REASON_INVALID", "COUNT_LINE_NOT_FOUND"]);

const isShort = (line: CountReviewLine) => (line.diff ?? 0) < 0;
export const inScope = (scope: ReasonScope) => (line: CountReviewLine) => scope === "all" || (scope === "short") === isShort(line);

/**
 * The rows of reasons to offer for `short` lines counted short and `over` counted over. Lines of one direction share
 * one row. With both, the reasons that fit every line come first, then each direction's own, so each reason shows once
 * and says how many lines it goes to.
 */
export function reasonGroupsFor(short: number, over: number): ReasonGroup[] {
  if (!short && !over) return [];
  const forShort = reasonsFor(-1);
  const forOver = reasonsFor(1);
  if (!short || !over) return [{ scope: short ? "short" : "over", count: short + over, reasons: short ? forShort : forOver }];
  return [
    { scope: "all", count: short + over, reasons: forShort.filter((reason) => forOver.includes(reason)) },
    { scope: "short", count: short, reasons: forShort.filter((reason) => !forOver.includes(reason)) },
    { scope: "over", count: over, reasons: forOver.filter((reason) => !forShort.includes(reason)) },
  ];
}

export function reasonGroups(lines: readonly CountReviewLine[]) {
  const short = lines.filter(isShort).length;
  return reasonGroupsFor(short, lines.length - short);
}

/**
 * Changed lines still without a reason. Lot lines whose item total didn't change need none and are left alone; if only
 * those are left while the server still asks for reasons (it checks a few items), they count too.
 */
export function linesWithoutReason(lines: readonly CountReviewLine[], complete: boolean) {
  const open = lines.filter((line) => !line.reasonCode);
  const netting = nettingItems(lines, complete);
  const needed = open.filter((line) => !netting.has(line.variantId));
  return needed.length ? needed : open;
}

export const reasonEntries = (lines: readonly CountReviewLine[], reasonCode: CountReason, note?: string): ReasonEntry[] =>
  lines.map((line) => ({ lineId: line._id, reasonCode, ...(note ? { note } : {}), expectedRevision: line.revision }));

export type ReasonsSaved = {
  saved: LineId[];
  /** Lines that changed since they were shown: left as they are, for the lead to look at again. */
  refused: LineId[];
  /** What stopped the rest, if anything did. */
  error?: unknown;
};

/**
 * Sends the reasons 50 at a time. The server takes a call whole or not at all, so when one line of a call changed
 * meanwhile, the call is halved until only that line is left out: the others still get their reason.
 */
export async function saveReasons(entries: readonly ReasonEntry[], send: (entries: ReasonEntry[]) => Promise<unknown>): Promise<ReasonsSaved> {
  const result: ReasonsSaved = { saved: [], refused: [] };
  const queue: ReasonEntry[][] = [];
  for (let from = 0; from < entries.length; from += REASON_BATCH) queue.push(entries.slice(from, from + REASON_BATCH));
  while (queue.length) {
    const batch = queue.shift()!;
    try {
      await send(batch);
      result.saved.push(...batch.map((entry) => entry.lineId));
    } catch (error) {
      if (!LINE_REFUSALS.has(parseStockError(error, "").payload?.code ?? "")) return { ...result, error };
      const half = Math.ceil(batch.length / 2);
      if (batch.length === 1) result.refused.push(batch[0].lineId);
      else queue.unshift(batch.slice(0, half), batch.slice(half));
    }
  }
  return result;
}
