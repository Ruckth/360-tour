import { v, type Infer } from "convex/values";
import { refuse } from "./refuse";

const valueValidator = v.union(v.string(), v.number(), v.boolean());
const stageValidator = v.union(v.literal("booking"), v.literal("beforeService"), v.literal("arrival"));
const audienceValidator = v.union(v.literal("desk"), v.literal("chat"), v.literal("guest"), v.literal("registration"));

export const intakeFieldValidator = v.object({
  key: v.string(),
  label: v.string(),
  type: v.union(v.literal("text"), v.literal("count"), v.literal("date"), v.literal("boolean"), v.literal("choice")),
  purpose: v.string(),
  subject: v.union(v.literal("activity"), v.literal("occupant")),
  stage: stageValidator,
  audience: v.array(audienceValidator),
  visibility: v.union(v.literal("standard"), v.literal("restricted")),
  fulfillmentAudience: v.optional(v.union(v.literal("desk"), v.literal("assigned"))),
  required: v.boolean(),
  choices: v.optional(v.array(v.string())),
  condition: v.optional(v.object({ key: v.string(), equals: valueValidator })),
});

export const intakeAnswersValidator = v.record(v.string(), valueValidator);
export const intakeSnapshotValidator = v.object({
  revision: v.string(),
  fields: v.array(intakeFieldValidator),
});

export const intakeDocumentTypeValidator = v.union(v.literal("thaiId"), v.literal("passport"));
export type IntakeDocumentType = Infer<typeof intakeDocumentTypeValidator>;
export type IntakeField = Infer<typeof intakeFieldValidator>;
export type IntakeAnswers = Infer<typeof intakeAnswersValidator>;
export type IntakeStage = Infer<typeof stageValidator>;
export type IntakeAudience = Infer<typeof audienceValidator>;

const MAX_TEXT = 300;

function normalizeValue(field: IntakeField, value: unknown) {
  switch (field.type) {
    case "text": {
      const trimmed = typeof value === "string" ? value.trim() : "";
      return trimmed && trimmed.length <= MAX_TEXT ? trimmed : undefined;
    }
    case "count":
      return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 1000 ? value : undefined;
    case "date": {
      if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
      const parsed = new Date(value + "T00:00:00Z");
      return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : undefined;
    }
    case "boolean":
      return typeof value === "boolean" ? value : undefined;
    case "choice":
      return typeof value === "string" && field.choices?.includes(value) ? value : undefined;
  }
}

/** Conditions only depend on visible, valid answers for the same step and audience. */
export function applicableIntakeFields(fields: IntakeField[], stage: IntakeStage, audience: IntakeAudience, answers: IntakeAnswers) {
  const forStep = fields.filter((field) => field.stage === stage && field.audience.includes(audience) &&
    (field.visibility === "standard" || audience === "registration"));
  const byKey = new Map(forStep.map((field) => [field.key, field]));
  function applies(field: IntakeField, visited: Set<string>): boolean {
    if (!field.condition) return true;
    if (visited.has(field.key)) return false;
    visited.add(field.key);
    const parent = byKey.get(field.condition.key);
    return !!parent && normalizeValue(parent, answers[parent.key]) === field.condition.equals && applies(parent, visited);
  }
  return forStep.filter((field) => applies(field, new Set()));
}

export function validateIntakeAnswers(fields: IntakeField[], stage: IntakeStage, audience: IntakeAudience, answers: IntakeAnswers) {
  const applicable = applicableIntakeFields(fields, stage, audience, answers);
  const allowed = new Set(applicable.map((field) => field.key));
  if (Object.keys(answers).some((key) => !allowed.has(key))) refuse("refused", "Remove answers for questions that do not apply.");
  const normalized: IntakeAnswers = {};
  for (const field of applicable) {
    const value = Object.prototype.hasOwnProperty.call(answers, field.key) ? answers[field.key] : undefined;
    if (value === undefined) {
      if (field.required) refuse('refused', `Answer “${field.label}”.`);
      continue;
    }
    const valid = normalizeValue(field, value);
    if (valid === undefined) refuse('refused', `Enter a valid answer for “${field.label}”.`);
    normalized[field.key] = valid;
  }
  return normalized;
}

export function validateIntakeFields(fields: IntakeField[]) {
  if (fields.length > 24) refuse("refused", "Use no more than 24 intake questions.");
  const byKey = new Map(fields.map((field) => [field.key, field]));
  if (byKey.size !== fields.length) refuse("refused", "Question keys must be unique.");
  for (const field of fields) {
    if (!/^[a-z][a-zA-Z0-9]{0,39}$/.test(field.key) || ["constructor", "prototype"].includes(field.key) ||
      !field.label.trim() || field.label.length > 100 || !field.purpose.trim() || field.purpose.length > 180) {
      refuse("refused", "A question has an invalid key, label or purpose.");
    }
    const registration = field.subject === "occupant";
    const invalidScope = registration
      ? field.stage !== "arrival" || field.visibility !== "restricted" || field.audience.some((role) => role !== "registration")
      : field.stage === "arrival" || field.visibility !== "standard" || field.audience.includes("registration");
    if ((registration && field.fulfillmentAudience !== undefined) || invalidScope || !field.audience.length || new Set(field.audience).size !== field.audience.length) {
      refuse('refused', `Invalid audience for “${field.label}”.`);
    }
    if (field.type === "choice") {
      const choices = field.choices ?? [];
      if (choices.length < 2 || choices.length > 12 || new Set(choices).size !== choices.length ||
        choices.some((choice) => !choice.trim() || choice.trim() !== choice || choice.length > 60)) {
        refuse('refused', `Enter 2–12 distinct choices for “${field.label}”.`);
      }
    } else if (field.choices) {
      refuse("refused", "Choices apply only to choice questions.");
    }
    const visited = new Set([field.key]);
    let child = field;
    while (child.condition) {
      const parent = byKey.get(child.condition.key);
      if (!parent || visited.has(parent.key) || parent.stage !== child.stage ||
        child.audience.some((role) => !parent.audience.includes(role)) ||
        normalizeValue(parent, child.condition.equals) !== child.condition.equals) {
        refuse('refused', `Invalid condition for “${child.label}”.`);
      }
      visited.add(parent.key);
      child = parent;
    }
  }
}

/** The question about pressure, when a service asks it before the massage: the booking bar offers its choices. */
export const pressureQuestion = (fields: readonly IntakeField[]) =>
  fields.find((field) => field.key === "pressure" && field.type === "choice" && field.stage === "beforeService" && field.visibility === "standard" && field.audience.includes("desk") && !field.condition);

/** What was typed over `from`, on the answers as they are now: only what the person changed is kept. */
export function typedOver(from: IntakeAnswers, typed: IntakeAnswers, now: IntakeAnswers): IntakeAnswers {
  const kept = { ...now };
  for (const key of new Set([...Object.keys(from), ...Object.keys(typed)])) {
    if (typed[key] === from[key]) continue;
    if (typed[key] === undefined) delete kept[key]; else kept[key] = typed[key];
  }
  return kept;
}
