import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import {
  appointmentBaseline, appointmentQuestionCatalog, arrivalBaseline, arrivalQuestionCatalog, baselineAppointmentPlacements,
  defaultPropertyIntakePolicy, effectiveIntakeFields, intakeCatalogVersion,
} from "../shared/intakeCatalog";
import type { IntakeDocumentType } from "../shared/intakeRules";

export const appointmentDefaultsTarget = "appointment";
export const serviceTarget = (id: Id<"services">) => `service:${id}`;
export const propertyTarget = (id: Id<"properties">) => `property:${id}`;

export async function latestIntakeRevision(ctx: QueryCtx, target: string) {
  return ctx.db.query("intakeProfileRevisions").withIndex("by_target", (q) => q.eq("target", target)).order("desc").first();
}

export function profileRevision(row: Doc<"intakeProfileRevisions"> | null) {
  return row?._id ?? intakeCatalogVersion;
}

export async function readAppointmentProfile(ctx: QueryCtx, service: Pick<Doc<"services">, "_id" | "slug">) {
  const [defaults, overrides] = await Promise.all([
    latestIntakeRevision(ctx, appointmentDefaultsTarget),
    latestIntakeRevision(ctx, serviceTarget(service._id)),
  ]);
  const catalog = appointmentQuestionCatalog(service.slug);
  return {
    revision: [intakeCatalogVersion, profileRevision(defaults), profileRevision(overrides), service.slug].join(":"),
    catalog,
    baselinePlacements: { ...baselineAppointmentPlacements(catalog), ...defaults?.placements },
    placements: overrides?.placements ?? {},
    baseline: appointmentBaseline(service.slug, defaults?.preferences ?? {}),
    preferences: overrides?.preferences ?? {},
  };
}

export async function resolveAppointmentIntake(ctx: QueryCtx, service: Pick<Doc<"services">, "_id" | "slug">) {
  const profile = await readAppointmentProfile(ctx, service);
  const fields = effectiveIntakeFields(profile.catalog, profile.baseline, profile.preferences, { ...profile.baselinePlacements, ...profile.placements });
  return { revision: profile.revision, fields };
}

export async function readPropertyProfile(ctx: QueryCtx, propertyId: Id<"properties">) {
  const row = await latestIntakeRevision(ctx, propertyTarget(propertyId));
  return {
    revision: profileRevision(row),
    catalog: arrivalQuestionCatalog,
    baseline: arrivalBaseline,
    preferences: row?.preferences ?? {},
    policy: row?.propertyPolicy ?? defaultPropertyIntakePolicy,
  };
}

// Operations qualifies one villa and specific reader types per deployment.
export function qualifiedScannerDocuments(propertyId: Id<"properties">): IntakeDocumentType[] {
  if (process.env.GUEST_OCR_PILOT_PROPERTY_ID !== propertyId) return [];
  const configured = new Set(process.env.GUEST_OCR_QUALIFIED_DOCUMENTS?.split(",").map(value => value.trim()));
  const supported: IntakeDocumentType[] = ["passport", "thaiId"];
  return supported.filter(document => configured.has(document));
}

export async function resolvePropertyIntake(ctx: QueryCtx, propertyId: Id<"properties">) {
  const [profile, property] = await Promise.all([readPropertyProfile(ctx, propertyId), ctx.db.get(propertyId)]);
  const { revision, catalog, baseline, preferences, policy } = profile;
  const qualified = property?.status === "active" ? qualifiedScannerDocuments(propertyId) : [];
  const documents = policy.enabled && policy.scanner.enabled
    ? policy.scanner.documents.filter(document => qualified.includes(document)) : [];
  return {
    revision,
    fields: effectiveIntakeFields(catalog, baseline, preferences),
    ...policy,
    scanner: { enabled: documents.length > 0, documents },
  };
}
