#!/usr/bin/env node
// Per-file count limit for layout lint suppressions (output/layout-overflow plan, L2).
//
// eslint-suppressions.json records the layout/* violations that existed when each rule was turned
// on, as a count per file and rule. ESLint passes a file while its violations stay at or below that
// count. Above it, ESLint reports every violation of that rule in the file (exit 1). Below it, the
// entry is unused and ESLint exits 2 ("There are suppressions left that do not occur anymore") until
// `bun run lint:eslint --prune-suppressions` rewrites the file. Commit the pruned file with the fix.
//
// This check keeps that file from growing and from being bypassed:
// 1. Compared with the base commit, every key is the canonical repo path of a tracked file, every
//    count a positive integer and every rule a layout/* rule. No count may rise and no file may gain
//    an entry. A renamed file (git diff -M) keeps its count under its new path, and each base entry
//    funds at most one head entry.
// 2. No inline directive, inline config or ignore may hide a layout/* violation. ESLint lints the
//    whole tree once, with the repository config and ignores, inline config switched off and only
//    the layout/* rules on. Its file/rule/count map must equal the layout/* entries of
//    eslint-suppressions.json: a hit with no entry fails, a count above or below its entry fails,
//    and an entry for a file ESLint doesn't lint (ignored, out of scope or missing) fails. ESLint
//    9.39's Node API can't apply suppressions, so the counts are compared here.
// It is a count limit, not a ratchet: swapping one old violation for another in the same file passes.
//
// Usage: node scripts/layout-suppressions-limit.mjs [base]
//   CI passes the PR base SHA or the push's previous SHA. Locally the default is the merge base with origin/main.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ESLint } from "eslint";

const FILE = "eslint-suppressions.json";
const PREFIX = "layout/";
const ZERO = /^0+$/;

/** @typedef {Record<string, Record<string, { count: number }>>} Suppressions */

/** A repo-relative POSIX path with no `./`, `..`, `//` or backslash, as ESLint writes keys. @param {string} key */
export const isCanonical = (key) =>
  key.length > 0 && !key.includes("\\") && !key.startsWith("/") && path.posix.normalize(key) === key && key !== ".." && !key.startsWith("../");

/** Reads a suppressions file, rejecting non-canonical keys and counts that aren't positive integers. @param {string} text @param {string} label @returns {Suppressions} */
export function parseSuppressions(text, label) {
  const data = JSON.parse(text);
  const isObject = (/** @type {unknown} */ value) => !!value && typeof value === "object" && !Array.isArray(value);
  if (!isObject(data)) throw new Error(`${label} is not an object of files.`);
  for (const [file, rules] of Object.entries(data)) {
    if (!isCanonical(file)) throw new Error(`${label}: "${file}" is not a canonical repo path (no ./, .., // or backslashes).`);
    if (!isObject(rules)) throw new Error(`${label}: ${file} has no rule counts.`);
    for (const [rule, entry] of Object.entries(rules)) {
      const count = isObject(entry) ? /** @type {{ count?: unknown }} */ (entry).count : undefined;
      if (typeof count !== "number" || !Number.isInteger(count) || count < 1) throw new Error(`${label}: ${file} ${rule} needs a positive integer count.`);
    }
  }
  // JSON.parse keeps the last of two identical keys, as ESLint's loader does, so this reads what ESLint reads.
  return data;
}

/**
 * Changed paths from `git diff -M --name-status -z`: the status, the head path, and the base path of a rename.
 * @param {string} output @returns {{ status: string, path: string, from?: string }[]}
 */
export function parseChanges(output) {
  const fields = output.split("\0");
  const changes = [];
  for (let i = 0; i < fields.length - 1;) {
    const status = fields[i];
    if (status.startsWith("R") || status.startsWith("C")) {
      changes.push(status.startsWith("R") ? { status, path: fields[i + 2], from: fields[i + 1] } : { status, path: fields[i + 2] });
      i += 3;
    } else { changes.push({ status, path: fields[i + 1] }); i += 2; }
  }
  return changes;
}

/**
 * Compares the head suppressions with the base. `bootstrap` means the base never had the file: the
 * baseline is being introduced, so its entries are listed for one review instead of failing.
 * @param {{ base: Suppressions, head: Suppressions, tracked: Set<string>, renames?: Map<string, string>, bootstrap?: boolean }} input
 */
export function compareSuppressions({ base, head, tracked, renames = new Map(), bootstrap = false }) {
  /** @type {string[]} */ const errors = [];
  /** @type {string[]} */ const entries = [];
  /** @type {Map<string, string>} base file and rule → the head file it funds */
  const funded = new Map();
  for (const [file, rules] of Object.entries(head)) {
    if (!tracked.has(file)) {
      errors.push(`${file}: not a tracked file at head. Remove its entry with \`bun run lint:eslint --prune-suppressions\`.`);
      continue;
    }
    for (const [rule, { count }] of Object.entries(rules)) {
      if (!rule.startsWith(PREFIX)) {
        errors.push(`${file}: ${rule} is suppressed, but ${FILE} may hold only ${PREFIX}* rules. Fix the violation instead.`);
        continue;
      }
      const from = renames.get(file) ?? file;
      const moved = from === file ? "" : ` (renamed from ${from})`;
      entries.push(`${file}: ${rule} ${count}${moved}`);
      if (bootstrap) continue;
      const before = base[from]?.[rule]?.count ?? 0;
      const claimant = funded.get(`${from}\0${rule}`);
      if (claimant) {
        errors.push(`${file}: ${rule} reuses the count of ${from}, which already funds ${claimant}. Each old entry can move to one file only.`);
        continue;
      }
      if (before) funded.set(`${from}\0${rule}`, file);
      if (count <= before) continue;
      errors.push(before === 0
        ? `${file}: new entry for ${rule} (${count}). The per-file count limit allows no new files: new code must pass ${rule}.`
        : `${file}: ${rule} rose from ${before} to ${count}${moved}. The per-file count limit allows no increase.`);
    }
  }
  return { errors, entries };
}

