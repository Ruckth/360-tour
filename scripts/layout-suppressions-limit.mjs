#!/usr/bin/env node
// Per-file count limit for layout lint suppressions (output/layout-overflow plan, L2).
//
// eslint-suppressions.json records the layout/* violations that existed when each rule was turned
// on, as a count per file and rule. ESLint passes a file while its count of violations stays at or
// below the recorded number. This check stops the file from growing: compared with the base commit,
// no layout/* count may rise and no file may gain an entry. It is a count limit, not a ratchet:
// swapping one old violation for a new one in the same file still passes.
//
// A renamed file (git diff -M against the base) keeps its count under the new path, so folder moves
// (D6/D8) pass. The file holds only layout/* rules, and added lines under src/ may not disable a
// layout/* rule inline or disable every rule.
//
// Usage: node scripts/layout-suppressions-limit.mjs [base]
//   CI passes the PR base SHA or the push's previous SHA. Locally the default is the merge base with origin/main.
//
// After fixing old violations, prune with `bun run lint:eslint --prune-suppressions` and commit
// eslint-suppressions.json with the fix.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const FILE = "eslint-suppressions.json";
const PREFIX = "layout/";
const ZERO = /^0+$/;

/** @typedef {Record<string, Record<string, { count: number }>>} Suppressions */

