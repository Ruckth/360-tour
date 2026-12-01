// @vitest-environment edge-runtime

import { convexTest } from "convex-test";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { asTestOwner, seedTestBranch } from "./testing/staff.test-support";
import { DAY_MS } from "./shared/time";
import { scanLatencyBucket } from "./shared/guestDocumentScanMetrics";

const modules = import.meta.glob("./**/*.ts");
const profiles = api.settings.intakeProfiles;
const stats = api.settings.guestDocumentScanStats;

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: "owner@example.com", emailVerified: true });
  const { propertyId, otherPropertyId, branchId } = await t.run(async (ctx) => {
    const basics = {
      tagline: "", description: "", currency: "THB", pricePerNight: 10_000, maxGuests: 3, bedrooms: 1,
      bathrooms: 1, area: 50, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: "active" as const,
    };
    return {
      propertyId: await ctx.db.insert("properties", { ...basics, name: "Test villa", slug: "test-villa" }),
      otherPropertyId: await ctx.db.insert("properties", { ...basics, name: "Other villa", slug: "other-villa" }),
      branchId: await seedTestBranch(ctx),
    };
  });
  const email = "desk@example.com";
  const tokenIdentifier = "issuer|desk";
  await t.run((ctx) => ctx.db.insert("staffGrants", {
    email, tokenIdentifier, role: "manager", branchIds: [branchId], registrationPropertyIds: [propertyId],
    createdAt: 0, updatedAt: 0, updatedByEmail: "owner@example.com",
  }));
  const desk = t.withIdentity({ email, tokenIdentifier, emailVerified: true });
  vi.stubEnv("GUEST_OCR_PILOT_PROPERTY_ID", propertyId);
  vi.stubEnv("GUEST_OCR_QUALIFIED_DOCUMENTS", "passport");
  const current = await owner.query(profiles.getPropertyProfile, { propertyId });
  if (!current) throw new Error("Missing pilot property.");
  await owner.mutation(profiles.publishPropertyProfile, {
    propertyId, expectedRevision: current.revision, preferences: {},
    policy: { enabled: true, retentionDays: 30, notice: "Used to register guests.", scanner: { enabled: true, documents: ["passport"] } },
  });
  return { t, owner, desk, propertyId, otherPropertyId };
}

it("records only aggregate counts by day, reader and device and protects property and owner access", async () => {
  const { t, owner, desk, propertyId, otherPropertyId } = await setup();
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-01T17:15:00Z"));
  const target = { propertyId, document: "passport", device: "touch" } as const;
  const attempt = { type: "attempt", outcome: "applied", latency: "under3s", corrections: ["legalName"] } as const;
  const args = { ...target, event: { ...attempt, corrections: [...attempt.corrections] } };
  await expect(t.mutation(stats.record, args)).rejects.toThrow("Not authenticated");
  await expect(desk.mutation(stats.record, { ...args, propertyId: otherPropertyId })).rejects.toThrow("unavailable");
  await expect(desk.mutation(stats.record, { ...args, document: "thaiId" })).rejects.toThrow("disabled");
  await expect(desk.query(stats.recent, { propertyId })).rejects.toThrow("Not authorized");
  await expect(desk.mutation(stats.record, { ...args, event: { ...attempt, corrections: ["legalName", "legalName"] } })).rejects.toThrow("Invalid scan metrics");
  await expect(desk.mutation(stats.record, { ...args, event: { ...attempt, corrections: ["dateOfBirth"] } })).rejects.toThrow("Invalid scan metrics");
  const unexpectedPayload = { ...args, event: { ...args.event, rawValue: "synthetic-document-value" } };
  await expect(desk.mutation(stats.record, unexpectedPayload)).rejects.toThrow("Validator error");
  expect(await owner.query(stats.recent, { propertyId })).toEqual([]);

  await desk.mutation(stats.record, args);
  await desk.mutation(stats.record, { ...target, event: { type: "manualFallback", reason: "cameraUnavailable" } });
  await desk.mutation(stats.record, { ...target, device: "pointer", event: { type: "attempt", outcome: "timeout", latency: "atLeast10s", corrections: [] } });
  const rows = await owner.query(stats.recent, { propertyId });
  expect(rows).toHaveLength(2);
  expect(rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ day: "2026-12-02", device: "touch", counts: expect.objectContaining({
      attempts: 1, applied: 1, manualFallbacks: 1, corrections: expect.objectContaining({ legalName: 1 }),
      fallbackReasons: expect.objectContaining({ cameraUnavailable: 1 }),
    }) }),
    expect.objectContaining({ device: "pointer", counts: expect.objectContaining({ attempts: 1, timeout: 1 }) }),
  ]));
  expect(Object.keys(rows[0]).sort()).toEqual(["counts", "day", "device", "document"]);
  const stored = await t.run((ctx) => ctx.db.query("guestDocumentScanDaily").collect());
  expect(Object.keys(stored[0]).sort()).toEqual(["_creationTime", "_id", "counts", "day", "device", "document", "propertyId", "slot"]);
});

it("expires daily totals and reuses the same aggregate slot after 30 days", async () => {
  const { t, owner, propertyId } = await setup();
  const start = Date.parse("2026-12-01T04:00:00Z");
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  const target = { propertyId, document: "passport", device: "pointer" } as const;
  await owner.mutation(stats.record, { ...target, event: { type: "attempt", outcome: "cancelled", latency: scanLatencyBucket(4_000), corrections: [] } });
  clock.mockReturnValue(start + 30 * DAY_MS);
  expect(await owner.query(stats.recent, { propertyId })).toEqual([]);
  await owner.mutation(stats.record, { ...target, event: { type: "manualFallback", reason: "other" } });
  expect(await owner.query(stats.recent, { propertyId })).toEqual([expect.objectContaining({
    day: "2026-12-31", counts: expect.objectContaining({ attempts: 0, manualFallbacks: 1 }),
  })]);
  expect(await t.run((ctx) => ctx.db.query("guestDocumentScanDaily").collect())).toHaveLength(1);
  expect([2_999, 3_000, 9_999, 10_000].map(scanLatencyBucket)).toEqual(["under3s", "under10s", "under10s", "atLeast10s"]);
});
