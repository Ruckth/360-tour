import { afterEach, describe, expect, it, vi } from "vitest";
import { dateTimeBadgeLabel, dateTimeInputToMillis } from "@/components/admin/admin-chat-filters";

afterEach(() => { vi.unstubAllEnvs(); });

describe("chat date filter (A04: 215)", () => {
  it("reads typed times as resort time wherever the device is", () => {
    for (const zone of ["America/New_York", "Europe/London", "Asia/Tokyo"]) {
      vi.stubEnv("TZ", zone);
      expect(dateTimeInputToMillis("2026-12-01T09:00")).toBe(Date.parse("2026-12-01T02:00:00Z"));
      expect(dateTimeInputToMillis("2026-12-01T09:00", "end")).toBe(Date.parse("2026-12-01T02:00:59.999Z"));
      expect(dateTimeBadgeLabel("2026-12-01T09:00")).toContain("09:00");
    }
    expect(dateTimeInputToMillis("")).toBeUndefined();
    expect(dateTimeInputToMillis("not a time")).toBeUndefined();
  });
});
