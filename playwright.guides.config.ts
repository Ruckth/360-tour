import { defineConfig, devices } from "@playwright/test";
import { bookingUIPort } from "./scripts/worktree-ports.mjs";

// The how-to guides, played on the locked frame the app serves (tests/guides). Its own small build: no login, no database.
const port = bookingUIPort(process.cwd()) + 1000;
const everyBrowser = process.env.GUIDES_BROWSERS === "all";

export default defineConfig({
  testDir: "./tests/guides",
  testMatch: "**/*.spec.ts",
  outputDir: "test-results/guides",
  fullyParallel: true,
  workers: process.env.CI ? 4 : 2,
  // A guide that needs a second try is a guide that sometimes fails for people.
  retries: 0,
  timeout: 30_000,
  use: { baseURL: `http://127.0.0.1:${port}`, trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    ...(everyBrowser ? [
      { name: "firefox", use: { ...devices["Desktop Firefox"], launchOptions: { executablePath: process.env.FIREFOX_PATH } } },
      { name: "webkit", use: { ...devices["Desktop Safari"] } },
    ] : []),
  ],
  webServer: {
    command: `node tests/guides/serve.ts ${port}`,
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
