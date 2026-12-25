import { SelectField } from "@/components/ui/select-field";
import { chefMenuPrivacy } from "convex/shared/intakeCatalog";
import { applicableIntakeFields, type IntakeAnswers, type IntakeField, type IntakeStage } from "convex/shared/intakeRules";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function AppointmentIntakeFields({
  prefix, fields, stage, answers, onChange, only,
}: {
  prefix: string;
  fields: IntakeField[];
  stage: IntakeStage;
  answers: IntakeAnswers;
  onChange: (answers: IntakeAnswers) => void;
  /** The ones to draw here, when the others are asked beside it. `fields` still has all: which apply hangs on every answer. */
  only?: (field: IntakeField) => boolean;
}) {
  const visible = applicableIntakeFields(fields, stage, "desk", answers).filter(field => !only || only(field));
  function update(field: IntakeField, raw: string) {
    const next = { ...answers };
    if (!raw) delete next[field.key];
    else if (field.type === "boolean") next[field.key] = raw === "true";
    else if (field.type === "count") next[field.key] = Number(raw);
    else next[field.key] = raw;
    const applicable = applicableIntakeFields(fields, stage, "desk", next);
    onChange(Object.fromEntries(applicable.flatMap(({ key }) => next[key] === undefined ? [] : [[key, next[key]]])));
  }
  if (!visible.length) return null;
  return (
    <fieldset className="grid gap-3">
      <legend className="mb-2 text-sm font-medium">{stage === "booking" ? "Service details" : "Before the service"}</legend>
      {visible.map(field => {
        const id = `${prefix}-${field.key}`;
        const value = String(answers[field.key] ?? "");
        const options = field.type === "boolean"
          ? [{ value: "true", label: "Yes" }, { value: "false", label: "No" }]
          : field.choices?.map(choice => ({ value: choice, label: choice }));
        return (
          <div key={field.key} className="grid gap-1.5">
            <Label htmlFor={id}>{field.label}{field.required ? "" : " (optional)"}</Label>
            {options ? (
              <SelectField id={id} className="h-9" value={value} required={field.required}
                onValueChange={chosen => update(field, chosen)}
                options={[{ value: "", label: "Choose an answer" }, ...options]}
              />
            ) : (
              <Input id={id} value={value} required={field.required}
                type={field.type === "count" ? "number" : field.type === "date" ? "date" : "text"}
                min={field.type === "count" ? 1 : undefined} max={field.type === "count" ? 1000 : undefined}
                maxLength={field.type === "text" ? 300 : undefined} onChange={event => update(field, event.target.value)} />
            )}
            {field.key === "menu" ? <p className="text-sm text-muted-foreground">{chefMenuPrivacy}</p> : null}
          </div>
        );
      })}
    </fieldset>
  );
}
