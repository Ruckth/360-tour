import { applicableIntakeFields, type IntakeAnswers, type IntakeField } from "convex/shared/intakeRules";
import { tooFirm } from "convex/shared/massagePressure";
import { AppointmentIntakeFields } from "@/components/admin/AppointmentIntakeFields";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { PICK } from "../look";

const choicesOf = (field: IntakeField) => field.type === "boolean"
  ? [{ value: "true", label: "Yes" }, { value: "false", label: "No" }]
  : field.choices?.map((choice) => ({ value: choice, label: choice }));

/** The before-service questions, asked at the start. An answer with choices is one tap, not two. */
export default function BeforeService({ prefix, fields, hide, gentle = false, answers, onChange }: {
  prefix: string; fields: IntakeField[];
  /** Asked elsewhere on the step. */
  hide?: readonly string[];
  /** A doctor's rule: nothing firmer is offered. */
  gentle?: boolean;
  answers: IntakeAnswers; onChange: (answers: IntakeAnswers) => void;
}) {
  const shown = (field: IntakeField) => !hide?.includes(field.key);
  const visible = applicableIntakeFields(fields, "beforeService", "desk", answers).filter(shown);
  if (!visible.length) return null;

  function pick(field: IntakeField, raw: string) {
    const value = field.type === "boolean" ? raw === "true" : raw;
    const next: IntakeAnswers = { ...answers, [field.key]: value };
    // A second tap takes the answer back.
    if (answers[field.key] === value) delete next[field.key];
    const keys = applicableIntakeFields(fields, "beforeService", "desk", next).map((item) => item.key);
    onChange(Object.fromEntries(keys.flatMap((key) => next[key] === undefined ? [] : [[key, next[key]]])));
  }

  return (
    <div role="group" aria-label="Before the service" className="grid min-w-0 gap-3">
      {visible.map((field) => {
        const choices = choicesOf(field)?.filter((choice) => !(field.key === "pressure" && tooFirm(choice.value, gentle)));
        return choices ? (
          <div key={field.key} role="group" aria-label={field.label} className="grid min-w-0 gap-1.5">
            <p className="text-sm font-medium">{field.label}{field.required ? "" : " (optional)"}</p>
            <div className="flex min-w-0 flex-wrap gap-2">
              {choices.map((choice) => {
                const on = String(answers[field.key] ?? "") === choice.value;
                return <Button key={choice.value} type="button" variant="ghost" aria-pressed={on} className={cn(PICK, "min-h-11")} onClick={() => pick(field, choice.value)}>{choice.label}</Button>;
              })}
            </div>
          </div>
        ) : null;
      })}
      <AppointmentIntakeFields prefix={prefix} fields={fields} only={(field) => shown(field) && !choicesOf(field)} stage="beforeService" answers={answers} onChange={onChange} />
    </div>
  );
}
