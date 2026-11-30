import { defineConfig } from "vitest/config";
import base from "./vitest.config";

// StrykerJS (stryker.config.mjs) reruns only the pure tests that pin the money rules, so each mutant
// costs milliseconds. Convex integration tests also reach this code but would make a run take hours.
export default defineConfig({
  resolve: base.resolve,
  test: {
    environment: "node",
    include: [
      "convex/shared/offers.test.ts",
      "convex/shared/orderMath.test.ts",
      "convex/shared/posCoupons.test.ts",
      "tests/unit/booking-coupon.test.ts",
      "tests/unit/coupon-discount-units.test.ts",
      "tests/unit/marketing-coupon-problems.test.ts",
      "tests/unit/money-input.test.ts",
      "tests/unit/pos-checkout.test.ts",
    ],
  },
});
