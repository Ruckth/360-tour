import { ConvexError, v } from "convex/values";
import type { MutationCtx } from "../_generated/server";
import { staffMutation, staffQuery } from "../auth/model";
import {
  appointmentBaseline, appointmentPresetPreferences, baselineAppointmentPlacements, commonAppointmentQuestions, changedIntakePreferences, effectiveIntakeFields,
  intakePlacementsValidator, intakePreferencesValidator, propertyIntakePolicyValidator, type IntakePlacements, type IntakePreferences, type PropertyIntakePolicy,
} from "../shared/intakeCatalog";
import { intakeDocumentTypeValidator, intakeFieldValidator, validateIntakeFields, type IntakeField } from "../shared/intakeRules";
import {
  appointmentDefaultsTarget, latestIntakeRevision, profileRevision, propertyTarget,
  qualifiedScannerDocuments, readAppointmentProfile, readPropertyProfile, serviceTarget,
} from "./intakeProfileStore";

const draft = { expectedRevision: v.string(), preferences: intakePreferencesValidator };
const appointmentDraft = { ...draft, placements: intakePlacementsValidator };
const view = {
  revision: v.string(), catalog: v.array(intakeFieldValidator), baseline: intakePreferencesValidator, preferences: intakePreferencesValidator,
};

const appointmentView = { ...view, baselinePlacements: intakePlacementsValidator, placements: intakePlacementsValidator };

function checkRevision(expectedRevision: string, currentRevision: string) {
  if (expectedRevision !== currentRevision) {
    throw new ConvexError({ code: "INTAKE_PROFILE_CONFLICT", currentRevision, message: "Another editor published new rules." });
  }
}

function checkedPreferences(catalog: IntakeField[], baseline: IntakePreferences, preferences: IntakePreferences, placements?: IntakePlacements) {
  try {
    const changed = changedIntakePreferences(catalog, baseline, preferences);
    validateIntakeFields(effectiveIntakeFields(catalog, baseline, changed, placements));
    return changed;
  } catch (error) {
    throw new ConvexError(error instanceof Error ? error.message : "Invalid guest details.");
  }
}

function checkedPlacements(catalog: IntakeField[], baseline: IntakePlacements, placements: IntakePlacements) {
  const allowed = new Set(catalog.map((field) => field.key));
  if (Object.keys(placements).some((key) => !allowed.has(key))) throw new ConvexError("Choose questions from the approved catalog.");
  return Object.fromEntries(Object.entries(placements).filter(([key, value]) => baseline[key] !== value));
}

async function publish(
  ctx: MutationCtx, target: string, actor: string, data: { preferences: IntakePreferences; placements?: IntakePlacements; propertyPolicy?: PropertyIntakePolicy },
) {
  return ctx.db.insert("intakeProfileRevisions", { target, ...data, effectiveAt: Date.now(), publishedBy: actor });
}

