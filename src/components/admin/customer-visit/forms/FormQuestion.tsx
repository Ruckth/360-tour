import type { FormQuestion as Question } from "convex/shared/visitActivities";
import { DETAIL_MAX, warns, type AnswerProblem } from "convex/shared/visitAnswers";
import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { translateFormText, type FormCopy } from "./form-copy";

/** Every box holds text; yes/no holds "yes" or "no". FormFill turns it into the stored value. */
export type QuestionState = { value: string; detail: string };

/** One question. The missing or wrong box is red and says why in words. */
export default function FormQuestion({ question, state, problem, detailMissing, copy, only, note, row, onChange }: {
  question: Question; state: QuestionState; problem: AnswerProblem | null; detailMissing: boolean; copy: FormCopy;
  /** The one choice left open, e.g. under a doctor's "gentle only". */
  only?: string;
  /** A line for staff under the question. */
  note?: string;
  /** Two choices stand beside their question, as on a step. */
  row?: boolean;
  onChange: (next: Partial<QuestionState>) => void;
}) {
  const id = useId();
  const t = (source: string) => translateFormText(copy, source);
  const message = problem === "missing" || problem === "choice" ? null
    : problem === "number" ? copy.ui.numberOnly
    : problem === "range" ? copy.ui.range.replace("{min}", String(question.min ?? "")).replace("{max}", String(question.max ?? ""))
    : problem === "long" ? copy.ui.tooLong : null;
  const red = !!problem || detailMissing;
  const label = t(question.label);
  const labelClass = cn("text-sm font-medium", red && "text-destructive");

  if (question.type === "info") return <p className="whitespace-pre-line rounded-lg bg-muted p-3 text-sm leading-relaxed">{t(question.label)}</p>;

  if (question.type === "yesNo" || question.type === "choice") {
    const choices = question.type === "yesNo" ? [["no", copy.ui.no], ["yes", copy.ui.yes]] : (question.choices ?? []).map(choice => [choice, t(choice)]);
    return (
      <div data-question={question.key} data-problem={red || undefined} className={cn("grid gap-2", row && choices.length <= 2 && "grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 [&>*:nth-child(n+3)]:col-span-2", red && "rounded-lg ring-2 ring-destructive ring-offset-2 ring-offset-background")}>
        <p id={id} className={labelClass}>{label}</p>
        <ToggleGroup variant="segmented" aria-labelledby={id} sizing="fit" value={state.value} onValueChange={value => onChange({ value })}>
          {choices.map(([value, text]) => <ToggleGroupItem key={value} value={value} disabled={only !== undefined && value !== only} className="min-w-16 text-sm">{text}</ToggleGroupItem>)}
        </ToggleGroup>
        {warns(question) && state.value === "yes" && (
          <div className="grid gap-1">
            <Input aria-label={`${label} ${copy.ui.tellUsMore}`} aria-invalid={detailMissing} placeholder={copy.ui.tellUsMore} maxLength={DETAIL_MAX} autoComplete="off"
              value={state.detail} onChange={event => onChange({ detail: event.target.value })} />
            {detailMissing && <p role="alert" className="text-xs text-destructive">{copy.ui.writeMore}</p>}
          </div>
        )}
        {note && <p className="text-xs text-muted-foreground">{note}</p>}
      </div>
    );
  }

  return (
    <div data-question={question.key} data-problem={red || undefined} className="grid gap-1.5">
      <label htmlFor={id} className={labelClass}>{label}</label>
      {question.type === "text" ? (
        <Textarea id={id} aria-invalid={red} rows={4} value={state.value} onChange={event => onChange({ value: event.target.value })} className={cn(red && "border-destructive")} />
      ) : (
        <div className="flex items-center gap-2">
          <Input id={id} aria-invalid={red} inputMode={question.type === "number" ? "decimal" : undefined} autoComplete="off" value={state.value}
            onChange={event => onChange({ value: event.target.value })} className={cn(question.type === "number" && "max-w-40", red && "border-destructive")} />
          {question.unit && <span className="text-sm text-muted-foreground">{question.unit}</span>}
        </div>
      )}
      {question.hint && <p className="text-xs text-muted-foreground">{t(question.hint)}</p>}
      {message && <p role="alert" className="text-xs text-destructive">{message}</p>}
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}
