import { defineConfig, devices } from "@playwright/test";
import { authStatePath, personas, qaRunDirectory } from "./tests/qa/personas";
import path from "node:path";

const run = qaRunDirectory(process.env.QA_RUN_ID ?? "unconfigured");
const size = { width: 1280, height: 720 };

export default defineConfig({
  testDir: "./tests/qa",
  globalSetup: "./tests/e2e/require-local.ts",
  outputDir: path.join(run, "playwright"),
  timeout: 170_000,
  expect: { timeout: 10_000 },
  workers: 1,
  retries: 0,
  reporter: [
    ["list"],
    ["json", { outputFile: path.join(run, "report.json") }],
    ["./scripts/qa/recordings-reporter.ts", { run }],
  ],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: process.env.E2E_BASE_URL,
    viewport: size,
    timezoneId: "Asia/Bangkok",
    video: { mode: "on", size },
    trace: "on",
  },
  projects: [
    { name: "clerk-setup", testMatch: "auth.setup.ts", use: { video: "off", trace: "off" } },
    ...personas.map((persona) => ({
      name: persona.id,
      dependencies: ["clerk-setup"],
      testMatch: "workflows/*.spec.ts",
      grep: new RegExp(`@wf-(?:${persona.workflows.map(({ id }) => id).join("|")})(?:\\s|$)`),
      use: { storageState: process.env.E2E_SEED_FILE ? authStatePath(persona.id) : undefined },
    })),
  ],
});
