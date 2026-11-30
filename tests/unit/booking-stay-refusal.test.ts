import { ConvexError } from "convex/values";
import { describe, expect, it } from "vitest";
import { stayRefusal } from "@/lib/booking/booking";

const refused = (reason: Record<string, unknown>) => ({ data: { code: "stay_refused", reason, message: "x" } });

describe("stayRefusal", () => {
  it("reads every coded reason from the booking write", () => {
    expect(stayRefusal(new ConvexError({ code: "stay_refused", reason: { code: "dates_unavailable" }, message: "x" }))).toEqual({ code: "dates_unavailable" });
    expect(stayRefusal(refused({ code: "same_day_closed" }))).toEqual({ code: "same_day_closed" });
    expect(stayRefusal(refused({ code: "villa_unavailable" }))).toEqual({ code: "villa_unavailable" });
    expect(stayRefusal(refused({ code: "min_nights", minNights: 3 }))).toEqual({ code: "min_nights", minNights: 3 });
    expect(stayRefusal(refused({ code: "too_far_ahead", maxAdvanceDays: 365 }))).toEqual({ code: "too_far_ahead", maxAdvanceDays: 365 });
  });

  it("treats rule values that are not whole positive numbers as unexpected", () => {
    for (const bad of [Number.NaN, Infinity, -Infinity, 0, -2, 2.5, "3", null]) {
      expect(stayRefusal(refused({ code: "min_nights", minNights: bad }))).toBeNull();
      expect(stayRefusal(refused({ code: "too_far_ahead", maxAdvanceDays: bad }))).toBeNull();
    }
  });

  it("ignores other errors and unknown reasons", () => {
    expect(stayRefusal(new Error("Server Error"))).toBeNull();
    expect(stayRefusal({ data: { code: "coupon_unavailable" } })).toBeNull();
    expect(stayRefusal(refused({ code: "something_new" }))).toBeNull();
    expect(stayRefusal(null)).toBeNull();
  });
});
