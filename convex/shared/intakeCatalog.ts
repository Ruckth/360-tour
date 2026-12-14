import { v, type Infer } from "convex/values";
import { intakeDocumentTypeValidator, type IntakeField } from "./intakeRules";
import { refuse } from "./refuse";

const PROFILES_VERSION = "v2";
export const intakeCatalogVersion = PROFILES_VERSION;

export const intakePreferenceValidator = v.union(v.literal("off"), v.literal("optional"), v.literal("required"));
export const intakePreferencesValidator = v.record(v.string(), intakePreferenceValidator);
export type IntakePreference = Infer<typeof intakePreferenceValidator>;
export type IntakePreferences = Infer<typeof intakePreferencesValidator>;

export const intakePlacementValidator = v.union(v.literal("booking"), v.literal("beforeService"), v.literal("deskBeforeService"));
export const intakePlacementsValidator = v.record(v.string(), intakePlacementValidator);
export type IntakePlacement = Infer<typeof intakePlacementValidator>;
export type IntakePlacements = Infer<typeof intakePlacementsValidator>;

export const propertyIntakePolicyValidator = v.object({
  enabled: v.boolean(),
  retentionDays: v.number(),
  notice: v.string(),
  scanner: v.object({ enabled: v.boolean(), documents: v.array(intakeDocumentTypeValidator) }),
});
export type PropertyIntakePolicy = Infer<typeof propertyIntakePolicyValidator>;

function appointment(
  key: string, label: string, purpose: string, type: IntakeField["type"] = "text",
  extra: Partial<Pick<IntakeField, "required" | "choices" | "stage" | "audience" | "condition" | "fulfillmentAudience">> = {},
): IntakeField {
  return { key, label, purpose, type, required: false, subject: "activity", visibility: "standard", fulfillmentAudience: "assigned",
    stage: "booking", audience: ["desk", "chat", "guest"], ...extra };
}

const transfer = [
  appointment("party", "Passenger count", "Reserve enough seats.", "count", { required: true }),
  appointment("pickup", "Pickup point", "Give the driver the pickup location.", "text", { required: true }),
  appointment("drop", "Drop-off point", "Give the driver the destination.", "text", { required: true }),
  appointment("airport", "Pickup at airport?", "Determine whether flight tracking applies.", "boolean", { required: true }),
  appointment("flight", "Arrival flight number", "Help the driver track the flight.", "text", { condition: { key: "airport", equals: true } }),
  appointment("seat", "Child seat request", "Help the driver prepare a suitable seat."),
];
export const chefMenuPrivacy = "Use menu preferences for menu choices. Offer a private callback for allergy or health concerns.";

const chef = [
  appointment("diners", "Diner count", "Plan portions.", "count", { required: true }),
  appointment("villa", "Villa or meeting location", "Tell the chef where to meet the party.", "text", { required: true }),
  appointment("menu", "Menu preference", "Plan the menu."),
  appointment("callback", "Private callback requested?", "Arrange a private conversation before the dinner.", "boolean", { fulfillmentAudience: "desk" }),
];
const pressure = [appointment("pressure", "Pressure preference", "Help the therapist prepare.", "choice",
  { stage: "beforeService", audience: ["desk", "guest"], choices: ["Gentle", "Medium", "Firm", "Discuss on arrival"] })];
const scent = [appointment("scent", "Scent preference", "Help the therapist prepare.", "choice",
  { stage: "beforeService", audience: ["desk", "guest"], choices: ["Unscented", "Lemongrass", "Discuss on arrival"] })];
const yoga = [
  appointment("place", "Preferred location", "Help the instructor prepare the space."),
  appointment("level", "Experience level", "Help the instructor prepare the session.", "choice",
    { choices: ["First session", "Some experience", "Regular practice"] }),
];
const tour = [
  appointment("tourParty", "Party size", "Reserve enough seats.", "count", { required: true }),
  appointment("meeting", "Meeting point", "Tell the guide where to meet the party.", "text", { required: true }),
  appointment("stops", "Preferred stops", "Help the guide plan the route."),
];
const presets = new Map([
  ["airport-transfer", transfer], ["private-chef-dinner", chef], ["chef-bbq", chef],
  ["thai-massage", pressure], ["aromatherapy", scent], ["aroma-massage", scent],
  ["private-yoga", yoga], ["sunrise-yoga", yoga], ["island-day-tour", tour], ["island-tour", tour],
]);

