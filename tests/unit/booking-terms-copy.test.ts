import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { BOOKING_TERMS_FINGERPRINT, textFingerprint } from "../../convex/bookings/private/bookingTerms";

// A stored terms version must name one wording. Changing `Legal.terms` or `Legal.lastUpdated` in any
// locale fails here until BOOKING_TERMS_VERSION and BOOKING_TERMS_FINGERPRINT are bumped together.
it("the guest terms copy matches its pinned booking terms version", () => {
  const dir = path.resolve(import.meta.dirname, "../../messages");
  const copy = Object.fromEntries(readdirSync(dir).filter((file) => file.endsWith(".json")).sort().map((file) => {
    const messages = JSON.parse(readFileSync(path.join(dir, file), "utf8")) as { Legal: { lastUpdated: string; terms: unknown } };
    return [file, { lastUpdated: messages.Legal.lastUpdated, terms: messages.Legal.terms }];
  }));
  expect(textFingerprint(JSON.stringify(copy))).toBe(BOOKING_TERMS_FINGERPRINT);
});
