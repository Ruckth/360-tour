import { describe, expect, it } from "vitest";
import crons from "convex/crons";

const jobs = (crons as unknown as { crons: Record<string, { name: string; args: unknown[]; schedule: Record<string, unknown> }> }).crons;

describe("convex/crons.ts (WIRE-1a safety nets)", () => {
  it.each([
    ["close due transfer checks", "bookings/transferChecks:closeDueChecks", { type: "interval", minutes: 15 }],
    ["purge expired trip links", "bookings/trip:purgeExpiredTripLinks", { type: "cron", cron: "30 3 * * *" }],
    ["sweep trip link deliveries", "bookings/tripRecovery:sweepDeliveries", { type: "interval", minutes: 30 }],
  ])("runs %s", (label, name, schedule) => {
    expect(jobs[label]).toEqual({ name, args: [{}], schedule });
  });
});
