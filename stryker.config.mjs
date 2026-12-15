// Mutation testing for the pure money rules: `bun run test:mutation` (weekly in CI, mutation-weekly.yml).
// The Convex model files (pos/private/orderModel.ts, commerce/private/adjustments.ts) only read, authorize
// and log; the arithmetic they call lives in these shared modules, which the till and Convex both use.
const config = {
  testRunner: 'vitest',
  vitest: { configFile: 'vitest.mutation.config.ts', related: false },
  mutate: [
    'convex/shared/money.ts',
    'convex/shared/orderMath.ts',
    'convex/shared/offers.ts',
    'convex/shared/posCoupons.ts',
    'convex/shared/stayAddOns.ts',
    'convex/shared/commerce/eligibility.ts',
    'convex/shared/guestCouponScope.ts',
    'src/lib/booking/coupon.ts',
  ],
  coverageAnalysis: 'perTest',
  // Module-level constants (copy, Sets, limits) would each need a full reload: ~19 h instead of minutes.
  ignoreStatic: true,
  concurrency: 2,
  incremental: true,
  incrementalFile: 'output/stryker/incremental.json',
  tempDirName: 'output/stryker/tmp',
  ignorePatterns: ['public', 'docs', 'output', 'tests/browser', 'tests/e2e', '.agents'],
  reporters: ['clear-text', 'progress', 'html', 'json'],
  htmlReporter: { fileName: 'output/stryker/mutation.html' },
  jsonReporter: { fileName: 'output/stryker/mutation.json' },
  thresholds: { high: 90, low: 80, break: 85 },
};

export default config;
