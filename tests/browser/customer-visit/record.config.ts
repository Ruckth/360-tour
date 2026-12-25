import { defineConfig } from "@playwright/test";
import { bookingUIPort } from "../../../scripts/worktree-ports.mjs";

/* Recordings are made on demand, never in the component suite (which only runs *.spec.ts). */
const port = bookingUIPort(process.cwd());
const viteConfig = "tests/browser/vite.config.ts";
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  workers: 1,
  timeout: 90_000,
  testDir: ".",
  testMatch: "*.record.ts",
  outputDir: "../../../test-results/customer-visit-record",
  use: { baseURL, screenshot: "only-on-failure", actionTimeout: 10_000 },
  webServer: {
    command: `bun run vite build --config ${viteConfig} && bun run vite preview --config ${viteConfig} --host 127.0.0.1 --port ${port} --strictPort`,
    cwd: "../../..",
    url: `${baseURL}/tests/browser/index.html`,
    reuseExistingServer: true,
    timeout: 180_000,
  },
});
