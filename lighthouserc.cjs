// Lighthouse CI budgets for the guest landing pages: mobile (Lighthouse's default emulation and
// simulated throttling), 3 runs, judged on the median. scripts/lighthouse.mjs runs it against the
// production Start build that scripts/local-integration.mjs serves.
const base = process.env.E2E_BASE_URL ?? "http://localhost:3000";

/**
 * Medians measured on 2026-11-29 (CI run 1 | CI run 2 | local Mac):
 *   /                  performance 65 | 65 | 65, LCP 15074 | 15051 | 15053 ms, CLS 0.059 | 0.059 | 0, TBT 18 | 14 | 15 ms
 *   /rooms/pool-villa  performance 67 | 66 | 67, LCP 13510 | 14303 | 14197 ms, CLS 0.031 | 0.031 | 0, TBT 22 | 19 | 15 ms
 * Three runs are too few to know runner variance, so the margins are wide enough for ordinary noise and still
 * fail a real regression: performance 7 points under the lowest median, LCP 15% over the highest, CLS 0.03
 * over the highest, and TBT 200 ms (simulated TBT swings with runner CPU; today it is under 25 ms).
 * LCP is high because this local Nitro server sends uncompressed assets over simulated slow 4G; the
 * budgets catch regressions against this setup, not production field speed.
 */
const budget = ({ score, lcp, cls, tbt }) => ({
  "categories:performance": ["error", { minScore: score, aggregationMethod: "median" }],
  "largest-contentful-paint": ["error", { maxNumericValue: lcp, aggregationMethod: "median" }],
  "cumulative-layout-shift": ["error", { maxNumericValue: cls, aggregationMethod: "median" }],
  "total-blocking-time": ["error", { maxNumericValue: tbt, aggregationMethod: "median" }],
});

module.exports = {
  ci: {
    collect: {
      url: [`${base}/`, `${base}/rooms/pool-villa`],
      numberOfRuns: 3,
      settings: { chromeFlags: "--headless=new --no-sandbox", skipAudits: ["bf-cache"] },
    },
    assert: {
      // scripts/lighthouse.mjs reads the passed results too, to fail a page that received no budgets.
      includePassedAssertions: true,
      // Patterns tolerate a query string; the script separately requires each final URL to be the requested route.
      assertMatrix: [
        { matchingUrlPattern: "^https?://[^/]+/(?:[?#].*)?$", assertions: budget({ score: 0.58, lcp: 17_300, cls: 0.09, tbt: 200 }) },
        { matchingUrlPattern: "^https?://[^/]+/rooms/pool-villa/?(?:[?#].*)?$", assertions: budget({ score: 0.59, lcp: 16_400, cls: 0.06, tbt: 200 }) },
      ],
    },
  },
};
