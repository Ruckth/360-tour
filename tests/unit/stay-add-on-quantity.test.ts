import { expect, it } from "vitest";
import { isRideAddOn, stayAddOnQuantity } from "convex/shared/stayAddOns";

it("counts what the whole stay needs and says how", () => {
  const stay = { guests: 4, nights: 3 };
  expect(stayAddOnQuantity("per_guest_per_morning", stay)).toEqual({ qty: 12, count: "4 guests × 3 mornings" });
  expect(stayAddOnQuantity("per_guest_per_morning", { guests: 1, nights: 1 })).toEqual({ qty: 1, count: "1 guest × 1 morning" });
  expect(stayAddOnQuantity("per_night", stay)).toEqual({ qty: 3, count: "3 nights" });
  expect(stayAddOnQuantity("per_evening", stay)).toEqual({ qty: 3, count: "3 evenings" });
  for (const unit of ["per_stay", "per_item"] as const) expect(stayAddOnQuantity(unit, stay)).toEqual({ qty: 1, count: null });
  expect(stayAddOnQuantity("per_guest_per_morning", null)).toEqual({ qty: 1, count: null });
});

it("knows a ride by its name", () => {
  for (const name of ["Airport pick-up", "Pick up", "Pickup (van)", "Drop-off at the pier", "Airport transfer", "รถรับส่ง"]) expect(isRideAddOn(name)).toBe(true);
  for (const name of ["Breakfast", "BBQ set", "Extra bed", "Birthday cake"]) expect(isRideAddOn(name)).toBe(false);
});
