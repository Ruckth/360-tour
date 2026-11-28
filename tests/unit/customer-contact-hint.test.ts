import { expect, it } from "vitest";
import { customerContactHint } from "convex/shared/phone";

it("masks phone and email and says when nothing is on file", () => {
  expect(customerContactHint("+66 81 234 4821", "dan@weber.com")).toBe("Phone ending 4821");
  expect(customerContactHint(undefined, "Daniel@weber.com")).toBe("Email D***@weber.com");
  expect(customerContactHint(undefined, "@weber.com")).toBe("Email ***@weber.com");
  expect(customerContactHint("12", undefined)).toBe("Phone on file");
  expect(customerContactHint(undefined, undefined)).toBe("No contact details");
});
