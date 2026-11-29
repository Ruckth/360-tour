#!/usr/bin/env node
// Lighthouse CI on the guest pages (budgets in lighthouserc.cjs). It needs the production Start server
// that scripts/local-integration.mjs starts: `bun run test:lighthouse` locally, after E2E in CI
// (E2E_LIGHTHOUSE=1). Prints the medians; reports stay in output/lighthouse and are never uploaded.
// `--assert-only` re-checks the reports already in .lighthouseci (E2E_BASE_URL = their origin).
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { assertionProblems, reportProblems } from "./lighthouse-checks.mjs";

const base = process.env.E2E_BASE_URL;
if (!base) throw new Error("Run through scripts/local-integration.mjs (bun run test:lighthouse), which sets E2E_BASE_URL");
const { ci } = createRequire(import.meta.url)("../lighthouserc.cjs");
const pages = ci.collect.url.map((/** @type {string} */ url) => new URL(url).pathname);
const budgets = [...new Set(ci.assert.assertMatrix.flatMap((/** @type {{ assertions: object }} */ entry) => Object.keys(entry.assertions)))];
const results = ".lighthouseci";
// Lighthouse needs no credentials: pass only what Chrome and the config need. It launches the installed
// Google Chrome (preinstalled on GitHub's Ubuntu runners), or CHROME_PATH. Playwright's locked Chromium 148
// never painted under Lighthouse 13 on macOS (NO_FCP), even for a static page.
const env = {
  PATH: process.env.PATH, HOME: process.env.HOME, CI: process.env.CI ?? "", E2E_BASE_URL: base,
  ...(process.env.CHROME_PATH && { CHROME_PATH: process.env.CHROME_PATH }),
};
const cli = fileURLToPath(import.meta.resolve("@lhci/cli/src/cli.js"));
const lhci = (/** @type {string} */ command) => spawnSync(process.execPath, [cli, command, "--config=lighthouserc.cjs"], { stdio: "inherit", env }).status;

if (!process.argv.includes("--assert-only")) {
  rmSync(results, { recursive: true, force: true });
  if (lhci("collect") !== 0) process.exit(1);
}

const runs = readdirSync(results).filter(file => /^lhr-.*\.json$/.test(file)).map(file => JSON.parse(readFileSync(`${results}/${file}`, "utf8")));
if (runs[0]) console.log(`\nLighthouse ${runs[0].lighthouseVersion} on ${runs[0].environment.hostUserAgent}`);
const median = (/** @type {number[]} */ values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const rows = [...Map.groupBy(runs, run => new URL(run.requestedUrl).pathname)].map(([page, lhrs]) => {
  const metric = (/** @type {string} */ id) => median(lhrs.map(lhr => lhr.audits[id].numericValue));
  return `| ${page} | ${lhrs.length} | ${Math.round(median(lhrs.map(lhr => lhr.categories.performance.score)) * 100)} | ${Math.round(metric("largest-contentful-paint"))} | ${metric("cumulative-layout-shift").toFixed(3)} | ${Math.round(metric("total-blocking-time"))} |`;
});
const table = ["| Page | Runs | Performance | LCP ms | CLS | TBT ms |", "| --- | --- | --- | --- | --- | --- |", ...rows].join("\n");
console.log(`\nLighthouse medians (mobile)\n${table}\n`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Lighthouse medians (mobile)\n\n${table}\n`);

rmSync(`${results}/assertion-results.json`, { force: true });
const status = lhci("assert");
const asserted = existsSync(`${results}/assertion-results.json`) ? JSON.parse(readFileSync(`${results}/assertion-results.json`, "utf8")) : [];
const problems = [...reportProblems(runs, base, pages, ci.collect.numberOfRuns), ...assertionProblems(asserted, pages, budgets, ci.collect.numberOfRuns)];
for (const problem of problems) console.log(`  ✘  ${problem}`);
rmSync("output/lighthouse", { recursive: true, force: true });
cpSync(results, "output/lighthouse", { recursive: true });
process.exit(status !== 0 || problems.length ? 1 : 0);
