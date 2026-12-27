import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scrubEvent } from "@/lib/sentry-privacy";

/*
 * A gift voucher's full code is money. What a browser can ask for is held by customer-leaks.test.ts (every public
 * function: only the slip says a code); these are the places that test can't ask.
 */

it("never sends a code to error reports, however it was typed", () => {
  const event = scrubEvent({
    message: "enterCode failed for GV-ABCD-2345",
    exception: { values: [{ value: 'ArgumentValidationError: Value: {code: "gv abcd 2345"}' }] },
    breadcrumbs: [{ category: "console", message: "code gvabcd2345", data: { arguments: [{ code: "GV-ABCD-2345" }] } }],
    extra: { slip: { code: "GV-ABCD-2345" } },
  });
  expect(JSON.stringify(event)).not.toMatch(/abcd/i);
  expect(event.message).toBe("enterCode failed for GV-••••-2345");
});

it("gives Ask AI and the guest chat no way to read a voucher", () => {
  // Ask AI's tasks also live beside the domain they work in.
  const files = readdirSync("convex", { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && !file.includes(".test") && (file.startsWith("concierge/") || file.includes("/aiTasks/")));
  expect(files.length).toBeGreaterThan(20);
  // A reader of vouchers here needs its own look at what it may say: a mask, never a code.
  expect(files.filter((file) => /voucherCodes|activeCodeId|'vouchers'|pos\.vouchers|pos\/vouchers/.test(readFileSync(join("convex", file), "utf8")))).toEqual([]);
});
