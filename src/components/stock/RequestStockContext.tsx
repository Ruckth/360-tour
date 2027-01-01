import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import { describePack, formatUnitCost, formatUnits } from "./purchase-pack";

type RequestDetail = FunctionReturnType<typeof api.commerce.purchasing.request>;
type RequestLineRow = RequestDetail["lines"][number];

/** What helps decide one line: stock, what is coming, other approved demand and the last cost. */
export function RequestStockContext({ line: { context, item } }: { line: RequestLineRow }) {
  // The last order may have used another pack (or none), so its price names what it priced.
  const last = { pack: context.lastPack, item };
  return (
    <dl className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
      <div className="flex gap-1"><dt>On hand</dt><dd>{formatUnits(context.onHand, { item })}</dd></div>
      {context.onOrder ? <div className="flex gap-1"><dt>On order</dt><dd>{formatUnits(context.onOrder, { item })}</dd></div> : null}
      {context.otherDemand ? <div className="flex gap-1"><dt>Other open demand</dt><dd>{formatUnits(context.otherDemand, { item })}</dd></div> : null}
      {context.lastUnitCost !== undefined ? (
        <div className="flex gap-1">
          <dt>Last unit cost</dt>
          <dd>{context.lastUnitCost == null ? "—" : formatUnitCost(context.lastUnitCost, last)}{context.lastPack ? ` (${describePack(context.lastPack, last)})` : ""}</dd>
        </div>
      ) : null}
    </dl>
  );
}
