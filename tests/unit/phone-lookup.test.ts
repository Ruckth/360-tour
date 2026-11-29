import { describe, expect, it } from "vitest";
import { phoneLookupDigits } from "convex/shared/phone";

describe("phoneLookupDigits", () => {
  it("matches an international number's +, 00 and bare country-code forms in every direction", () => {
    const forms = ["+44 20 7946 0958", "0044 20 7946 0958", "44 20 7946 0958", "442079460958"];
    for (const typed of forms) {
      expect(phoneLookupDigits(typed), typed).toEqual(expect.arrayContaining(["442079460958", "00442079460958"]));
    }
  });

  it("keeps every Thai stored shape", () => {
    for (const typed of ["081.234.5678", "+66 81 234 5678", "0066 81 234 5678", "+66 (0)81 234 5678"]) {
      expect(phoneLookupDigits(typed), typed).toEqual(expect.arrayContaining(["0812345678", "66812345678", "0066812345678", "660812345678", "00660812345678"]));
    }
  });

  it("adds no forms for an unrecognized number, and none below four digits", () => {
    expect(phoneLookupDigits("02079460958")).toEqual(["02079460958"]);
    expect(phoneLookupDigits("123")).toEqual([]);
  });
});
