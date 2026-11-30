import { describe, expect, it } from "vitest";
import { identityPhone, phoneHint, phoneLookupDigits } from "convex/shared/phone";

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

describe("identityPhone", () => {
  it("reads a field that is wholly a phone, never a number inside free text", () => {
    expect(identityPhone("081 234 5678")).toBe("+66812345678");
    expect(identityPhone("+66 81 234 5678")).toBe("+66812345678");
    expect(identityPhone("0044 20 7946 0958")).toBe("+442079460958");
    expect(identityPhone("Do not use 0812345678")).toBeUndefined();
    expect(identityPhone("0812345678 (office)")).toBeUndefined();
    // Unicode dashes and spaces read as ASCII before the whole-field check.
    expect(identityPhone("081\u2011234\u20115678")).toBe("+66812345678");
    expect(identityPhone("+66\u00a081\u2212234\u30005678")).toBe("+66812345678");
    // Free text still finds candidates, which then go to review.
    expect(phoneLookupDigits("Do not use 0812345678")).toContain("0812345678");
  });

  it("hints a number by country code and last four, so +66 and +687 differ", () => {
    expect(phoneHint("687751234")).toBe("+66 …1234");
    expect(phoneHint("+687751234")).toBe("+687 …1234");
    expect(phoneHint("Do not use 0812345678")).toBeNull();
    // Four digits are Tokelau's whole national number: no country code, so the hint never spells it out.
    expect(phoneHint("+690 3101")).toBe("…3101");
  });
});
