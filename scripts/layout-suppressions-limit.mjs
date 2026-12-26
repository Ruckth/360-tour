#!/usr/bin/env node
// Per-file count limit for layout lint suppressions (output/layout-overflow plan, L2).
//
// eslint-suppressions.json holds a count per file and layout/* rule. ESLint fails a file above its
// count, and exits 2 below it until `bun run lint:eslint --prune-suppressions` rewrites the file.
// This check keeps the file from growing or being bypassed:
// 1. Against the base commit, no count may rise and no file may gain an entry. A renamed file keeps
//    its count, and each base entry funds at most one head entry.
// 2. ESLint's Node API doesn't apply suppressions, so the whole tree is linted once with inline config
//    off and only layout/* rules on. Its file/rule counts must equal the entries exactly, so no
//    disable comment, inline config or ignore can hide a hit.
// It is a count limit, not a ratchet: swapping one old violation for another in a file passes.
//
// Usage: node scripts/layout-suppressions-limit.mjs [base]
//   CI passes the PR base SHA or the push's previous SHA. Locally the default is the merge base with origin/main.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ESLint } from "eslint";

const FILE = "eslint-suppressions.json";
const PREFIX = "layout/";

/** @typedef {Record<string, Record<string, { count: number }>>} Suppressions */

/** A repo-relative POSIX path with no `./`, `..`, `//` or backslash, as ESLint writes keys. @param {string} key */
const isCanonical = (key) =>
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
    const status = fields[i++];
    const first = fields[i++];
    const file = status.startsWith("R") || status.startsWith("C") ? fields[i++] : first;
    changes.push(status.startsWith("R") ? { status, path: file, from: first } : { status, path: file });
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
    const from = renames.get(file) ?? file;
    const moved = from === file ? "" : ` (renamed from ${from})`;
    for (const [rule, { count }] of Object.entries(rules)) {
      if (!rule.startsWith(PREFIX)) {
        errors.push(`${file}: ${rule} is suppressed, but ${FILE} may hold only ${PREFIX}* rules. Fix the violation instead.`);
        continue;
      }
      entries.push(`${file}: ${rule} ${count}${moved}`);
      if (bootstrap) continue;
      const before = base[from]?.[rule]?.count ?? 0;
      const key = `${from}\0${rule}`;
      const claimant = funded.get(key);
      if (claimant) {
        errors.push(`${file}: ${rule} reuses the count of ${from}, which already funds ${claimant}. Each old entry can move to one file only.`);
        continue;
      }
      if (before) funded.set(key, file);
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

const WALK_SKIP = new Set([".git", "node_modules"]);

/** @param {unknown} setting */
function isRuleEnabled(setting) {
  const level = Array.isArray(setting) ? setting[0] : setting;
  return level !== 0 && level !== "off" && level !== undefined;
}

/**
 * Discovers every non-ignored file in `cwd` whose resolved ESLint config enables at least one `layout/*` rule.
 * Avoids parsing thousands of backend/test files that have no `layout/*` rules configured while keeping
 * config-driven discovery (expanding `layout/*` globs in eslint.config.mjs includes those files automatically).
 * @param {ESLint} eslint @param {string} [cwd] @returns {Promise<string[]>}
 */
export async function layoutTargetFiles(eslint, cwd = process.cwd()) {
  /** @type {string[]} */ const candidates = [];
  /** @param {string} dir @param {string} prefix */
  const walk = (dir, prefix) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!WALK_SKIP.has(entry.name)) walk(path.join(dir, entry.name), prefix ? `${prefix}/${entry.name}` : entry.name);
      } else if (entry.isFile()) {
        candidates.push(prefix ? `${prefix}/${entry.name}` : entry.name);
      }
    }
  };
  walk(cwd, "");
  /** @type {string[]} */ const targets = [];
  for (const rel of candidates) {
    const abs = path.join(cwd, rel);
    if (await eslint.isPathIgnored(abs)) continue;
    const config = await eslint.calculateConfigForFile(abs);
    if (config?.rules && Object.entries(config.rules).some(([rule, setting]) => rule.startsWith(PREFIX) && isRuleEnabled(setting))) {
      targets.push(abs);
    }
  }
  return targets;
}

/** Lints only files with active `layout/*` rules using the provided inline-blind ESLint instance.
 * @param {ESLint} eslint @param {string} [cwd]
 */
export async function scanLayoutTree(eslint, cwd = process.cwd()) {
  const targets = await layoutTargetFiles(eslint, cwd);
  return targets.length ? eslint.lintFiles(targets) : [];
}

/**
 * @param {import("eslint").ESLint.LintResult[]} results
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
      if (!counts) {
        errors.push(`${file}: ${FILE} allows ${entry} ${rule} hit(s), but ESLint doesn't lint this file (ignored, not a lint target or missing). Remove the entry.`);
        continue;
      }
      const fix = hits > entry
        ? `Fix the class string; no eslint-disable or eslint config comment may hide a ${PREFIX}* hit.`
        : "Remove the extra count with `bun run lint:eslint --prune-suppressions`.";
      errors.push(`${file}: ${hits} ${rule} hit(s) with inline comments ignored, ${entry} in ${FILE}. ${fix}`);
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
  if (/^0+$/.test(given)) return tryGit(["rev-parse", "--verify", "--quiet", "HEAD^"])?.trim() || undefined;
  const check = ["cat-file", "-e", `${given}^{commit}`];
  if (tryGit(check) !== undefined) return given;
  tryGit(["fetch", "--no-tags", "origin", given]);
  if (tryGit(check) === undefined) {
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
  const changes = base ? parseChanges(git(["diff", "-M", "--name-status", "-z", "--no-ext-diff", base])) : [];
  const renames = new Map(changes.flatMap((change) => change.from ? [[change.path, change.from]] : []));
  const { errors, entries } = compareSuppressions({ base: baseCounts, head, tracked, renames, bootstrap });
  // Only files with active layout/* rules in the resolved ESLint config are parsed and linted.
  const results = await scanLayoutTree(inlineBlindESLint());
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
