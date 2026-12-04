import { expect, it } from "vitest";
import { maskContact } from "convex/shared/phone";
import { contactLabel, initials } from "@/components/admin/customers/customer-ui";

it("masks phone and email on the server and words them in the app", () => {
  expect(maskContact("+66 81 234 4821", "dan@weber.com")).toEqual({ kind: "phone", last4: "4821" });
  expect(contactLabel(maskContact(undefined, "Daniel@weber.com"))).toBe("Email D***@weber.com");
  expect(contactLabel(maskContact(undefined, "@weber.com"))).toBe("Email ***@weber.com");
  expect(contactLabel(maskContact("12", undefined))).toBe("Phone on file");
  expect(contactLabel(maskContact(undefined, undefined))).toBe("No contact details");
});

it("gives initials from consonants, also for Thai names", () => {
  expect(initials("Nicha Sutham")).toBe("NS");
  expect(initials("โสภา ใจดี")).toBe("สจ");
  expect(initials("แก้ว")).toBe("ก");
});
