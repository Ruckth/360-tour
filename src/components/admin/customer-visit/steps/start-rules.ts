import { applicableIntakeFields, type IntakeAnswers, type IntakeField } from "convex/shared/intakeRules";

/** The required before-service questions these answers still leave open, as the server counts them. */
export const missingBeforeServiceFields = (fields: IntakeField[], answers: IntakeAnswers) =>
  applicableIntakeFields(fields, "beforeService", "desk", answers).filter((field) => field.required && answers[field.key] === undefined);

/** The choice of a question that says what was chosen on the body map, which spells it in small letters. */
export const choiceFromMap = (choices: readonly string[] | undefined, chosen: string | null | undefined) =>
  chosen ? choices?.find((choice) => choice.toLowerCase() === chosen.toLowerCase()) : undefined;
