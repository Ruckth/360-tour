// @vitest-environment edge-runtime

import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { appointmentBaseline, appointmentPresetPreferences, appointmentQuestionCatalog, effectiveIntakeFields } from "./shared/intakeCatalog";
import { validateIntakeAnswers, validateIntakeFields } from "./shared/intakeRules";
import { asTestOwner, seedTestBranch } from "./testing/staff.test-support";
import { resolveAppointmentIntake, resolvePropertyIntake } from "./settings/model";

const modules = import.meta.glob("./**/*.ts");
const profiles = api.settings.intakeProfiles;

async function setup() {
  const t = convexTest(schema, modules);
  const actor = await asTestOwner(t, { emailVerified: true, email: "owner@example.com", tokenIdentifier: "issuer|owner" });
  const data = await t.run(async (ctx) => {
    const service = await ctx.db.insert("services", {
      slug: "airport-transfer", name: "Airport transfer", description: "", category: "Arrival", durationMin: 60,
      bufferMin: 0, price: 100_000, currency: "THB", staffIds: [], status: "active", createdAt: 0, updatedAt: 0,
    });
    const property = await ctx.db.insert("properties", {
      slug: "test-villa", name: "Test Villa", tagline: "", description: "", pricePerNight: 200_000, currency: "THB",
      maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 100, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: "active",
    });
    return { service, property };
  });
  return { t, actor, ...data };
}