/** @param {string} file */
const normalize = (file) => file.replace(/\\/g, "/").replace(/^\.\//, "");

/** Parses a suppressions file, with normalized paths. @param {string} text @param {string} label @returns {Suppressions} */
export function parseSuppressions(text, label) {
  const data = JSON.parse(text);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error(`${label} is not an object of files.`);
  /** @type {Suppressions} */
  const out = {};
  for (const [file, rules] of Object.entries(data)) {
    if (!rules || typeof rules !== "object") throw new Error(`${label}: ${file} has no rule counts.`);
    for (const [rule, entry] of Object.entries(rules)) {
      const count = Number(/** @type {any} */ (entry)?.count);
      if (!Number.isInteger(count) || count < 0) throw new Error(`${label}: ${file} ${rule} has no valid count.`);
      (out[normalize(file)] ??= {})[rule] = { count };
    }
  }
  return out;
}

/**
 * New path → old path for renames, from `git diff -M --name-status -z` output.
 * @param {string} output
 */
export function parseRenames(output) {
  const fields = output.split("\0");
  /** @type {Map<string, string>} */
  const renames = new Map();
  for (let i = 0; i < fields.length - 1;) {
    const status = fields[i];
    if (status.startsWith("R")) { renames.set(normalize(fields[i + 2]), normalize(fields[i + 1])); i += 3; }
    else if (status.startsWith("C")) i += 3;
    else i += 2;
  }
  return renames;
}

/**
 * Compares the head suppressions with the base. `bootstrap` means the base never had the file: the
 * baseline is being introduced, so its entries are listed for one review instead of failing.
 * @param {{ base: Suppressions, head: Suppressions, renames?: Map<string, string>, bootstrap?: boolean }} input
 */
export function compareSuppressions({ base, head, renames = new Map(), bootstrap = false }) {
  /** @type {string[]} */ const errors = [];
  /** @type {string[]} */ const entries = [];
  for (const [file, rules] of Object.entries(head)) {
    for (const [rule, { count }] of Object.entries(rules)) {
      if (!rule.startsWith(PREFIX)) {
        errors.push(`${file}: ${rule} is suppressed, but ${FILE} may hold only ${PREFIX}* rules. Fix the violation instead.`);
        continue;
      }
      const from = renames.get(file) ?? file;
      const before = base[from]?.[rule]?.count ?? 0;
      const moved = from === file ? "" : ` (renamed from ${from})`;
      entries.push(`${file}: ${rule} ${count}${moved}`);
      if (bootstrap || count <= before) continue;
      errors.push(before === 0
        ? `${file}: new entry for ${rule} (${count}). The per-file count limit allows no new files: new code must pass ${rule}.`
        : `${file}: ${rule} rose from ${before} to ${count}${moved}. The per-file count limit allows no increase.`);
    }
  }
  return { errors, entries };
}

/**
 * ESLint directives on added lines of a unified diff (`git diff -U0`) that switch off a layout/*
 * rule: a disable or inline config naming one, or a disable with no rule list. Only files under
 * src/ count, because only they run the layout rules.
 * @param {string} diff
 */
export function scanDirectives(diff) {
  /** @type {string[]} */ const errors = [];
  let file = "";
  let line = 0;
  let header = false;
  for (const text of diff.split("\n")) {
    if (text.startsWith("diff --git ")) { header = true; file = ""; continue; }
    if (header && text.startsWith("+++ ")) { file = text.startsWith("+++ b/") ? text.slice(6) : ""; continue; }
    const hunk = /^@@ -\S+ \+(\d+)/.exec(text);
    if (hunk) { header = false; line = Number(hunk[1]); continue; }
    if (header || !text.startsWith("+")) continue;
    const added = text.slice(1);
    const at = `${file}:${line++}`;
    if (!/^src\/.*\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(file) || file === "src/start-app/routeTree.gen.ts" || file.startsWith("src/components/reui/")) continue;
    if (/\beslint(-disable(-next-line|-line)?|-enable)?\b/.test(added) && added.includes(PREFIX)) {
      errors.push(`${at}: an inline ESLint directive names a ${PREFIX}* rule. Fix the class string instead (the lint message names the fix).`);
    } else if (/(\/\/|\/\*)\s*eslint-disable(-next-line|-line)?\s*(\*\/|--|$)/.test(added)) {
      errors.push(`${at}: an eslint-disable with no rule list also switches off the ${PREFIX}* rules. Name the rule it is for.`);
    }
  }
  return errors;
}

/** @param {string[]} args */
const git = (args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
/** @param {string[]} args */
const tryGit = (args) => { try { return git(args); } catch { return undefined; } };

/** The commit to compare with, or undefined when there is none (a root commit). @param {string | undefined} given */
function resolveBase(given) {
  if (!given) return git(["merge-base", "HEAD", "origin/main"]).trim();
  // A newly created branch has no before SHA: compare with the pushed commit's parent.
  if (ZERO.test(given)) return tryGit(["rev-parse", "--verify", "--quiet", "HEAD^"])?.trim() || undefined;
  if (tryGit(["cat-file", "-e", `${given}^{commit}`]) === undefined) tryGit(["fetch", "--no-tags", "origin", given]);
  if (tryGit(["cat-file", "-e", `${given}^{commit}`]) === undefined) {
    throw new Error(`Base commit ${given} is not available. The per-file count limit needs full history (actions/checkout fetch-depth: 0).`);
  }
  return given;
}

function main() {
  const base = resolveBase(process.argv[2]);
  const head = existsSync(FILE) ? parseSuppressions(readFileSync(FILE, "utf8"), FILE) : {};
  const baseText = base ? tryGit(["show", `${base}:${FILE}`]) : undefined;
  // Missing at the base: the baseline is new only if the file never existed in the base's history.
  const bootstrap = baseText === undefined && (!base || !git(["log", "-1", "--format=%H", base, "--", FILE]).trim());
  const baseCounts = baseText === undefined ? {} : parseSuppressions(baseText, `${FILE} at ${base}`);
  const renames = base ? parseRenames(git(["diff", "-M", "--name-status", "-z", "--no-ext-diff", base])) : new Map();
  const { errors, entries } = compareSuppressions({ base: baseCounts, head, renames, bootstrap });
  const diff = base ? git(["diff", "-U0", "--no-color", "--no-ext-diff", base, "--", "src"]) : "";
  errors.push(...scanDirectives(diff));

  const against = base ? base.slice(0, 12) : "an empty baseline";
  if (bootstrap && entries.length) {
    console.log(`${FILE} is new against ${against}: review this baseline once.\n  ${entries.join("\n  ")}\n`);
  }
  if (errors.length) {
    console.error(`Layout per-file count limit failed against ${against}:\n  ${errors.join("\n  ")}\n`);
    console.error(`Fix the new violations; don't raise counts, add files to ${FILE} or disable ${PREFIX}* rules inline.`);
    console.error(`After fixing old violations, run \`bun run lint:eslint --prune-suppressions\` and commit ${FILE} with the fix.`);
    process.exitCode = 1;
    return;
  }
  console.log(bootstrap
    ? `Layout per-file count limit: ${FILE} introduced with ${entries.length} entries.`
    : `Layout per-file count limit passed against ${against}: ${entries.length} entries, none above the base.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try { main(); }
  catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
}
