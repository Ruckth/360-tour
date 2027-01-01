import { formatUnits, type PackLine } from "./purchase-pack";
import { SplitBar, SplitKey } from "./SplitBar";

/** What a typed delivery does to its order line: accepted goes into stock; rejected is sent back, so it stays due. */
export function goodsSplit({ due = 0, accepted, rejected = 0, onHand }: { due?: number; accepted: number; rejected?: number; onHand?: number }) {
  return { intoStock: accepted, stillDue: Math.max(0, due - accepted), rejected, ...(onHand === undefined ? {} : { before: onHand, after: onHand + accepted }) };
}

/**
 * Where the goods go, while the numbers are typed: of what was still due, what goes into stock and what stays due.
 * Without an order nothing was due, so there is nothing to draw and only the words stand.
 */
export function GoodsSplit({ line, ...typed }: Parameters<typeof goodsSplit>[0] & { line: PackLine }) {
  if (!typed.accepted && !typed.rejected) return null;
  const { intoStock, stillDue, rejected, before, after } = goodsSplit(typed), say = (units: number) => formatUnits(units, line);
  return (
    <div className="grid min-w-0 gap-1" data-testid="goods-split">
      {typed.due === undefined ? null : <SplitBar parts={[{ units: intoStock, tone: "done" }, { units: stillDue, tone: "rest" }]} />}
      <ul className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
        {intoStock ? (
          <li className="flex items-center gap-1.5">
            {typed.due === undefined ? null : <SplitKey tone="done" />}
            <span><span className="font-semibold text-foreground">{say(intoStock)} into stock</span>{before === undefined || after === undefined ? "" : ` · ${say(before)} → ${say(after)}`}</span>
          </li>
        ) : null}
        {stillDue ? <li className="flex items-center gap-1.5"><SplitKey tone="rest" />{say(stillDue)} still due{rejected ? `, ${say(rejected)} of it rejected` : ""}</li>
          : rejected ? <li className="text-destructive">{say(rejected)} rejected</li> : null}
      </ul>
    </div>
  );
}