export const commonAppointmentQuestions = [
  appointment("meetingLocation", "Meeting location", "Help the team find the party."),
  appointment("prepareSupplies", "Prepare supplies?", "Help the team set up in advance.", "boolean"),
  appointment("equipmentCount", "Equipment count", "Prepare enough equipment.", "count"),
  appointment("setting", "Preferred setting", "Help the team prepare the space.", "choice", { choices: ["Indoor", "Outdoor", "No preference"] }),
  appointment("preferredDate", "Preferred date", "Record an alternate date if the guest has one.", "date", { fulfillmentAudience: "desk" }),
];

const STAY_ADD_ON_QUESTION_KEYS = ["menu", "diners", "setting", "prepareSupplies"] as const;
const stayAddOnQuestionSource = new Map(
  [...chef, ...commonAppointmentQuestions].map((field) => [field.key, field]),
);

/** Approved stay add-on guest questions (D5: picked from the catalogue, no free-form question builder). */
export const stayAddOnQuestionCatalog: IntakeField[] = STAY_ADD_ON_QUESTION_KEYS.map((key) => {
  const field = stayAddOnQuestionSource.get(key);
  if (!field) {
    // invariant-only — static key lookup in module-scoped intake catalog
    throw new Error(`Missing intake question definition: ${key}`);
  }
  return { ...field, required: false };
});

export const stayAddOnQuestionBaseline: IntakePreferences = Object.fromEntries(
  stayAddOnQuestionCatalog.map((field) => [field.key, "off" as const]),
);

export function appointmentQuestionCatalog(slug: string) {
  return [...commonAppointmentQuestions, ...(presets.get(slug) ?? [])];
}

export function appointmentPresetPreferences(slug: string): IntakePreferences {
  return Object.fromEntries((presets.get(slug) ?? []).map((field) => [field.key, field.required ? "required" : "optional"]));
}

export function appointmentBaseline(slug: string, defaults: IntakePreferences): IntakePreferences {
  return { ...Object.fromEntries(appointmentQuestionCatalog(slug).map((field) => [field.key, "off" as const])), ...defaults };
}

function registration(key: string, label: string, type: IntakeField["type"], required = false): IntakeField {
  return { key, label, type, required, purpose: "Register the arriving occupant.", subject: "occupant", stage: "arrival",
    audience: ["registration"], visibility: "restricted" };
}

export const arrivalQuestionCatalog = [
  registration("legalName", "Legal name", "text", true),
  { ...registration("documentType", "Document type", "choice", true), choices: ["thaiId", "passport"] },
  registration("documentNumber", "Document number", "text", true),
  registration("nationality", "Nationality", "text"),
  registration("dateOfBirth", "Date of birth", "date"),
];

export const arrivalBaseline: IntakePreferences = { legalName: "required", documentType: "required", documentNumber: "required", nationality: "optional", dateOfBirth: "off" };

export const defaultPropertyIntakePolicy: PropertyIntakePolicy = {
  enabled: false, retentionDays: 30, notice: "", scanner: { enabled: false, documents: [] },
};

export const appointmentLockedContact = ["Contact name", "Reachable phone"];

export function baselineAppointmentPlacements(catalog: IntakeField[]): IntakePlacements {
  return Object.fromEntries(catalog.map((field) => [field.key, field.stage === "beforeService" ? "beforeService" : "booking"]));
}

export function effectiveIntakeFields(catalog: IntakeField[], baseline: IntakePreferences, overrides: IntakePreferences = {}, placements: IntakePlacements = {}) {
  const preferences = { ...baseline, ...overrides };
  const byKey = new Map(catalog.map((field) => [field.key, field]));
  function enabled(field: IntakeField, visited: Set<string>): boolean {
    if (visited.has(field.key) || !preferences[field.key] || preferences[field.key] === "off") return false;
    if (!field.condition) return true;
    const parent = byKey.get(field.condition.key);
    if (!parent) return false;
    visited.add(field.key);
    return enabled(parent, visited);
  }
  return catalog.filter((field) => enabled(field, new Set())).map((field): IntakeField => {
    const placement = placements[field.key];
    const question = { ...field, required: preferences[field.key] === "required" };
    if (!placement || field.subject !== "activity") return question;
    switch (placement) {
      case "booking": return { ...question, stage: "booking", audience: ["desk", "chat", "guest"] };
      case "beforeService": return { ...question, stage: "beforeService", audience: ["desk", "guest"] };
      case "deskBeforeService": return { ...question, stage: "beforeService", audience: ["desk"], fulfillmentAudience: "desk" };
    }
  });
}

export function changedIntakePreferences(catalog: IntakeField[], baseline: IntakePreferences, preferences: IntakePreferences) {
  const allowed = new Set(catalog.map((field) => field.key));
  if (Object.keys(preferences).some((key) => !allowed.has(key))) refuse("refused", "Choose questions from the approved catalog.");
  return Object.fromEntries(Object.entries(preferences).filter(([key, value]) => baseline[key] !== value));
}
