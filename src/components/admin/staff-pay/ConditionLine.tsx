import { Check } from "lucide-react";
import { InfoTip } from "@/components/ui/info-tip";
import { metricText } from "@/lib/staff-pay/format";
import { cn } from "@/lib/utils";
import type { ConditionView } from "./types";

const OP = { gte: "≥", lte: "≤" } as const;

/** Whether this month meets the condition: at or above the target for `gte`, at or below it for `lte`. */
const met = ({ op, now, target }: ConditionView) => (op === "gte" ? now >= target : now <= target);

/** How full the bar is, 0–1: the share of a `gte` target reached; a missed `lte` shrinks as the count grows past it. */
function fill(condition: ConditionView) {
  const { op, now, target } = condition;
  if (op === "gte") return target > 0 ? Math.min(1, Math.max(0, now / target)) : 1;
  return met(condition) ? 1 : Math.max(0.15, target / Math.max(1, now));
}

/** One level-up condition: this month's value against the target, ✓ when met, and a thin bar. An `<li>`. */
export function ConditionLine({ condition }: { condition: ConditionView }) {
  const ok = met(condition);
  return (
    <li data-met={ok} className="grid gap-1 py-1">
      {/* With enlarged text the label keeps a readable width and the figures wrap below it. */}
      <span className="flex flex-wrap items-baseline gap-x-2 text-sm">
        <span className="flex min-w-24 flex-1 items-center gap-1 font-medium">
          <span className="min-w-0 [overflow-wrap:anywhere]">{condition.label}</span>
          {condition.info ? <InfoTip label={`About ${condition.label}`}>{condition.info}</InfoTip> : null}
        </span>
        <span className={cn("ms-auto max-w-full shrink-0 text-end text-xs font-semibold tabular-nums", ok ? "text-emerald-700 dark:text-emerald-400" : "text-gold-text")}>
          <span className="sr-only">{ok ? "Met: " : "Not met yet: "}</span>
          {ok ? <Check aria-hidden className="mr-0.5 inline size-3.5" /> : null}
          {metricText(condition.unit, condition.now, condition.op === "gte" ? "down" : "up")}{" "}
          <span className="font-normal text-muted-foreground">/ {OP[condition.op]} {metricText(condition.unit, condition.target)}</span>
        </span>
      </span>
      <span aria-hidden className="h-1.5 overflow-hidden rounded-full bg-muted">
        <span className={cn("block h-full rounded-full", ok ? "bg-emerald-600 dark:bg-emerald-500" : "bg-gold")} style={{ width: `${fill(condition) * 100}%` }} />
      </span>
    </li>
  );
}
