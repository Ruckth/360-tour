import { chefMenuPrivacy } from "convex/shared/intakeCatalog";
import { applicableIntakeFields, type IntakeAnswers, type IntakeField, type IntakeStage } from "convex/shared/intakeRules";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function AppointmentIntakeFields({
  prefix, fields, stage, answers, onChange,
}: {
  prefix: string;
  fields: IntakeField[];
  stage: IntakeStage;
  answers: IntakeAnswers;
  onChange: (answers: IntakeAnswers) => void;
}) {
  const visible = applicableIntakeFields(fields, stage, "desk", answers);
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
              <select id={id} className="h-9 rounded-md border border-input bg-background px-3 text-sm" value={value} required={field.required}
                onChange={event => update(field, event.target.value)}>
                <option value="">Choose an answer</option>
                {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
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
