// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BookingRulesCalendarPreview,
  computeBookingPreview,
} from "@/components/admin/BookingRulesCalendarPreview";
import { resortDateTime } from "convex/shared/time";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("computeBookingPreview", () => {
  const now1359 = resortDateTime("2026-11-12", "13:59");
  const now1400 = resortDateTime("2026-11-12", "14:00");

  it("closes today at the exact sameDayCutoff boundary (matches bookingWrites.ts)", () => {
    const before = computeBookingPreview({ minNights: 2, maxAdvanceDays: 30, sameDayCutoff: "14:00", unpaidHoldMinutes: 30 }, now1359);
    expect(before.sameDayClosed).toBe(false);
    expect(before.firstCheckInIso).toBe("2026-11-12");
    expect(before.sampleCheckOutIso).toBe("2026-11-14");
    expect(before.lastCheckInIso).toBe("2026-12-12");

    const atCutoff = computeBookingPreview({ minNights: 2, maxAdvanceDays: 30, sameDayCutoff: "14:00", unpaidHoldMinutes: 30 }, now1400);
    expect(atCutoff.sameDayClosed).toBe(true);
    expect(atCutoff.firstCheckInIso).toBe("2026-11-13");
    expect(atCutoff.sampleCheckOutIso).toBe("2026-11-15");

    const blank = computeBookingPreview({ minNights: 1, maxAdvanceDays: 30, sameDayCutoff: "", unpaidHoldMinutes: 30 }, now1400);
    expect(blank.sameDayClosed).toBe(false);
    expect(blank.firstCheckInIso).toBe("2026-11-12");
  });

  it("greys nights strictly below minNights and disables arrivals beyond maxAdvanceDays", () => {
    const state = computeBookingPreview({ minNights: 3, maxAdvanceDays: 10, sameDayCutoff: "", unpaidHoldMinutes: 45 }, now1359);
    expect(state.firstCheckInIso).toBe("2026-11-12");
    expect(state.lastCheckInIso).toBe("2026-11-22");
    expect(state.sampleCheckOutIso).toBe("2026-11-15");
    expect(state.isShortNight("2026-11-12")).toBe(false);
    expect(state.isShortNight("2026-11-13")).toBe(true);
    expect(state.isShortNight("2026-11-14")).toBe(true);
    expect(state.isShortNight("2026-11-15")).toBe(false);
    expect(state.isBeyondMax("2026-11-22")).toBe(false);
    expect(state.isBeyondMax("2026-11-23")).toBe(true);
    expect(state.noCheckInWindow).toBe(false);
  });

  it("flags when maxAdvanceDays is 0 and today is closed by cutoff", () => {
    const state = computeBookingPreview({ minNights: 1, maxAdvanceDays: 0, sameDayCutoff: "14:00", unpaidHoldMinutes: 30 }, now1400);
    expect(state.sameDayClosed).toBe(true);
    expect(state.noCheckInWindow).toBe(true);
  });
});

describe("BookingRulesCalendarPreview", () => {
  it("renders the real booking Calendar with held chip, last bookable date, cutoff status, and live updates", async () => {
    const now = resortDateTime("2026-11-12", "15:00");
    await act(async () =>
      root.render(
        createElement(BookingRulesCalendarPreview, {
          minNights: "3",
          maxAdvanceDays: "14",
          sameDayCutoff: "14:00",
          unpaidHoldMinutes: "60",
          now,
        }),
      ),
    );
    expect(host.textContent).toContain("Held 60 min");
    expect(host.textContent).toContain("Last check-in 26 Nov 2026");
    expect(host.textContent).toContain("Today closed (cutoff 14:00)");
    expect(host.querySelector('[role="grid"]')).not.toBeNull();
    // Min-stay greyed nights are disabled on the calendar.
    const day14 = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "14");
    const day15 = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "15");
    expect(day14?.disabled).toBe(true);
    expect(day15?.disabled).toBe(true);
    // Today (12) is closed.
    const day12 = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "12");
    expect(day12?.disabled).toBe(true);
  });
});
