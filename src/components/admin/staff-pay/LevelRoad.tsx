import { shiftMonth } from "convex/shared/calendar";
import type { ReactNode } from "react";
import { ProgressPlan, type ProgressStep } from "@/components/ui/progress-plan";
import { metricText } from "@/lib/staff-pay/format";
import { ConditionLine } from "./ConditionLine";
import { monthOnlyLabel } from "./staff-pay-copy";
import type { ConditionView } from "./types";

const met = ({ op, now, target }: ConditionView) => (op === "gte" ? now >= target : now <= target);

/**
 * One step per month the next level needs: the months already met (done), this month (running) and the months
 * still to come (pending). When every month is met, all are done while the last one is checked.
 */
export function roadSteps(month: string, monthsMet: number, monthsNeeded: number, conditions: ConditionView[]): ProgressStep[] {
  const done = Math.min(Math.max(0, monthsMet), monthsNeeded);
  const missing = conditions.find((condition) => !met(condition));
  return Array.from({ length: monthsNeeded }, (_, i): ProgressStep => {
    const at = shiftMonth(month, i - done);
    if (i < done) return { id: at, title: monthOnlyLabel(at), detail: conditions.length > 1 ? "All met" : "Met", status: "done" };
    if (i === done) {
      return {
        id: at, title: `${monthOnlyLabel(at)}, so far`, status: "running",
        detail: missing ? `${missing.label} ${metricText(missing.unit, missing.now, missing.op === "gte" ? "down" : "up")} of ${metricText(missing.unit, missing.target)}` : "All met so far",
      };
    }
    return { id: at, title: monthOnlyLabel(at), status: "pending" };
  });
}

/** The road to the next level: the months as a progress plan, then this month against each condition. */
export function LevelRoad({ title, month, monthsMet, monthsNeeded, conditions, label, children }: {
  title: ReactNode;
  month: string;
  monthsMet: number;
  monthsNeeded: number;
  conditions: ConditionView[];
  /** Names the condition list. */
  label: string;
  children?: ReactNode;
}) {
  return (
    <div className="grid gap-2">
      {monthsNeeded > 0 ? <ProgressPlan title={title} steps={roadSteps(month, monthsMet, monthsNeeded, conditions)} /> : null}
      {conditions.length ? (
        <ul aria-label={label} className="grid">
          {conditions.map((condition) => <ConditionLine key={condition.id} condition={condition} />)}
        </ul>
      ) : null}
      {children}
    </div>
  );
}
