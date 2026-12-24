import type { ConvexReactClient } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { createOperationKey, parseStockError } from "./stock-format";

/** What posted: the operation `commerce/stock:postOperation` returned, or the movement itself where there is no operation. */
export type PostedStockTarget = { operationId: Id<"stockOperations"> } | { movementId: Id<"stockMovements"> };

export type StockUndoOutcome =
  | { status: "undone" }
  /** The reversal would take stock (or its lot) below zero. Nothing was posted: open the correction form. */
  | { status: "needsCorrection"; movementId: Id<"stockMovements"> }
  /** Someone reversed all or part of it since. Nothing was posted. */
  | { status: "alreadyCorrected" }
  /** Not an adjustment or write-off of one line. Nothing was posted. */
  | { status: "notUndoable" };

type Correction = FunctionArgs<typeof api.commerce.stock.postCorrection>;

/**
 * Movements an Undo may reverse. Not `opening`: its item keeps a balance row after the correction, so opening stock
 * can never be entered again. Not `return`: the guest's return would stand without its stock.
 */
export const canUndoStockKind = (kind: string) => kind === "adjust" || kind === "write_off";

/** Kept with the correction, in the log's own language, like the correction form's suggested reasons. */
const REASON = "Undone right after posting";
/** The code every correction without its own gets, so Losses adds an undo to the same "Undone" row and the net is zero. */
const REASON_CODE = "correction";

const refusalCode = (cause: unknown) => parseStockError(cause, "").payload?.code;

/**
 * Undo for one posted movement, through the correction path. The returned function may be called again after a
 * failure, and while it runs or once it is done it never posts a second time: every attempt carries one operation key.
 */
export function createStockUndo(client: Pick<ConvexReactClient, "query" | "mutation">, branchId: Id<"branches">, target: PostedStockTarget) {
  const operationKey = createOperationKey("stock-undo");
  /** A correction sent without an answer. It may have posted, so it is sent again exactly as it was. */
  let unanswered: Correction | null = null;
  let running: Promise<StockUndoOutcome> | null = null;

  async function post(correction: Correction): Promise<StockUndoOutcome> {
    unanswered = correction;
    try {
      const { operationId } = await client.mutation(api.commerce.stock.postCorrection, correction);
      return operationId ? { status: "undone" } : { status: "needsCorrection", movementId: correction.movementId };
    } catch (cause) {
      const code = refusalCode(cause);
      // A refusal rolled back, so nothing posted; without one the answer is unknown.
      if (code) unanswered = null;
      if (code === "STOCK_CORRECTION_LIMIT") return { status: "alreadyCorrected" };
      if (code === "INSUFFICIENT_STOCK") return { status: "needsCorrection", movementId: correction.movementId };
      throw cause;
    }
  }

  /** The reversal as stock stands now, or why there is none to post. */
  async function review(): Promise<{ status: "ready"; correction: Correction } | Exclude<StockUndoOutcome, { status: "undone" }>> {
    let movementId: Id<"stockMovements">;
    if ("operationId" in target) {
      const { lines } = await client.query(api.commerce.stock.getOperation, { branchId, operationId: target.operationId });
      if (lines.length !== 1) return { status: "notUndoable" };
      movementId = lines[0].movementId;
    } else movementId = target.movementId;
    const movement = await client.query(api.commerce.stock.getMovement, { branchId, movementId });
    if (!canUndoStockKind(movement.kind) || movement.delta === 0) return { status: "notUndoable" };
    const quantity = Math.abs(movement.delta);
    if (movement.reversibleQuantity !== quantity) return { status: "alreadyCorrected" };
    try {
      const preview = await client.query(api.commerce.stock.previewCorrection, { branchId, movementId, quantity });
      // Posting this without confirming a negative balance would open a problem report.
      if (preview.requiresReconciliation) return { status: "needsCorrection", movementId };
      return { status: "ready", correction: {
        branchId, movementId, quantity, operationKey, expectedRevision: preview.line.revision, reason: REASON, reasonCode: REASON_CODE,
      } };
    } catch (cause) {
      if (refusalCode(cause) === "STOCK_CORRECTION_LIMIT") return { status: "alreadyCorrected" };
      throw cause;
    }
  }

  async function attempt(): Promise<StockUndoOutcome> {
    if (unanswered) {
      try {
        return await post(unanswered);
      } catch (cause) {
        // Stale means the earlier send never posted: review it afresh.
        if (refusalCode(cause) !== "STALE_STOCK_BALANCE") throw cause;
      }
    }
    for (let refreshed = false; ; refreshed = true) {
      const reviewed = await review();
      if (reviewed.status !== "ready") return reviewed;
      try {
        return await post(reviewed.correction);
      } catch (cause) {
        if (refreshed || refusalCode(cause) !== "STALE_STOCK_BALANCE") throw cause;
      }
    }
  }

  return () => {
    // A second tap gets the first one's answer; only a failure clears the way for another try.
    running ??= attempt().catch((cause) => {
      running = null;
      throw cause;
    });
    return running;
  };
}
