// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BookingRulesCalendarPreview,
  computeBookingPreview,
} from "@/components/admin/BookingRulesCalendarPreview";
import { isStayDayClosedByRules } from "@/lib/booking/dates";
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

  it("greys nights below minNights, and leaves days past the last arrival open to leave on, as the guests' picker does", () => {
    const state = computeBookingPreview({ minNights: 3, maxAdvanceDays: 10, sameDayCutoff: "", unpaidHoldMinutes: 45 }, now1359);
    expect(state.firstCheckInIso).toBe("2026-11-12");
    expect(state.lastCheckInIso).toBe("2026-11-22");
    expect(state.sampleCheckOutIso).toBe("2026-11-15");
    expect(state.isShortNight("2026-11-12")).toBe(false);
    expect(state.isShortNight("2026-11-13")).toBe(true);
    expect(state.isShortNight("2026-11-14")).toBe(true);
    expect(state.isShortNight("2026-11-15")).toBe(false);
    expect(state.isCheckOutOnly("2026-11-22")).toBe(false);
    expect(state.isCheckOutOnly("2026-11-23")).toBe(true);
    expect(state.isDisabledIso("2026-11-23")).toBe(false);
    expect(state.noCheckInWindow).toBe(false);

    // The last arrival day with a stay that leaves after it.
    const last = computeBookingPreview({ minNights: 3, maxAdvanceDays: 10, sameDayCutoff: "", unpaidHoldMinutes: 45 }, now1359, { checkIn: "2026-11-22", checkOut: "2026-11-27" });
    expect([last.sampleCheckInIso, last.sampleCheckOutIso]).toEqual(["2026-11-22", "2026-11-27"]);
    expect(last.isDisabledIso("2026-11-24")).toBe(true);
    // An arrival past the last day is no arrival; a check-out the rules now close falls back to the shortest stay.
    expect(computeBookingPreview({ minNights: 3, maxAdvanceDays: 10, sameDayCutoff: "", unpaidHoldMinutes: 45 }, now1359, { checkIn: "2026-11-23" }).sampleCheckInIso).toBe("2026-11-12");
    expect(computeBookingPreview({ minNights: 7, maxAdvanceDays: 10, sameDayCutoff: "", unpaidHoldMinutes: 45 }, now1359, { checkIn: "2026-11-22", checkOut: "2026-11-27" }).sampleCheckOutIso).toBe("2026-11-29");
  });

  it("flags when maxAdvanceDays is 0 and today is closed by cutoff", () => {
    const state = computeBookingPreview({ minNights: 1, maxAdvanceDays: 0, sameDayCutoff: "14:00", unpaidHoldMinutes: 30 }, now1400);
    expect(state.sameDayClosed).toBe(true);
    expect(state.noCheckInWindow).toBe(true);
    expect(state.isDisabledIso("2026-11-12")).toBe(true);
    expect(state.isDisabledIso("2026-11-13")).toBe(true);
  });
});

describe("isStayDayClosedByRules", () => {
  const rules = { minNights: 3, maxCheckIn: "2026-11-22" };
  it("closes arrivals past the last day, and only too short stays once an arrival is chosen", () => {
    const arrive = (iso: string) => isStayDayClosedByRules(iso, { ...rules, choosing: "checkIn", checkIn: "2026-11-20" });
    expect(["2026-11-21", "2026-11-22", "2026-11-23"].map(arrive)).toEqual([false, false, true]);
    const leave = (iso: string) => isStayDayClosedByRules(iso, { ...rules, choosing: "checkOut", checkIn: "2026-11-20" });
    expect(["2026-11-19", "2026-11-21", "2026-11-22", "2026-11-23", "2026-12-24"].map(leave)).toEqual([false, true, true, false, false]);
    expect(isStayDayClosedByRules("2026-11-23", { ...rules, choosing: "checkOut", checkIn: "" })).toBe(true);
    expect(isStayDayClosedByRules("2027-11-23", { choosing: "checkIn", checkIn: "", minNights: 1 })).toBe(false);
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

    // Past the last arrival (26) guests can still leave: tapping it makes it the check-out, and the next tap starts again.
    const day = (n: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === n)!;
    expect(host.textContent).toContain("3-night sample");
    expect(day("28").disabled).toBe(false);
    await act(async () => day("28").click());
    expect(host.textContent).toContain("15-night sample");
    await act(async () => day("20").click());
    expect(host.textContent).toContain("3-night sample");
    expect([day("21").disabled, day("22").disabled, day("23").disabled]).toEqual([true, true, false]);
  });
});
