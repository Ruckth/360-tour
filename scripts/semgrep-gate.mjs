#!/usr/bin/env node
// Gate for scripts/audit-sast.sh: node scripts/semgrep-gate.mjs <semgrep.json> <semgrep.sarif> [baseline.json]
// It fails on ERROR findings and on any scan error (parse failure, rule timeout, config error) beyond the
// reviewed baseline, .semgrep/known-scan-errors.json. Each reviewed error is matched by type, file, rule and
// the exact source text Semgrep skipped, counted, so a new parse error in an already-listed file still fails.
// An error with no span (the whole file was skipped) is bound to that file's sha256, so any edit to the file
// needs a fresh review. When the scan is complete (no unreviewed scan errors) it writes <json dir>/scan-complete,
// even if findings block, so code-scanning.yml publishes only complete scans.
// It also drops nosemgrep results from the SARIF: code scanning would open them as alerts anyway.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const [jsonFile, sarifFile, baselineFile = ".semgrep/known-scan-errors.json"] = process.argv.slice(2);
const marker = path.join(path.dirname(jsonFile), "scan-complete");
rmSync(marker, { force: true });
/** @type {{ results: any[], errors: any[] }} */
const { results, errors } = JSON.parse(readFileSync(jsonFile, "utf8"));
/** @type {{ type: string, path: string, rule: string, text?: string, sha256?: string, count?: number, reason: string }[]} */
const known = JSON.parse(readFileSync(baselineFile, "utf8"));

/** Registry rule ids carry the local cache path as a prefix; strip it so keys stay readable. */
const rule = (/** @type {string | undefined} */ id) => id ? id.replace(/^output\.semgrep\.rules\./, "") : "*";
/** @type {Map<string, string[]>} */
const sources = new Map();
const lines = (/** @type {string} */ file) => {
  if (!sources.has(file)) sources.set(file, existsSync(file) ? readFileSync(file, "utf8").split("\n") : []);
  return /** @type {string[]} */ (sources.get(file));
};
const sha256 = (/** @type {string} */ file) => existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex") : "missing";
/**
 * Baseline keys depend on the pinned Semgrep version and on the exact source a parser error skips:
 * reformatting a listed span, or any byte change (including CRLF) to a sha256-bound file, needs a
 * re-review and a baseline update in .semgrep/known-scan-errors.json. .gitattributes keeps that file LF.
 */
/** The skipped source text, whitespace-collapsed. Semgrep's offsets are unreliable; lines and columns are not. */
function spanText(/** @type {string} */ file, /** @type {any} */ span) {
  const picked = lines(file).slice(span.start.line - 1, span.end.line);
  if (!picked.length) return "";
  picked[picked.length - 1] = picked[picked.length - 1].slice(0, span.end.col - 1);
  picked[0] = picked[0].slice(span.start.col - 1);
  return picked.join("\n").replace(/\s+/g, " ").trim().slice(0, 200);
}
const key = (/** @type {string} */ type, /** @type {string} */ file, /** @type {string} */ id, /** @type {string} */ where) => `${type} | ${file} | ${id} | ${where}`;

/** @type {Map<string, number>} */
const seen = new Map();
for (const error of errors) {
  const type = Array.isArray(error.type) ? error.type[0] : error.type;
  const file = error.path ?? "*";
  const spans = error.spans ?? [];
  const where = spans.length ? spans.map((/** @type {any} */ span) => `text: ${spanText(file, span)}`) : [`sha256: ${sha256(file)}`];
  for (const place of where) seen.set(key(type, file, rule(error.rule_id), place), (seen.get(key(type, file, rule(error.rule_id), place)) ?? 0) + 1);
}
/** @type {Map<string, number>} */
const allowed = new Map();
for (const entry of known) {
  const k = key(entry.type, entry.path, entry.rule, entry.sha256 ? `sha256: ${entry.sha256}` : `text: ${entry.text}`);
  allowed.set(k, (allowed.get(k) ?? 0) + (entry.count ?? 1));
}
const unexpected = [...seen].filter(([k, count]) => count > (allowed.get(k) ?? 0)).map(([k, count]) => `${k} (seen ${count}, reviewed ${allowed.get(k) ?? 0})`);
const stale = [...allowed].filter(([k, count]) => (seen.get(k) ?? 0) < count).map(([k]) => k);

if (existsSync(sarifFile)) {
  const sarif = JSON.parse(readFileSync(sarifFile, "utf8"));
  for (const run of sarif.runs) run.results = run.results.filter((/** @type {any} */ result) => !result.suppressions?.length);
  writeFileSync(sarifFile, JSON.stringify(sarif));
}
if (!unexpected.length) writeFileSync(marker, `${new Date().toISOString()}\n`);

const blocking = results.filter(result => result.extra.severity === "ERROR");
console.log(`Semgrep: ${results.length} findings, ${blocking.length} blocking (ERROR); ${errors.length} scan errors, ${unexpected.length} beyond the reviewed baseline.`);
for (const result of blocking) console.log(`  finding: ${result.path}:${result.start.line} ${rule(result.check_id)}`);
for (const entry of unexpected) console.log(`  scan error: ${entry}`);
if (unexpected.length) console.log(`  Fix the scan error, or review it and add it to ${baselineFile} with a reason.`);
for (const entry of stale) console.log(`  note: no longer seen, remove from the baseline: ${entry}`);
process.exit(blocking.length || unexpected.length ? 1 : 0);
