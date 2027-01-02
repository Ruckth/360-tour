import { defineConfig, devices } from "@playwright/test";
import { bookingUIPort } from "./scripts/worktree-ports.mjs";

// The how-to guides, played on the locked frame the app serves (tests/guides). Its own small build: no login, no database.
const port = bookingUIPort(process.cwd()) + 1000;
const everyBrowser = process.env.GUIDES_BROWSERS === "all";
// Firefox and Safari's engine draw slowly on a crowded runner: a step there may take longer to come to rest. The
// workflow also gives them fewer workers. Chromium, which every pull request plays, stays as strict as below.
const slow = { timeout: process.env.CI ? 150_000 : 30_000, expect: { timeout: process.env.CI ? 45_000 : 5_000 } };

export default defineConfig({
  testDir: "./tests/guides",
  testMatch: "**/*.spec.ts",
  outputDir: "test-results/guides",
  fullyParallel: true,
  // A leftover test.only would skip every other test and still pass.
  forbidOnly: !!process.env.CI,
  workers: process.env.CI ? 4 : 2,
  // A guide that needs a second try is a guide that sometimes fails for people.
  retries: 0,
  // Only a hang should fail here. A step at a reader's pace takes 3 to 4 s, and longer when a crowded runner draws slowly.
  timeout: process.env.CI ? 60_000 : 30_000,
  expect: { timeout: process.env.CI ? 15_000 : 5_000 },
  // Never the resort's own zone: a guide that shows the reader's date instead of the resort's must fail on every machine.
  use: { timezoneId: "UTC", baseURL: `http://127.0.0.1:${port}`, trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    ...(everyBrowser ? [
      { name: "firefox", ...slow, use: { ...devices["Desktop Firefox"], launchOptions: { executablePath: process.env.FIREFOX_PATH } } },
      { name: "webkit", ...slow, use: { ...devices["Desktop Safari"] } },
    ] : []),
  ],
  webServer: {
    command: `node tests/guides/serve.ts ${port}`,
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
