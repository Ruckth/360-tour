import { defineConfig, devices } from "@playwright/test";
import { authStatePath, personas, qaRunDirectory } from "./tests/qa/personas";
import path from "node:path";
import { tmpdir } from "node:os";

const run = qaRunDirectory(process.env.QA_RUN_ID ?? "unconfigured");
// Playwright's raw output (unredacted videos and error context) stays in the private directory.
// Outside the runner there is none; auth setup refuses to start, and nothing is written under output/.
const privateOutput = process.env.QA_PRIVATE_DIR ?? path.join(tmpdir(), "qa-personas-unconfigured");
const size = { width: 1280, height: 720 };

export default defineConfig({
  testDir: "./tests/qa",
  globalSetup: "./tests/e2e/require-local.ts",
  outputDir: path.join(privateOutput, "playwright"),
  timeout: 170_000,
  expect: { timeout: 10_000 },
  workers: 1,
  retries: 0,
  reporter: [
    ["list"],
    ["./scripts/qa/recordings-reporter.ts", { run }],
  ],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: process.env.E2E_BASE_URL,
    viewport: size,
    timezoneId: "Asia/Bangkok",
    video: { mode: "on", size },
    // Traces embed live session cookies and tokens; the run keeps redacted logs, video and snapshots instead.
    trace: "off",
  },
  projects: [
    { name: "clerk-setup", testMatch: "auth.setup.ts", use: { video: "off" } },
    ...personas.map((persona) => ({
      name: persona.id,
      dependencies: ["clerk-setup"],
      testMatch: "workflows/*.spec.ts",
      grep: new RegExp(`@wf-(?:${persona.workflows.map(({ id }) => id).join("|")})(?:\\s|$)`),
      use: { storageState: process.env.QA_PRIVATE_DIR ? authStatePath(persona.id) : undefined },
    })),
  ],
});
