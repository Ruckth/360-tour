import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { balanceStatus } from "convex/shared/commerce/stock";

export type CompareRow = FunctionReturnType<typeof api.commerce.stockCompare.balances>["page"][number];
export type CompareCell = CompareRow["cells"][number];
export type CompareBranch = FunctionReturnType<typeof api.commerce.stockCompare.branches>["branches"][number];

/** Units on the way to the branch: open purchase orders plus transfers in transit. */
export const cellIncoming = (cell: Pick<CompareCell, "onOrder" | "inTransit">) => cell.onOrder + cell.inTransit;

export type CellStatus = "negative" | "out" | "low" | "recount";

/** Badge tones, shared by the grid and the cell sheet. */
export const STATUS_TONE = { negative: "danger", out: "danger", low: "warning", recount: "warning" } as const satisfies Record<CellStatus, "danger" | "warning">;

/** The badges Balances shows for the same balance: Needs recount, then Negative, Out or Low (against its reorder point). Nothing for an item never stocked there. */
export function cellStatuses(cell: Pick<CompareCell, "hasBalance" | "onHand" | "needsRecount" | "reorderPoint">): CellStatus[] {
  const level = balanceStatus(cell);
  return [...(cell.needsRecount ? ["recount" as const] : []), ...(level ? [level] : [])];
}

/** What a branch can give up: what is on hand above its own reorder point. */
export const cellSpare = (cell: Pick<CompareCell, "onHand" | "reorderPoint">) => Math.max(0, cell.onHand - (cell.reorderPoint ?? 0));

/**
 * The branches that could send this item to `destinationId`, most spare first: ones the viewer may send from, with
 * units above their own reorder point. Empty when the viewer can't send anywhere.
 */
export function transferOrigins(row: Pick<CompareRow, "cells">, destinationId: Id<"branches">, branches: readonly CompareBranch[]) {
  return branches
    .filter((branch) => branch.branchId !== destinationId && branch.canSendFrom)
    .flatMap((branch) => {
      const cell = row.cells.find((candidate) => candidate.branchId === branch.branchId);
      const spare = cell ? cellSpare(cell) : 0;
      return spare > 0 ? [{ branchId: branch.branchId, name: branch.name, spare }] : [];
    })
    .sort((a, b) => b.spare - a.spare || a.name.localeCompare(b.name));
}

/** A starting quantity for the transfer: what takes the destination above its reorder point (after what is incoming), at least 1, at most the origin's spare. */
export function suggestedTransferQuantity(destination: Pick<CompareCell, "onHand" | "onOrder" | "inTransit" | "reorderPoint">, spare: number) {
  const lack = destination.reorderPoint === undefined ? 1 : destination.reorderPoint + 1 - destination.onHand - cellIncoming(destination);
  return Math.max(1, Math.min(spare, lack));
}
