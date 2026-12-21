// After Kokonut UI's AI Plan, MIT (kokonutui.com): trimmed to a flat steps list.
import { Check, ChevronRight } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { ExpandableContent } from "@/components/ui/expandable";
import { cn } from "@/lib/utils";
import { SPIN_CLASSES } from "@/components/ui/spinner";

export type ProgressStepStatus = "done" | "running" | "pending";

export type ProgressStep = {
  /** Stable across renders. */
  id: string;
  title: string;
  /** One quiet line under the title: a date, what happens next. */
  detail?: string;
  status: ProgressStepStatus;
};

export type ProgressPlanCopy = {
  /** The header while steps remain, e.g. "Step 3 of 4". */
  progress: (step: number, total: number) => string;
  /** The header once every step is done, e.g. "Done · 4 steps". */
  finished: (total: number) => string;
  /** Read after each step's title, since the marks are visual. */
  statuses: Record<ProgressStepStatus, string>;
};

export const PROGRESS_PLAN_COPY: ProgressPlanCopy = {
  progress: (step, total) => `Step ${step} of ${total}`,
  finished: (total) => `Done · ${total} steps`,
  statuses: { done: "done", running: "in progress", pending: "not yet" },
};

/** How long a just-finished plan stays open before it folds, so the last tick is seen. */
const FOLD_MS = 1200;

/**
 * Where something stands, step by step: a friend's invite (opened, booked, stayed, credit), a payout.
 * No surface of its own, so it lines up with the page's rows. A segment bar sums it up; the list folds
 * away a moment after the last step is done, and its header then opens it again. Step changes are
 * announced politely. Motion is CSS and the shared fold, both off with reduced motion.
 */
export function ProgressPlan({ title, steps, copy = PROGRESS_PLAN_COPY, className }: {
  title: ReactNode;
  steps: ProgressStep[];
  copy?: ProgressPlanCopy;
  className?: string;
}) {
  const listId = useId();
  const total = steps.length;
  const done = steps.filter((step) => step.status === "done").length;
  const finished = total > 0 && done === total;
  const runningAt = steps.findIndex((step) => step.status === "running");
  const running = runningAt >= 0 ? steps[runningAt] : undefined;
  const current = Math.min(running ? runningAt + 1 : done + 1, total);

  // A plan that arrives finished starts folded; one that finishes while shown folds after FOLD_MS.
  const [open, setOpen] = useState(!finished);
  const [seen, setSeen] = useState(finished);
  const [folding, setFolding] = useState(false);
  if (seen !== finished) {
    setSeen(finished);
    setOpen(true);
    setFolding(finished);
  }
  useEffect(() => {
    if (!folding) return;
    const timer = setTimeout(() => { setOpen(false); setFolding(false); }, FOLD_MS);
    return () => clearTimeout(timer);
  }, [folding]);

  const status = finished ? copy.finished(total) : copy.progress(current, total);
  const announcement = finished || !running ? status : `${status} · ${running.title}`;
  const head = (
    <>
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{status}</span>
      {finished ? <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none", open && "rotate-90")} /> : null}
    </>
  );
  const headClass = "flex w-full items-center gap-2 py-2 text-left";

  return (
    <div data-slot="progress-plan" data-state={finished ? "done" : "running"} className={cn("grid", className)}>
      {finished ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => { setFolding(false); setOpen((value) => !value); }}
          className={cn(headClass, "rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring")}
        >
          {head}
        </button>
      ) : (
        <div className={headClass}>{head}</div>
      )}
      <Segments steps={steps} />
      <ExpandableContent open={open} id={listId}>
        <ol aria-label={typeof title === "string" ? title : undefined} className="m-0 grid list-none p-0 pt-2">
          {steps.map((step, index) => (
            <Row key={step.id} step={step} index={index} last={index === total - 1} statusText={copy.statuses[step.status]} />
          ))}
        </ol>
      </ExpandableContent>
      <p aria-live="polite" className="sr-only">{announcement}</p>
    </div>
  );
}

/** One segment per step: filled when done, half-lit while it runs. */
function Segments({ steps }: { steps: ProgressStep[] }) {
  return (
    <div aria-hidden className="flex gap-1">
      {steps.map((step) => (
        <span key={step.id} className="relative h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
          <span
            className={cn(
              "absolute inset-0 origin-left rounded-full bg-gold transition-transform duration-500 ease-out motion-reduce:transition-none",
              step.status === "done" ? "scale-x-100" : step.status === "running" ? "scale-x-50 opacity-60" : "scale-x-0",
            )}
          />
        </span>
      ))}
    </div>
  );
}

function Row({ step, index, last, statusText }: { step: ProgressStep; index: number; last: boolean; statusText: string }) {
  const { status } = step;
  return (
    <li data-state={status} className="relative grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 pb-3 last:pb-1">
      {last ? null : (
        // The rail to the next step fills once this one is done.
        <span aria-hidden className="absolute bottom-0 left-[9.5px] top-6 w-px bg-border">
          <span className={cn("absolute inset-0 origin-top bg-gold transition-transform duration-500 motion-reduce:transition-none", status === "done" ? "scale-y-100" : "scale-y-0")} />
        </span>
      )}
      <Node status={status} index={index} />
      <div className="min-w-0 pt-px">
        <p className={cn("text-sm leading-5", status === "pending" ? "text-muted-foreground" : "text-foreground", status === "running" && "font-medium")}>
          {step.title}
          <span className="sr-only">, {statusText}</span>
        </p>
        {step.detail ? <p className="text-xs text-muted-foreground">{step.detail}</p> : null}
      </div>
    </li>
  );
}

/** The step's number in a dashed ring, a turning gold arc while it runs, then a gold tick. */
function Node({ status, index }: { status: ProgressStepStatus; index: number }) {
  if (status === "done") {
    return (
      <span className="relative grid size-5 place-items-center rounded-full bg-gold text-navy">
        <Check aria-hidden className="size-3" strokeWidth={3} />
      </span>
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        "relative grid size-5 place-items-center rounded-full text-[10px] font-semibold tabular-nums",
        status === "running" ? "border border-gold/40 text-gold-text" : "border border-dashed border-muted-foreground/50 text-muted-foreground",
      )}
    >
      {index + 1}
      {status === "running" ? (
        <span className={`absolute -inset-px rounded-full border-[1.5px] border-transparent border-t-gold ${SPIN_CLASSES} motion-safe:[animation-duration:900ms]`} />
      ) : null}
    </span>
  );
}
