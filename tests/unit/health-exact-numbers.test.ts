import { describe, expect, it } from "vitest";
import { exactDifference, exactNumber } from "convex/shared/healthResults";
import { change } from "@/components/admin/customer-visit/health/ui/common";

describe("results are shown with their own digits", () => {
  it("never rounds a small result away or calls two of them the same", () => {
    expect([0.0049, 0.001, 5.1, 250000, 1e-7, -0.25].map(exactNumber)).toEqual(["0.0049", "0.001", "5.1", "250000", "0.0000001", "-0.25"]);
    expect(exactNumber(exactDifference(0.0049, 0.001))).toBe("0.0039");
    expect(exactDifference(0.3, 0.1)).toBe(0.2);
    expect(change(0.0049, 0.001, "2026-09-14")).toMatch(/^0\.0039 higher than /);
    expect(change(0.0049, 0.0049, "2026-09-14")).toMatch(/^Same as /);
    expect(change(0.0049, 0.005, "2026-09-14")).toMatch(/^0\.0001 lower than /);
  });
});
