import { Check, Minus } from "lucide-react";
import { useState } from "react";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { staffTime } from "@/shared/format/dates";
import type { VisitData } from "../types";

type Step = VisitData["steps"][number];
const STATE_WORDS = { done: "Done", skipped: "Skipped", missed: "Not done", running: "In progress", open: "" } as const;
export const stateWord = (step: Step, currentId: string | null) =>
  STATE_WORDS[step.state] || (step.id === currentId ? "Now" : step.mine ? "" : "Waiting");
/** In the list of all steps there is room for who did it, and each step says something. */
const standing = (step: Step, currentId: string | null) => (stateWord(step, currentId) || "To do")
  + ((step.state === "done" || step.state === "skipped") && step.by && step.at !== null ? ` by ${step.by}, ${staffTime(step.at)}` : "");

type Props = { steps: readonly Step[]; currentId: string | null; shownId: string | null; onPick: (id: string) => void };

function Mark({ step, number, now }: { step: Step; number: number; now: boolean }) {
  return (
    <span aria-hidden className={cn("grid size-7 shrink-0 place-items-center rounded-full border text-xs font-semibold",
      step.state === "done" || now ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground")}>
      {step.state === "done" ? <Check className="size-4" /> : step.state === "skipped" || step.state === "missed" ? <Minus className="size-4" /> : number}
    </span>
  );
}

/**
 * The visit's steps. On a phone a row of bars, one for each step, that together open the list of them; wider,
 * numbered circles with their names: under them until there is room beside, so the row never wraps.
 * The mark and the words say the state, never colour alone.
 */
export default function Stepper(props: Props) {
  const { steps, currentId, shownId, onPick } = props;
  return (
    // By the room the steps have, not the screen's width: with today's list beside the page there is less.
    <div className="@container min-w-0">
      <AllSteps {...props} />
      <ol aria-label="Steps" className="flex min-w-0 gap-1 max-sm:hidden @3xl:gap-x-4">
        {steps.map((step, index) => {
          const word = stateWord(step, currentId);
          return (
            <li key={step.id} className="min-w-0 flex-1 @3xl:flex-none">
              <button type="button" aria-current={step.id === shownId ? "step" : undefined} onClick={() => onPick(step.id)}
                className="group grid min-h-11 w-full content-start justify-items-center gap-1 rounded-md text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring @3xl:flex @3xl:items-center @3xl:gap-2 @3xl:pr-1 @3xl:text-left">
                <Mark step={step} number={index + 1} now={step.id === currentId} />
                <span className={cn("min-w-0 text-xs @3xl:text-sm", step.id === shownId ? "font-semibold" : "text-muted-foreground")}>
                  {step.label}{word ? <span className="sr-only">{`, ${word}`}</span> : null}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** A phone's: the bars are one button, as nobody could tell one from the next. The list says each step's name and how it stands. */
function AllSteps({ steps, currentId, shownId, onPick }: Props) {
  const [open, setOpen] = useState(false);
  // Turned sideways there is room for the steps themselves: the list closes, with the layer behind it, and stays closed.
  const phone = useIsMobile(640);
  if (open && !phone) setOpen(false);
  return (
    <div className="sm:hidden">
      <button type="button" aria-label="All steps" aria-haspopup="dialog" onClick={() => setOpen(true)}
        className="flex min-h-11 w-full items-center gap-1 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {steps.map((step) => (
          <span key={step.id} aria-hidden className={cn("h-1.5 min-w-0 flex-1 rounded-full transition-colors",
            step.state === "done" ? "bg-primary/60" : step.id === currentId ? "bg-primary" : "bg-muted", step.id === shownId && "ring-2 ring-ring ring-offset-2 ring-offset-background")} />
        ))}
      </button>
      {/* What the bars show, for screen readers. */}
      <ol aria-label="Steps" className="sr-only">
        {steps.map((step) => <li key={step.id}>{[step.label, stateWord(step, currentId)].filter(Boolean).join(", ")}</li>)}
      </ol>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" header={<SheetHeader><SheetTitle>All steps</SheetTitle></SheetHeader>}>
          <ol aria-label="Steps" className="min-w-0 divide-y divide-border">
            {steps.map((step, index) => (
              <li key={step.id}>
                <button type="button" aria-current={step.id === shownId ? "step" : undefined} onClick={() => { setOpen(false); onPick(step.id); }}
                  className="flex min-h-14 w-full min-w-0 items-center gap-3 rounded-md py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <Mark step={step} number={index + 1} now={step.id === currentId} />
                  <span className="grid min-w-0 [overflow-wrap:anywhere]">
                    <span className="text-sm font-semibold">{step.label}</span>
                    <span className="text-xs text-muted-foreground">{standing(step, currentId)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </SheetContent>
      </Sheet>
    </div>
  );
}
