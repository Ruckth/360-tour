import { describe, expect, it } from "vitest";
import crons from "convex/crons";

const jobs = (crons as unknown as { crons: Record<string, { name: string; args: unknown[]; schedule: Record<string, unknown> }> }).crons;

describe("convex/crons.ts (WIRE-1a and WIRE-2a safety nets, voucher expiry)", () => {
  it.each([
    ["close due transfer checks", "bookings/transferChecks:closeDueChecks", { type: "interval", minutes: 15 }],
    ["purge expired trip links", "bookings/trip:purgeExpiredTripLinks", { type: "cron", cron: "30 3 * * *" }],
    ["sweep trip link deliveries", "bookings/tripRecovery:sweepDeliveries", { type: "interval", minutes: 30 }],
    ["sweep online bill payments", "pos/onlinePayments:sweep", { type: "interval", minutes: 10 }],
    ["purge expired pay links", "pos/guestPay:purgeExpiredPayGrants", { type: "cron", cron: "45 3 * * *" }],
    ["purge expired receipt links", "pos/receiptLinks:purgeExpired", { type: "cron", cron: "55 3 * * *" }],
    ["expire gift vouchers", "pos/vouchers:expireVouchers", { type: "cron", cron: "2 17 * * *" }],
    ["send due notifications", "notifications/run:tick", { type: "interval", minutes: 10 }],
    ["tell owners a month is ready", "notifications/staff:monthEnd", { type: "cron", cron: "0 2 * * *" }],
    ["sweep guest email deliveries", "bookings/guestEmailDelivery:sweep", { type: "interval", minutes: 30 }],
  ])("runs %s", (label, name, schedule) => {
    expect(jobs[label]).toEqual({ name, args: [{}], schedule });
  });
});
