import { shiftMonth } from "convex/shared/calendar";
import { METRICS_FINAL_DAY } from "convex/shared/staffPay/metrics";
import type { ReactNode } from "react";
import { ProgressPlan, type ProgressStep } from "@/components/ui/progress-plan";
import { metricText } from "@/lib/staff-pay/format";
import { ConditionLine } from "./ConditionLine";
import { monthOnlyLabel } from "./staff-pay-copy";
import type { ConditionView } from "./types";

const met = ({ op, now, target }: ConditionView) => (op === "gte" ? now >= target : now <= target);

/** What decides the road: this month (`YYYY-MM`), the months met in a row, and whether last month is still being checked. */
type Road = {
  month: string;
  monthsMet: number;
  monthsNeeded: number;
  /** Until the 3rd, last month isn't in `monthsMet`: it gets a step of its own between the met months and this one. */
  settling: boolean;
  conditions: ConditionView[];
};

/**
 * One step per month the next level needs: the months already met (done), last month while it is checked, this month
 * so far and the months still to come (pending). When every month is met, all are done until the new level starts.
 */
export function roadSteps({ month, monthsMet, monthsNeeded, settling, conditions }: Road): ProgressStep[] {
  const done = Math.min(Math.max(0, monthsMet), monthsNeeded);
  const first = shiftMonth(month, -done - (settling ? 1 : 0));
  const missing = conditions.find((condition) => !met(condition));
  return Array.from({ length: monthsNeeded }, (_, i): ProgressStep => {
    const at = shiftMonth(first, i);
    if (i < done) return { id: at, title: monthOnlyLabel(at), detail: conditions.length > 1 ? "All met" : "Met", status: "done" };
    if (at < month) return { id: at, title: monthOnlyLabel(at), detail: `Checked on the ${METRICS_FINAL_DAY}rd`, status: "running" };
    if (at === month) {
      return {
        id: at, title: `${monthOnlyLabel(at)}, so far`, status: settling ? "pending" : "running",
        detail: missing ? `${missing.label} ${metricText(missing.unit, missing.now, missing.op === "gte" ? "down" : "up")} of ${metricText(missing.unit, missing.target)}` : "All met so far",
      };
    }
    return { id: at, title: monthOnlyLabel(at), status: "pending" };
  });
}

/** The road to the next level: the months as a progress plan, then this month against each condition. */
export function LevelRoad({ title, label, children, ...road }: Road & {
  title: ReactNode;
  /** Names the condition list. */
  label: string;
  children?: ReactNode;
}) {
  const { monthsNeeded, conditions } = road;
  return (
    <div className="grid gap-2">
      {monthsNeeded > 0 ? <ProgressPlan title={title} steps={roadSteps(road)} /> : null}
      {conditions.length ? (
        <ul aria-label={label} className="grid">
          {conditions.map((condition) => <ConditionLine key={condition.id} condition={condition} />)}
        </ul>
      ) : null}
      {children}
    </div>
  );
}
