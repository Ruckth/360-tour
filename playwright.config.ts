import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL;
const ci = Boolean(process.env.CI);
const setup = /auth\.setup\.ts$/;
const desktop = { ...devices["Desktop Chrome"] };
const ownerStatePath =
  process.env.E2E_OWNER_STATE ||
  path.resolve("test-results/integration/owner-state.json");
process.env.E2E_OWNER_STATE ??= ownerStatePath;

// Anonymous specs use seeded inventory or isolated browser/guest state and need zero Clerk users.
const anonSpecs = [
  "chat-launcher",
  "chat-server",
  "guest-completion",
  "guest-consent",
  "guest-order-pay",
  "hero-reduced-motion",
  "home-money",
  "home-quick-booking",
  "production-preview",
  "public-chat",
  "service-catalog",
  "shared-pages",
  "tour-loading",
  "tour-renderer",
  "villa-tour",
].map((name) => `**/${name}.spec.ts`);

// Authenticated owner desk specs reuse a single shared owner storageState across 2 workers.
const deskSpecs = [
  "admin-chat",
  "admin-navigation-matrix",
  "admin-today-search",
  "booking",
  "customer-directory-return",
  "guest-ranged-pay",
  "hotel-calendar-tools",
  "leads-desk",
  "marketing-dashboard-scope",
  "profitability",
  "public-chat-transcripts",
  "record-address",
  "secret-link-navigation",
  "spa-desk-interactions",
  "spa-stay-picker",
  "stock-workflows",
].map((name) => `**/${name}.spec.ts`);

export default defineConfig({
  outputDir: "test-results/integration",
  globalSetup: "./tests/e2e/require-local.ts",
  testDir: "./tests/e2e",
  timeout: 30_000,
  expect: {
    timeout: 8_000,
  },
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  reporter: ci
    ? [["list"], ["github"], ["html", { open: "never" }]]
    : [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    trace: "off",
    screenshot: "off",
    video: "off",
  },
  workers: ci ? 3 : 2,
  projects: [
    { name: "setup", testMatch: setup },
    {
      name: "e2e-anon",
      testMatch: anonSpecs,
      fullyParallel: true,
      use: desktop,
      workers: ci ? 3 : 2,
    },
    {
      name: "e2e-desk",
      dependencies: ["setup"],
      testMatch: deskSpecs,
      use: {
        ...desktop,
        storageState: ownerStatePath,
      },
      workers: 2,
    },
    {
      name: "e2e-stateful",
      dependencies: ["setup"],
      testIgnore: [setup, ...anonSpecs, ...deskSpecs],
      use: desktop,
      workers: 1,
    },
  ],
});
