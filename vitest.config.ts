import path from "node:path";
import { fileURLToPath } from "node:url";
import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import { testSeconds } from "./.github/scripts/refresh-test-seconds.mjs";
import { testProjects } from "./scripts/vitest-projects.mjs";

const dirname = path.dirname(fileURLToPath(import.meta.url));
const maxWorkers = Math.min(availableParallelism(), Number(process.env.VITEST_MAX_WORKERS || (process.env.CI ? 4 : 2)));

const measured = testSeconds().unit;
/** The slowest files start first. By default they go project by project, and one of two minutes ran alone at the end. */
class SlowestFirst extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    const seconds = (file: TestSpecification) => measured[path.relative(dirname, file.moduleId)] ?? 0;
    return (await super.sort(files)).sort((a, b) => seconds(b) - seconds(a));
  }
}

export default defineConfig({
  plugins: [{
    name: "worker-ceilings",
    configureVitest({ project }) {
      // Vitest applies VITEST_MAX_WORKERS after project config, overriding guards' limit.
      // Enforce both ceilings after resolution while preserving the inherited environment.
      project.config.maxWorkers = project.name === "guards" ? 1 : maxWorkers;
    },
  }],
  test: {
    // Treat the requested value as a ceiling, including on smaller CI runners.
    maxWorkers,
    sequence: { sequencer: SlowestFirst },
    // Start's server packages load their router and Start entries from virtual modules. Running them
    // through Vite lets a test supply those (tests/unit/secret-guest-routes.test.ts drives the real
    // request pipeline), and keeps one copy of Start's request scope across the chain.
    server: { deps: { inline: [/\/@tanstack\/(react-start|react-start-server|start-server-core)\//] } },
    projects: Object.entries(testProjects(dirname)).map(([name, include]) => ({
      extends: true,
      test: {
        name,
        include,
        environment: name === "dom" ? "happy-dom" : name === "convex" ? "edge-runtime" : "node",
        setupFiles: ["dom", "convex"].includes(name) ? ["./tests/unit/convex-components.ts", ...(name === "dom" ? ["./tests/unit/dom-setup.ts"] : [])] : [],
        // The limit only has to catch a hang. On a crowded CI runner a page's first render has passed the default 5 s,
        // and the abandoned test then broke every later test in its file.
        testTimeout: process.env.CI ? 20_000 : 5_000,
        ...(name === "guards" ? { testTimeout: 60_000, fileParallelism: false, maxWorkers: 1 } : {}),
      },
    })),
  },
  resolve: {
    alias: [
      { find: /^(#tanstack-router-entry|#tanstack-start-entry|tanstack-start-manifest:v)$/, replacement: path.resolve(dirname, "tests/unit/start-entries.fixture.ts") },
      { find: "@", replacement: path.resolve(dirname, "src") },
      {
        find: /^convex\/(?!server$|values$|browser$|react$|react-clerk$)(.*)$/,
        replacement: path.resolve(dirname, "convex/$1"),
      },
    ],
  },
});
