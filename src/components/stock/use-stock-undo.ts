import { useConvex } from "convex/react";
import type { Id } from "convex/_generated/dataModel";
import { useTranslations } from "use-intl";
import type { ToastAction } from "@/components/ui/toast";
import { parseStockError } from "./stock-format";
import { canUndoStockKind, createStockUndo } from "./stock-undo";

/**
 * A toast action whose button stays for failures worth another tap and goes after a final answer: `run` throws
 * `final(words)` for those. The toast reads `retryOnError` as it renders the error.
 */
function retryableAction(label: string, run: (final: (words: string) => Error) => Promise<void>): ToastAction {
  let over = false;
  const final = (words: string) => {
    over = true;
    return new Error(words);
  };
  return { label, get retryOnError() { return !over; }, run: () => run(final) };
}

/** What a sheet knows once stock posted. `kind` is what it posted ("adjust", "write_off", …). */
export type PostedStock = { branchId: Id<"branches">; kind: string } & (
  | { operationId: Id<"stockOperations">; lineCount: number }
  /** For a post without an operation, such as a write-off from one lot. */
  | { movementIds: readonly Id<"stockMovements">[] }
);

/**
 * Undo for stock that was just posted, as a toast action: `toast.show(message, undoStock({ … }))`. Undefined, so the
 * toast has no button, unless the person leads stock here (`lead`) and one adjustment or write-off posted. Each
 * movement is corrected in its own transaction, so several lines could end half undone: those get no Undo.
 *
 * `onNeedsCorrection` opens the correction form for the movement: undoing it would take stock below zero.
 */
export function useStockUndo({ lead, onNeedsCorrection }: { lead: boolean; onNeedsCorrection: (movementId: Id<"stockMovements">) => void }) {
  const convex = useConvex();
  const t = useTranslations("Commerce.stock.undo");
  return (posted: PostedStock): ToastAction | undefined => {
    const single = "operationId" in posted ? posted.lineCount === 1 : posted.movementIds.length === 1;
    if (!lead || !single || !canUndoStockKind(posted.kind)) return undefined;
    const undo = createStockUndo(convex, posted.branchId,
      "operationId" in posted ? { operationId: posted.operationId } : { movementId: posted.movementIds[0] });
    return retryableAction(t("action"), async (final) => {
      const outcome = await undo().catch((cause: unknown) => {
        const { message, payload } = parseStockError(cause, t("failed"));
        if (payload?.code === "STOCK_FORBIDDEN") throw final(t("notAllowed"));
        throw new Error(payload?.code === "STALE_STOCK_BALANCE" ? t("changed") : message);
      });
      if (outcome.status === "needsCorrection") onNeedsCorrection(outcome.movementId);
      else if (outcome.status !== "undone") throw final(t(outcome.status));
    });
  };
}

/** Refusals that mean someone changed the record after the save being undone. */
const CHANGED_SINCE = new Set(["STALE_STOCK_PRODUCT", "STALE_REORDER_POINT"]);

/**
 * Undo for a change that posts no stock (an archived product, a reorder point). `restore` puts the old value back and
 * must send the revision the person's own save left (`expectedRevision` + 1): the server then refuses if anyone
 * changed it since, and the toast says so.
 *
 * `alreadyRestored`, asked after such a refusal, says whether the old value is back anyway (an earlier tap got through
 * without an answer); then the undo is done.
 */
export function useChangeUndo() {
  const t = useTranslations("Commerce.stock.undo");
  return (restore: () => Promise<unknown>, alreadyRestored?: () => boolean | Promise<boolean>): ToastAction =>
    retryableAction(t("action"), async (final) => {
      try {
        await restore();
      } catch (cause) {
        const { message, payload } = parseStockError(cause, t("failed"));
        if (payload?.code === "STOCK_FORBIDDEN") throw final(t("notAllowed"));
        if (!payload?.code || !CHANGED_SINCE.has(payload.code)) throw new Error(message);
        // A check that fails leaves the answer unknown, so the button stays.
        const back = await Promise.resolve(alreadyRestored?.()).catch(() => { throw new Error(t("failed")); });
        if (!back) throw final(t("changedSince"));
      }
    });
}

/**
 * Undo for one change to many records, sent in parts the server takes whole or not at all. It goes on where it
 * stopped, so another tap never sends a part twice. In a part that is refused each row is tried alone: the ones
 * nobody touched still go back, and the last words name the ones that didn't.
 *
 * `send` puts one part back and must refuse a row changed since. `isBack`, asked after such a refusal, says whether
 * the row is back anyway: an earlier try got through without an answer. `group` keeps rows that need different
 * calls out of one part.
 */
export function useManyUndo() {
  const t = useTranslations("Commerce.stock.undo");
  return <Row extends { name: string }>(rows: readonly Row[], { size, send, isBack, group }: {
    size: number;
    send: (part: readonly Row[]) => Promise<unknown>;
    isBack: (row: Row) => Promise<boolean>;
    group?: (row: Row) => string;
  }): ToastAction => {
    let left = group ? [...rows].sort((a, b) => group(a).localeCompare(group(b))) : [...rows];
    /** This many of the next rows go alone. */
    let alone = 0;
    const kept: string[] = [];
    const soFar = () => {
      const back = rows.length - left.length - kept.length;
      return back > 0 ? `${back} of ${rows.length} are back. ` : "";
    };
    return retryableAction(t("action"), async (final) => {
      while (left.length) {
        const part = left.slice(0, alone ? 1 : size).filter((row) => !group || group(row) === group(left[0]));
        try {
          await send(part);
        } catch (cause) {
          const { message, payload } = parseStockError(cause, t("failed"));
          if (payload?.code === "STOCK_FORBIDDEN") throw final(soFar() + t("notAllowed"));
          if (!payload?.code) throw new Error(soFar() + message);
          if (part.length > 1) {
            alone = part.length;
            continue;
          }
          const back = await isBack(part[0]).catch(() => { throw new Error(soFar() + t("failed")); });
          if (!back) kept.push(part[0].name);
        }
        left = left.slice(part.length);
        alone = Math.max(0, alone - part.length);
      }
      if (!kept.length) return;
      throw final(kept.length === rows.length ? t("changedSince") : `${soFar()}Someone changed the rest since: ${kept.join(", ")}.`);
    });
  };
}
