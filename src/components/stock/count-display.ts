import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import type { Tone } from "@/components/admin/status-tones";
import type { CountCopy } from "./count-errors";
import { STOCK_MAX_QUANTITY, QUANTITY_MAX_CHARS } from "./stock-format";

/** One line of the count sheet as the server sends it (system numbers only on an open count). */
export type CountLine = FunctionReturnType<typeof api.commerce.stockCount.countLines>["page"][number];
export type CountHeader = FunctionReturnType<typeof api.commerce.stockCount.countSession>;
export type CountRoundRow = FunctionReturnType<typeof api.commerce.stockCount.listCounts>["page"][number];
export type CountState = CountHeader["state"];

/** Autosave waits this long after the last change. */
export const COUNT_SAVE_DELAY = 1000;
/** saveCounts takes at most 50 entries per call. */
export const COUNT_SAVE_BATCH = 50;

/** StatusBadge tones, the same family as the rest of Stock. */
export const COUNT_STATE_TONE: Record<CountState, Tone> = {
  preparing: "muted",
  counting: "info",
  review: "warning",
  recount: "warning",
  posting: "info",
  posted: "success",
  cancelled: "muted",
};

/** "Whole branch", "Items (12)", "Bin: Shop shelf A", "Category: Spa retail". */
export function countScopeText(t: CountCopy, round: Pick<CountRoundRow, "scope" | "scopeLabel">) {
  if (round.scope.kind === "items") return t("scope.items");
  if (round.scope.kind === "bin") return t("scope.binWith", { name: round.scopeLabel });
  if (round.scope.kind === "category") return t("scope.categoryWith", { name: round.scopeLabel });
  return t("scope.branch");
}

/** A round that still takes counts, or is on its way to posting. */
export function isOpenState(state: CountState) {
  return state !== "posted" && state !== "cancelled";
}

export type CountEntryProblem = "whole" | "tooLarge" | "barcode";

/**
 * What a counter typed. Empty means not counted (nothing is saved); 0 is a count. Whole units only,
 * up to the stock cap. A bad value is never saved or silently changed.
 */
export function parseCount(raw: string): { kind: "empty" } | { kind: "value"; value: number } | { kind: "invalid"; problem: CountEntryProblem } {
  const text = raw.trim();
  if (!text) return { kind: "empty" };
  if (text.length > QUANTITY_MAX_CHARS) return { kind: "invalid", problem: "barcode" };
  if (!/^\d+$/.test(text)) return { kind: "invalid", problem: "whole" };
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value > STOCK_MAX_QUANTITY) return { kind: "invalid", problem: "tooLarge" };
  return { kind: "value", value };
}

/** One row of the count sheet: an item, with one line, or with a line per lot (and found lots). */
export type CountItem = { variantId: CountLine["variantId"]; label: string; lines: CountLine[]; lots: boolean };

/** Groups the sheet's lines by item, keeping the order they arrived in. */
export function groupCountItems(lines: readonly CountLine[]): CountItem[] {
  const items = new Map<string, CountItem>();
  for (const line of lines) {
    const item = items.get(line.variantId) ?? { variantId: line.variantId, label: line.label, lines: [], lots: false };
    item.lines.push(line);
    item.lots ||= Boolean(line.lotId || line.foundLot);
    items.set(line.variantId, item);
  }
  return [...items.values()];
}

/** Expired lots first, so they get looked at; then by expiry; found lots last. */
export function orderLotsForCounting(lines: readonly CountLine[], now: number) {
  const rank = (line: CountLine) => (line.foundLot && !line.lotId ? 2 : (line.lotExpiresAt ?? Infinity) <= now ? 0 : 1);
  return [...lines].sort((a, b) => rank(a) - rank(b) || (a.lotExpiresAt ?? Infinity) - (b.lotExpiresAt ?? Infinity));
}

/** A line stock arriving after a whole-branch start added, not counted yet: "Not counted · new stock". */
export function isNewStockPending(line: CountLine) {
  return line.newStockPending === true;
}

/**
 * Whether this person can type a count on this line now: any line while counting; in a recount, the
 * lines sent back in that recount (counted yet or not); and a line new stock added after the start, never
 * sent back, while the round waits for review or a recount, until the lead approves it or sends it back
 * (it stays countable after its first save). Follows the header's canCount and the line's own canCount
 * (false on a line sent back to another counter), so a box shows only where a save would land.
 */
export function lineTakesCount(header: CountHeader, line: CountLine) {
  if (!header.permissions.canCount || line.canCount === false) return false;
  if (header.state === "counting") return true;
  if (header.state !== "review" && header.state !== "recount") return false;
  if (line.addedAfterStart && line.recountRound === 0) return true;
  return header.state === "recount" && (line.status === "recount" || (line.recountRound > 0 && line.recountRound === header.recountRound));
}

/** The header's bounded count of uncounted new-stock lines, as shown ("100+" past the bound). */
export function newStockText(count: number) {
  return count > 100 ? "100+" : String(count);
}

/**
 * The system number a count-sheet row may show: stock as it is now (`onHand`, on an open round), so a
 * sale since the start never shows as a difference. A blind round never shows one, even if a response
 * carried it: blind belongs to the count sheet, and this is the only place it reads system numbers.
 */
export function sheetSystemNumber(line: CountLine, blind: boolean): number | undefined {
  if (blind) return undefined;
  return line.onHand ?? line.systemAtCount ?? line.snapshotOnHand;
}

/**
 * A count's difference from the system: a saved count shown as saved keeps the server's (measured
 * when it was saved); a number on this phone measures against stock now. Never on a blind round.
 */
export function countDifference(line: CountLine, value: number | undefined, savedAsShown: boolean, blind: boolean) {
  if (blind || value === undefined) return undefined;
  if (savedAsShown && line.diff !== undefined) return line.diff;
  const system = sheetSystemNumber(line, blind);
  return system === undefined ? undefined : value - system;
}
