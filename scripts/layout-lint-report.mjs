#!/usr/bin/env node
// `bun run lint:layout-report`: counts the report-only layout rules (scripts/eslint-layout.mjs) per
// rule and file. They never fail lint: L10 promotes each one to blocking once it is accurate.
// Uses the repository's ESLint config for parsing, and runs only these rules.
import path from "node:path";
import { ESLint } from "eslint";
import layout, { reportRules } from "./eslint-layout.mjs";

const ids = reportRules.map((rule) => `layout/${rule}`);
// Guest pages under the fixed SiteHeader. Home keeps its overlay header on purpose.
const guestPages = [
  "src/components/{account,booking,experiences,faq,legal,pay,policies,pricing,rooms,services,tour,trip}/**/*.tsx",
  "src/start-app/guest/**/*.tsx",
  "src/start-app/routes/**/*.tsx",
];

const eslint = new ESLint({
  overrideConfig: [
    {
      files: ["src/**/*.{ts,tsx}"],
      plugins: { layout },
      rules: Object.fromEntries(ids.filter((id) => id !== "layout/no-header-offset").map((id) => [id, "warn"])),
    },
    { files: guestPages, ignores: ["src/start-app/routes/admin*"], rules: { "layout/no-header-offset": "warn" } },
  ],
  ruleFilter: ({ ruleId }) => ids.includes(ruleId),
});

const results = await eslint.lintFiles(["src"]);
/** @type {Map<string, Map<string, number[]>>} rule → file → lines */
const hits = new Map(ids.map((id) => [id, new Map()]));
for (const result of results) {
  for (const message of result.messages) {
    if (message.fatal || !message.ruleId) throw new Error(`${result.filePath}: ${message.message}`);
    const files = /** @type {Map<string, number[]>} */ (hits.get(message.ruleId));
    const file = path.relative(process.cwd(), result.filePath);
    files.set(file, [...(files.get(file) ?? []), message.line]);
  }
}

console.log("Layout report (report-only: these rules never fail lint)\n");
for (const [id, files] of hits) {
  const total = [...files.values()].reduce((sum, lines) => sum + lines.length, 0);
  console.log(`${id}  ${total}`);
  for (const [file, lines] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    console.log(`  ${file}  ${lines.length}  (line ${lines.join(", ")})`);
  }
}
