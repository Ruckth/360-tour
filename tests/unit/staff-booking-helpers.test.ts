import { describe, expect, it } from "vitest";
import { appointmentGuestLabel } from "@/lib/staff-bookings";
import { MAX_TIME_OFF_DAYS, pickSlot, timeOffRange, timeOffRangeProblem } from "convex/shared/timeOff";
import { addDaysIso } from "convex/shared/dates";

describe("appointmentGuestLabel", () => {
  it("keeps a known guest name and identifies unnamed guests by their appointment reference", () => {
    expect(appointmentGuestLabel({ guestName: " Ann ", confirmationCode: "SVC-1" })).toBe("Ann");
    expect(appointmentGuestLabel({ guestName: " ", confirmationCode: "SVC-1" })).toBe("Unnamed guest · SVC-1");
    expect(appointmentGuestLabel({ guestName: "", confirmationCode: "SVC-2" })).toBe("Unnamed guest · SVC-2");
  });
});

describe("pickSlot", () => {
  const slots = [{ start: 900 }, { start: 600 }, { start: 1200 }];

  it("keeps the wanted time when it's open", () => {
    expect(pickSlot(slots, 900)).toEqual({ start: 900 });
  });

  it("picks the next open time after the wanted one, not the earliest", () => {
    expect(pickSlot(slots, 1000)).toEqual({ start: 1200 });
    expect(pickSlot(slots, 700)).toEqual({ start: 900 });
  });

  it("falls back to the first open time", () => {
    expect(pickSlot(slots, 1300)).toEqual({ start: 600 });
    expect(pickSlot(slots, null)).toEqual({ start: 600 });
    expect(pickSlot([], 600)).toBeUndefined();
    expect(pickSlot(undefined, 600)).toBeUndefined();
  });
});

describe("timeOffRangeProblem", () => {
  it("accepts a normal range", () => {
    expect(timeOffRangeProblem(timeOffRange({ from: "2026-09-28", to: "2026-09-30", startTime: "", endTime: "" }))).toBeNull();
  });

  it("rejects ranges the server would reject", () => {
    expect(timeOffRangeProblem(timeOffRange({ from: "2026-09-28", to: "", startTime: "12:00", endTime: "09:00" }))).toMatch(/end after/);
    expect(timeOffRangeProblem(timeOffRange({ from: "not-a-date", to: "", startTime: "", endTime: "" }))).toMatch(/valid/);
  });

  it("counts the final whole day toward the limit", () => {
    const from = "2026-09-28";
    const problem = (days: number) => timeOffRangeProblem(timeOffRange({ from, to: addDaysIso(from, days - 1), startTime: "", endTime: "" }));
    expect(problem(MAX_TIME_OFF_DAYS)).toBeNull();
    expect(problem(MAX_TIME_OFF_DAYS + 1)).toBe(`Time off can be at most ${MAX_TIME_OFF_DAYS} days.`);
  });

  it("accepts long leave such as 120 days in one entry", () => {
    expect(timeOffRangeProblem(timeOffRange({ from: "2026-09-28", to: "2027-01-25", startTime: "", endTime: "" }))).toBeNull();
  });
});