function sameOverrides(a: Record<string, string>, b: Record<string, string>) {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

export const getAppointmentDefaults = staffQuery({
  capability: "manageTeam",
  args: {},
  returns: v.object({ ...appointmentView, services: v.array(v.object({ id: v.id("services"), name: v.string(), overrides: intakePreferencesValidator, placements: intakePlacementsValidator })), moreServices: v.boolean() }),
  handler: async (ctx) => {
    const [row, services] = await Promise.all([
      latestIntakeRevision(ctx, appointmentDefaultsTarget),
      ctx.db.query("services").withIndex("by_status", (q) => q.eq("status", "active")).take(101),
    ]);
    const samples = await Promise.all(services.slice(0, 100).map(async ({ _id, name }) => {
      const overrides = await latestIntakeRevision(ctx, serviceTarget(_id));
      return { id: _id, name, overrides: overrides?.preferences ?? {}, placements: overrides?.placements ?? {} };
    }));
    return { revision: profileRevision(row), catalog: commonAppointmentQuestions, baseline: appointmentBaseline("", {}),
      baselinePlacements: baselineAppointmentPlacements(commonAppointmentQuestions), placements: row?.placements ?? {},
      preferences: row?.preferences ?? {}, services: samples, moreServices: services.length > 100 };
  },
});

export const publishAppointmentDefaults = staffMutation({
  capability: "manageTeam",
  args: appointmentDraft,
  returns: v.string(),
  handler: async (ctx, { expectedRevision, preferences, placements }) => {
    const current = await latestIntakeRevision(ctx, appointmentDefaultsTarget);
    const revision = profileRevision(current);
    checkRevision(expectedRevision, revision);
    const changed = checkedPreferences(commonAppointmentQuestions, appointmentBaseline("", {}), preferences, placements);
    const nextPlacements = checkedPlacements(commonAppointmentQuestions, baselineAppointmentPlacements(commonAppointmentQuestions), placements);
    return sameOverrides(current?.preferences ?? {}, changed) && sameOverrides(current?.placements ?? {}, nextPlacements) ? revision :
      await publish(ctx, appointmentDefaultsTarget, ctx.staff.email, { preferences: changed, placements: nextPlacements });
  },
});

export const getServiceProfile = staffQuery({
  capability: "manageTeam",
  args: { serviceId: v.id("services") },
  returns: v.union(v.object({ ...appointmentView, preset: intakePreferencesValidator }), v.null()),
  handler: async (ctx, { serviceId }) => {
    const service = await ctx.db.get(serviceId);
    if (!service || service.status !== "active") return null;
    return { ...await readAppointmentProfile(ctx, service), preset: appointmentPresetPreferences(service.slug) };
  },
});

export const publishServiceProfile = staffMutation({
  capability: "manageTeam",
  args: { ...appointmentDraft, serviceId: v.id("services") },
  returns: v.null(),
  handler: async (ctx, { expectedRevision, preferences, placements, serviceId }) => {
    const service = await ctx.db.get(serviceId);
    if (!service || service.status !== "active") throw new ConvexError("Service is unavailable.");
    const current = await readAppointmentProfile(ctx, service);
    checkRevision(expectedRevision, current.revision);
    const nextPlacements = checkedPlacements(current.catalog, current.baselinePlacements, placements);
    const changed = checkedPreferences(current.catalog, current.baseline, preferences, { ...current.baselinePlacements, ...nextPlacements });
    if (!sameOverrides(current.preferences, changed) || !sameOverrides(current.placements, nextPlacements)) {
      await publish(ctx, serviceTarget(serviceId), ctx.staff.email, { preferences: changed, placements: nextPlacements });
    }
    return null;
  },
});

export const getPropertyProfile = staffQuery({
  capability: "manageTeam",
  args: { propertyId: v.id("properties") },
  returns: v.union(v.object({ ...view, policy: propertyIntakePolicyValidator, qualifiedScannerDocuments: v.array(intakeDocumentTypeValidator) }), v.null()),
  handler: async (ctx, { propertyId }) => {
    const property = await ctx.db.get(propertyId);
    if (!property || property.status === "archived") return null;
    return { ...await readPropertyProfile(ctx, propertyId), qualifiedScannerDocuments: property.status === "active" ? qualifiedScannerDocuments(propertyId) : [] };
  },
});

export const publishPropertyProfile = staffMutation({
  capability: "manageTeam",
  args: { ...draft, propertyId: v.id("properties"), policy: propertyIntakePolicyValidator },
  returns: v.string(),
  handler: async (ctx, { expectedRevision, preferences, propertyId, policy }) => {
    const property = await ctx.db.get(propertyId);
    if (!property || property.status === "archived") throw new ConvexError("Villa is unavailable.");
    const current = await readPropertyProfile(ctx, propertyId);
    checkRevision(expectedRevision, current.revision);
    const notice = policy.notice.trim();
    if (notice.length > 1000 || (policy.enabled && !notice)) throw new ConvexError("Enter a guest notice of up to 1,000 characters.");
    if (!Number.isInteger(policy.retentionDays) || policy.retentionDays < 1 || policy.retentionDays > 365) {
      throw new ConvexError("Choose a retention period from 1 to 365 days.");
    }
    const documents = [...new Set(policy.scanner.documents)].sort();
    if (documents.length !== policy.scanner.documents.length || (policy.scanner.enabled && (!policy.enabled || !documents.length))) {
      throw new ConvexError("Enable manual registration and select at least one accepted scanner document.");
    }
    const nextPolicy = { ...policy, notice, scanner: { ...policy.scanner, documents } };
    const changed = checkedPreferences(current.catalog, current.baseline, preferences);
    if (["legalName", "documentType", "documentNumber"].some((key) => changed[key])) {
      throw new ConvexError("Legal name, document type and document number are required for registration.");
    }
    const previous = current.policy;
    const samePolicy = previous.enabled === nextPolicy.enabled && previous.retentionDays === nextPolicy.retentionDays &&
      previous.notice === notice && previous.scanner.enabled === nextPolicy.scanner.enabled &&
      previous.scanner.documents.length === documents.length && documents.every((document) => previous.scanner.documents.includes(document));
    if (sameOverrides(current.preferences, changed) && samePolicy) return current.revision;
    return await publish(ctx, propertyTarget(propertyId), ctx.staff.email, { preferences: changed, propertyPolicy: nextPolicy });
  },
});
