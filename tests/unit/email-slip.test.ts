import { describe, expect, it } from "vitest";
import { emailSlip } from "@/lib/booking/email-slip";

describe("110 a mistyped mail domain", () => {
  it.each([
    ["mali@gmail.con", "gmail.com"],
    ["mali@gmial.com", "gmail.com"],
    ["mali@gamil.com", "gmail.com"],
    ["mali@gmai.com", "gmail.com"],
    ["mali@gmaill.com", "gmail.com"],
    [" Mali@GMAIL.CMO ", "gmail.com"],
    ["mali@hotmial.com", "hotmail.com"],
    ["mali@outlok.com", "outlook.com"],
    ["mali@yaho.com", "yahoo.com"],
    ["mali@iclod.com", "icloud.com"],
    ["mali@small-hotel.con", "small-hotel.com"],
  ])("%j is offered %s", (typed, domain) => {
    expect(emailSlip(typed, true)).toEqual({ domain, email: `${typed.trim().split("@")[0]}@${domain}` });
  });

  // Real domains one letter away from a big one, and everything that isn't an address yet.
  it.each(["mali@gmail.com", "mali@mail.com", "mali@ymail.com", "mali@email.com", "mali@gmx.com", "mali@yahoo.co.uk", "mali@yahoo.co.th", "mali@hotmail.fr", "mali@company.co", "mali@live.com", "mali@gmail", "mali", ""])(
    "%j is left alone", (typed) => expect(emailSlip(typed, true)).toBeNull(),
  );

  it("says nothing about a domain that is still being typed", () => {
    expect(emailSlip("mali@gmail.co", false)).toBeNull();
    expect(emailSlip("mali@gmail.co", true)?.domain).toBe("gmail.com");
    expect(emailSlip("mali@gmail.con", false)?.domain).toBe("gmail.com");
  });
});
