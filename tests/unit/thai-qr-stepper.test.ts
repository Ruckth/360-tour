import { describe, expect, it } from "vitest";
import { buildPromptPaySteps } from "@/components/admin/GuestPaymentsSettings";

const baseReadiness = {
  transfer: "needs_account" as const,
  card: "off" as const,
  cardProof: null,
  testMode: null,
  promptpay: "off" as const,
  embeddedPromptpay: "off" as const,
  promptPayProof: null,
  newStayHoldMinutes: 30,
};

describe("buildPromptPaySteps", () => {
  it("stops at Stripe ready when Stripe is not set up, showing detail only on the current step", () => {
    const steps = buildPromptPaySteps({
      readiness: { ...baseReadiness, promptpay: "needs_stripe" },
      trialEmail: null,
    });
    expect(steps.map((s) => s.status)).toEqual(["running", "pending", "pending", "pending", "pending", "pending"]);
    expect(steps.filter((s) => Boolean(s.detail))).toHaveLength(1);
    expect(steps[0].detail).toBeDefined();
  });

  it("stops at Hold 60 min when Stripe is ready but stay hold is below 60 minutes", () => {
    const steps = buildPromptPaySteps({
      readiness: { ...baseReadiness, promptpay: "off", newStayHoldMinutes: 30 },
      trialEmail: "owner@example.com",
    });
    expect(steps.map((s) => s.status)).toEqual(["done", "running", "pending", "pending", "pending", "pending"]);
    expect(steps.filter((s) => Boolean(s.detail))).toHaveLength(1);
    expect(steps[1].detail).toContain("30");
  });

  it("waits for the saved switch: until the server has Thai QR in test, it is not on for anyone", () => {
    const steps = buildPromptPaySteps({ readiness: { ...baseReadiness, promptpay: "off", newStayHoldMinutes: 60 }, trialEmail: "owner@example.com" });
    expect(steps.map((s) => s.status)).toEqual(["done", "done", "running", "pending", "pending", "pending"]);
    expect(steps[2]).toMatchObject({ title: "On for your own email", detail: "Switch Thai QR on above and save. Only stays booked with owner@example.com see it." });
  });

  it("marks Pay/Refund running during trial without proof, Confirm running with valid proof, and all done when live", () => {
    const trialNoProof = buildPromptPaySteps({
      readiness: { ...baseReadiness, promptpay: "trial", newStayHoldMinutes: 60 },
      trialEmail: "owner@example.com",
    });
    expect(trialNoProof.map((s) => s.status)).toEqual(["done", "done", "done", "running", "pending", "pending"]);
    // How to test is said in full under the steps.
    expect(trialNoProof.filter((s) => Boolean(s.detail))).toHaveLength(0);

    const proof = { paymentIntentId: "pi_1", apiVersion: "2025-06-30.basil", amountMinor: 20000, provedAt: 1, confirmedAt: null, staleVersion: null };
    const readyToConfirm = buildPromptPaySteps({
      readiness: { ...baseReadiness, promptpay: "trial", newStayHoldMinutes: 60, promptPayProof: proof },
      trialEmail: "owner@example.com",
    });
    expect(readyToConfirm.map((s) => s.status)).toEqual(["done", "done", "done", "done", "done", "running"]);
    expect(readyToConfirm.filter((s) => Boolean(s.detail))).toHaveLength(1);

    const stale = buildPromptPaySteps({
      readiness: { ...baseReadiness, promptpay: "trial", newStayHoldMinutes: 60, promptPayProof: { ...proof, staleVersion: "2026-11-18.endive" } },
      trialEmail: "owner@example.com",
    });
    expect(stale.map((s) => s.status)).toEqual(["done", "done", "done", "running", "pending", "pending"]);
    // Confirmed before the new webhook version: in test again, so neither paid nor confirmed.
    const confirmedThenStale = buildPromptPaySteps({
      readiness: { ...baseReadiness, promptpay: "trial", newStayHoldMinutes: 60, promptPayProof: { ...proof, confirmedAt: 2, staleVersion: "2026-11-18.endive" } },
      trialEmail: "owner@example.com",
    });
    expect(confirmedThenStale.map((s) => s.status)).toEqual(["done", "done", "done", "running", "pending", "pending"]);

    const live = buildPromptPaySteps({
      readiness: { ...baseReadiness, promptpay: "on", newStayHoldMinutes: 60, promptPayProof: { ...proof, confirmedAt: 2 } },
      trialEmail: "owner@example.com",
    });
    expect(live.every((s) => s.status === "done")).toBe(true);
    expect(live.filter((s) => Boolean(s.detail))).toHaveLength(0);
  });
});
