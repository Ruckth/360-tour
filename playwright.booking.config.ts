import { defineConfig } from "@playwright/test";
import { bookingUIPort } from './scripts/worktree-ports.mjs';

const port = bookingUIPort(process.cwd());
const viteConfig = "tests/browser/vite.config.ts";
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  // Independent component cases can run concurrently within each CI shard.
  fullyParallel: true,
  // A leftover test.only would skip every other test and still pass.
  forbidOnly: !!process.env.CI,
  workers: process.env.CI ? 4 : 2,
  // One retry in CI, like the E2E suite: a test that needed it is listed as a warning on the run (booking-shard.mjs).
  retries: process.env.CI ? 1 : 0,
  // Only a hang should fail here. Pages that start a test database in the tab have passed 5 s on a crowded runner.
  expect: { timeout: process.env.CI ? 15_000 : 5_000 },
  outputDir: "test-results/components",
  testDir: "./tests/browser",
  testMatch: "**/*.spec.ts",
  use: {
    baseURL,
    screenshot: "only-on-failure",
    // Recording every test to keep the failed ones is slow. CI records the second try, and uploads it when that fails too.
    trace: process.env.CI ? "on-first-retry" : "retain-on-failure",
  },
  webServer: {
    command: `bun run vite build --config ${viteConfig} && bun run vite preview --config ${viteConfig} --host 127.0.0.1 --port ${port} --strictPort`,
    url: `${baseURL}/tests/browser/index.html`,
    reuseExistingServer: false,
    // It builds the pages and loads the test databases first, which takes over a minute on a busy machine.
    timeout: 180_000,
  },
});
