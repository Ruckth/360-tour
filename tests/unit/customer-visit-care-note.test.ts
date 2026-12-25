// @vitest-environment edge-runtime
import rateLimiter from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../../convex/_generated/api";
import schema from "../../convex/schema";
import { onClock } from "../support/stock-clock";
import { VISIT_NOW, VISIT_PEOPLE } from "../support/visit-people";
import { giveVisitLists, seedVisit, visitIdentity } from "../support/visit-seed";

const modules = import.meta.glob("/convex/**/*.ts");
afterEach(() => { vi.unstubAllEnvs(); });

// Seeded: about 5.5 s alone.
it("shows the notes of past visits only to someone with care, and their body maps to treat as well", { timeout: 60_000 }, async () => {
  const t = convexTest(schema, modules);
  rateLimiter.register(t);
  const clock = { now: 0 };
  await onClock(clock, async () => {
    const ids = await seedVisit(t, clock, "day");
    await giveVisitLists(t);
    clock.now = VISIT_NOW;
    vi.stubEnv("CUSTOMER_VISIT_ENABLED", "true");
    const history = () => t.withIdentity(visitIdentity("therapist")).query(api.visits.care.history, { customerId: ids.customers.nicha, limit: 20 });
    const withCare = (await history()).visits;
    expect(withCare.some((visit) => visit.note)).toBe(true);
    await t.run(async (ctx) => {
      const grant = (await ctx.db.query("staffGrants").withIndex("by_email", (q) => q.eq("email", VISIT_PEOPLE.therapist.email)).unique())!;
      await ctx.db.patch(grant._id, { customerAccess: ["treat"] });
    });
    const without = (await history()).visits;
    expect(without.filter((visit) => visit.map)).not.toHaveLength(0);
    expect(without.filter((visit) => visit.note)).toEqual([]);
  });
});