describe("published intake profiles", () => {
  it("races two editors, keeps immutable versions and allows restoring inheritance", async () => {
    const { t, actor, service } = await setup();
    const initial = await actor.query(profiles.getAppointmentDefaults, {});
    expect((await t.run((ctx) => resolveAppointmentIntake(ctx, { _id: service, slug: "airport-transfer" }))).fields).toEqual([]);
    const staleService = (await actor.query(profiles.getServiceProfile, { serviceId: service }))!;
    const changes = {
      expectedRevision: initial.revision,
      preferences: { meetingLocation: "required" as const },
      placements: { meetingLocation: "deskBeforeService" as const },
    };
    const results = await Promise.allSettled([
      actor.mutation(profiles.publishAppointmentDefaults, changes),
      actor.mutation(profiles.publishAppointmentDefaults, { ...changes, preferences: { meetingLocation: "optional" } }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: { data: { code: "INTAKE_PROFILE_CONFLICT" } },
    });

    await expect(actor.mutation(profiles.publishServiceProfile, {
      serviceId: service, expectedRevision: staleService.revision, preferences: staleService.preset, placements: {},
    })).rejects.toMatchObject({ data: { code: "INTAKE_PROFILE_CONFLICT" } });
    const inherited = (await actor.query(profiles.getServiceProfile, { serviceId: service }))!;
    await actor.mutation(profiles.publishServiceProfile, {
      serviceId: service, expectedRevision: inherited.revision, preferences: { meetingLocation: "off" }, placements: {},
    });
    const changed = (await actor.query(profiles.getServiceProfile, { serviceId: service }))!;
    expect(changed.preferences).toEqual({ meetingLocation: "off" });
    await actor.mutation(profiles.publishServiceProfile, {
      serviceId: service, expectedRevision: changed.revision, preferences: {}, placements: {},
    });
    expect((await actor.query(profiles.getServiceProfile, { serviceId: service }))?.preferences).toEqual({});
    const history = await t.run(async (ctx) => ctx.db.query("intakeProfileRevisions").withIndex("by_target", (q) => q.eq("target", `service:${service}`)).collect());
    expect(history.map(({ preferences }) => preferences)).toEqual([{ meetingLocation: "off" }, {}]);
    const resolved = await t.run(async (ctx) => resolveAppointmentIntake(ctx, { _id: service, slug: "airport-transfer" }));
    expect(resolved.fields).toContainEqual(expect.objectContaining({ key: "meetingLocation", stage: "beforeService", audience: ["desk"] }));
    expect(resolved.fields.some((field) => field.key === "pickup")).toBe(false);
    const ready = (await actor.query(profiles.getServiceProfile, { serviceId: service }))!;
    await actor.mutation(profiles.publishServiceProfile, {
      serviceId: service, expectedRevision: ready.revision, preferences: ready.preset, placements: {},
    });
    const optedIn = await t.run((ctx) => resolveAppointmentIntake(ctx, { _id: service, slug: "airport-transfer" }));
    expect(optedIn.fields).toContainEqual(expect.objectContaining({ key: "pickup", required: true }));
  });

  it("rejects unauthorized and sensitive question writes without changing the published profile", async () => {
    const { t, actor, service } = await setup();
    await t.run(async (ctx) => ctx.db.insert("staffGrants", {
      role: "manager", branchIds: [await seedTestBranch(ctx)], email: "manager@example.com", tokenIdentifier: "issuer|manager",
      createdAt: 0, updatedAt: 0, updatedByEmail: "owner@example.com",
    }));
    const manager = t.withIdentity({ emailVerified: true, email: "manager@example.com", tokenIdentifier: "issuer|manager" });
    const current = (await actor.query(profiles.getServiceProfile, { serviceId: service }))!;
    const draft = { serviceId: service, expectedRevision: current.revision, preferences: {}, placements: {} };
    await expect(manager.mutation(profiles.publishServiceProfile, draft)).rejects.toThrow("Not authorized");
    await expect(actor.mutation(profiles.publishServiceProfile, { ...draft, preferences: { documentNumber: "required" } })).rejects.toThrow("approved catalog");
    await expect(actor.mutation(profiles.publishServiceProfile, { ...draft, preferences: current.preset, placements: { airport: "deskBeforeService" } })).rejects.toThrow("Invalid condition");
    expect(await actor.query(profiles.getServiceProfile, { serviceId: service })).toEqual(current);
  });

  it("requires an explicit arrival policy and valid scanner choices", async () => {
    const { t, actor, property } = await setup();
    const current = (await actor.query(profiles.getPropertyProfile, { propertyId: property }))!;
    expect(current.policy.enabled).toBe(false);
    await expect(actor.mutation(profiles.publishPropertyProfile, {
      propertyId: property, expectedRevision: current.revision, preferences: {}, policy: current.policy,
    })).resolves.toBe(current.revision);
    const policy = { ...current.policy, enabled: true, notice: "Used to register the people staying at this villa." };
    const draft = { propertyId: property, expectedRevision: current.revision, preferences: {}, policy };
    await expect(actor.mutation(profiles.publishPropertyProfile, { ...draft,
      policy: { ...policy, scanner: { enabled: true, documents: [] } },
    })).rejects.toThrow("at least one accepted scanner document");
    await expect(actor.mutation(profiles.publishPropertyProfile, { ...draft, preferences: { legalName: "off" } })).rejects.toThrow("required for registration");
    await actor.mutation(profiles.publishPropertyProfile, { ...draft, preferences: { dateOfBirth: "optional" } });
    const saved = await t.run((ctx) => resolvePropertyIntake(ctx, property));
    expect(saved).toMatchObject({ enabled: true, scanner: { enabled: false, documents: [] } });
    expect(saved.fields).toContainEqual(expect.objectContaining({ key: "dateOfBirth", visibility: "restricted" }));
  });
});

describe("approved intake rule validation", () => {
  it("rejects hidden answers and invalid values while accepting airport drop-off without an arrival flight", () => {
    const fields = effectiveIntakeFields(appointmentQuestionCatalog("airport-transfer"), appointmentBaseline("airport-transfer", {}), appointmentPresetPreferences("airport-transfer"));
    const answers = { party: 2, pickup: " Villa ", drop: "Airport", airport: false };
    expect(validateIntakeAnswers(fields, "booking", "chat", answers)).toEqual({ ...answers, pickup: "Villa" });
    expect(() => validateIntakeAnswers(fields, "booking", "desk", { ...answers, flight: "PG123" })).toThrow("do not apply");
    expect(() => validateIntakeAnswers(fields, "booking", "desk", { ...answers, party: 1.5 })).toThrow("valid answer");
    expect(() => validateIntakeFields(fields.map((field) => field.key === "airport"
      ? { ...field, condition: { key: "flight", equals: "PG123" } } : field))).toThrow("Invalid condition");
  });
});