/**
 * ESLint with the repository config and ignores (or the given options), only the layout/* rules on,
 * and every inline directive and inline config ignored. A tree with nothing to lint scans as empty. @param {import("eslint").ESLint.Options} [options]
 */
export const inlineBlindESLint = (options = {}) =>
  new ESLint({ ...options, allowInlineConfig: false, errorOnUnmatchedPattern: false, ruleFilter: ({ ruleId }) => ruleId.startsWith(PREFIX) });

/**
 * Compares an inline-off lint of the whole tree with the layout/* entries of the suppressions file.
 * They must match exactly: a hit with no entry, a count above or below its entry, and an entry for a
 * file ESLint doesn't lint all fail. @param {import("eslint").ESLint.LintResult[]} results
 * @param {Suppressions} suppressions @param {string} [cwd]
 */
export function scanErrors(results, suppressions, cwd = process.cwd()) {
  /** @type {string[]} */ const errors = [];
  /** @type {Map<string, Map<string, number>>} */ const found = new Map();
  for (const result of results) {
    const file = path.relative(cwd, result.filePath).split(path.sep).join("/");
    /** @type {Map<string, number>} */ const counts = new Map();
    for (const message of result.messages) {
      if (message.fatal) errors.push(`${file}: ESLint can't parse it (${message.message}).`);
      else if (message.ruleId?.startsWith(PREFIX)) counts.set(message.ruleId, (counts.get(message.ruleId) ?? 0) + 1);
    }
    found.set(file, counts);
  }
  for (const file of [...new Set([...found.keys(), ...Object.keys(suppressions)])].sort()) {
    const counts = found.get(file);
    const rules = new Set([...(counts?.keys() ?? []), ...Object.keys(suppressions[file] ?? {}).filter((rule) => rule.startsWith(PREFIX))]);
    for (const rule of [...rules].sort()) {
      const hits = counts?.get(rule) ?? 0, entry = suppressions[file]?.[rule]?.count ?? 0;
      if (hits === entry) continue;
      errors.push(!counts
        ? `${file}: ${FILE} allows ${entry} ${rule} hit(s), but ESLint doesn't lint this file (ignored, not a lint target or missing). Remove the entry.`
        : hits > entry
        ? `${file}: ${hits} ${rule} hit(s) with inline comments ignored, ${entry} in ${FILE}. Fix the class string; no eslint-disable or eslint config comment may hide a ${PREFIX}* hit.`
        : `${file}: ${hits} ${rule} hit(s) with inline comments ignored, ${entry} in ${FILE}. Remove the extra count with \`bun run lint:eslint --prune-suppressions\`.`);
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

async function main() {
  const base = resolveBase(process.argv[2]);
  const head = existsSync(FILE) ? parseSuppressions(readFileSync(FILE, "utf8"), FILE) : {};
  const baseText = base ? tryGit(["show", `${base}:${FILE}`]) : undefined;
  // Missing at the base: the baseline is new only if the file never existed in the base's history.
  const bootstrap = baseText === undefined && (!base || !git(["log", "-1", "--format=%H", base, "--", FILE]).trim());
  const baseCounts = baseText === undefined ? {} : parseSuppressions(baseText, `${FILE} at ${base}`);
  const tracked = new Set(git(["ls-files", "-z"]).split("\0").filter((file) => file && existsSync(file)));
  /** @type {{ status: string, path: string, from?: string }[]} */
  const changes = base ? parseChanges(git(["diff", "-M", "--name-status", "-z", "--no-ext-diff", base])) : [];
  const renames = new Map(changes.flatMap((change) => change.from ? [[change.path, change.from]] : []));
  const { errors, entries } = compareSuppressions({ base: baseCounts, head, tracked, renames, bootstrap });
  // One inline-off lint of everything ESLint lints, found by ESLint itself (no paths passed as patterns).
  const results = await inlineBlindESLint().lintFiles(["."]);
  errors.push(...scanErrors(results, head));

  const against = base ? base.slice(0, 12) : "an empty baseline";
  if (bootstrap && entries.length) console.log(`${FILE} is new against ${against}: review this baseline once.\n  ${entries.join("\n  ")}\n`);
  if (errors.length) {
    console.error(`Layout per-file count limit failed against ${against}:\n  ${errors.join("\n  ")}\n`);
    console.error(`Fix the new violations; don't raise counts, add files to ${FILE} or hide ${PREFIX}* hits with inline comments or ignores.`);
    console.error(`After fixing old violations, run \`bun run lint:eslint --prune-suppressions\` and commit ${FILE} with the fix.`);
    process.exitCode = 1;
    return;
  }
  console.log(bootstrap
    ? `Layout per-file count limit: ${FILE} introduced with ${entries.length} entries, matching an inline-off scan of ${results.length} files.`
    : `Layout per-file count limit passed against ${against}: ${entries.length} entries, none above the base, matching an inline-off scan of ${results.length} files.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
}
