#!/usr/bin/env node
// Checks what changed since this checkout's last green run: node scripts/check-fast.mjs [--full] [--base <ref>] [files...]
//
// Without a usable green run it checks everything since the merge base with origin/main, and --full asks for that.
// --base and explicit files neither read nor save the green run. The Git hooks and CI still check the whole repository.
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { secondsOf } from '../.github/scripts/unit-shard.mjs';
import { findUsers, GUARDS, isUnitTest, pickTests, relatedTests, SOURCE } from './lib/related-tests.mjs';

/** @typedef {{ changed: string[], files: string[], failed: string[] }} Selection `failed`: tests the last run saw fail. */
/** @typedef {{ passed: boolean, ran?: string[], left?: string[], failed?: string[] }} Result test files; `left` went to CI. */

// CI seconds of related tests in one run, so they end about when the type checks do. In thirteen merged PRs, 122 of
// the 138 tests that changed fitted when their sources were edited one at a time; three times the limit fitted 128.
const TEST_SECONDS = 40;
// Untracked files worth comparing. Captures and recordings stay out of Git's objects.
const RECORDED = /\.(?:[cm]?[jt]sx?|css|html|jsonc?|md|sh|toml|txt|ya?ml)$/;
// Local lint rules, and what they import. ESLint's cache doesn't notice an edit to one.
const LINT_RULES = /^scripts\/(?:eslint-[^/]+|lib\/(?!related-tests)[^/]+)$/;
// A change here can change a linter's answer for files nobody edited.
const LINT_INPUTS = [LINT_RULES, /^(?:eslint\.config\.mjs|eslint-suppressions\.json|\.oxlintrc\.json|bun\.lock)$/];
const SHARED_INPUTS = [...LINT_INPUTS, /^(?:package\.json|vitest\.config\.ts)$/, /(?:^|\/)tsconfig[^/]*\.json$/,
  /^tests\/unit\/(?:dom-setup|convex-components|start-entries\.fixture)\.ts$/, /^scripts\/(?:check-fast|vitest-projects|typecheck|lib\/related-tests)\.mjs$/];

/** @param {string[]} args */
export function parseArguments(args) {
  /** @type {{ base: string, full: boolean, files: string[], usesGreen: boolean }} */
  const options = { base: 'origin/main', full: false, files: [], usesGreen: true };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--') { options.files.push(...args.slice(index + 1)); break; }
    if (arg === '--full') options.full = true;
    else if (arg === '--base') {
      options.base = args[++index] ?? '';
      if (!options.base || options.base.startsWith('-')) throw new Error('--base needs a Git ref');
      options.usesGreen = false;
    } else if (arg.startsWith('-')) throw new Error(`Unknown option ${arg}. Put -- before file names that start with a dash.`);
    else options.files.push(arg);
  }
  if (options.files.length) options.usesGreen = false;
  return options;
}

/** @param {number} number @param {string} noun */
const count = (number, noun) => `${number} ${noun}${number === 1 ? '' : 's'}`;
/** @param {string} cwd @param {NodeJS.ProcessEnv} [env] @returns {(...args: string[]) => string} */
const gitIn = (cwd, env) => (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024, stdio: 'pipe' });
/** @param {string} output */
const names = output => output.split('\0').filter(Boolean);

/** Records the working tree as a Git tree without touching the real index. @param {string} cwd @param {string} gitDirectory */
function snapshot(cwd, gitDirectory) {
  const directory = mkdtempSync(path.join(tmpdir(), 'check-fast-'));
  try {
    const index = path.join(directory, 'index'), source = path.join(gitDirectory, 'index');
    copyFileSync(source, index);
    // Git compares this time with file times to catch an edit made right after staging. A newer copy would hide it.
    const { atime, mtime } = statSync(source);
    utimesSync(index, atime, mtime);
    const git = gitIn(cwd, { GIT_INDEX_FILE: index });
    git('add', '--update');
    const added = names(git('ls-files', '--others', '--exclude-standard', '-z')).filter(file => RECORDED.test(file));
    if (added.length) git('update-index', '--add', '--replace', '--', ...added);
    return git('write-tree').trim();
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

/** @param {string} stateFile @returns {{ tree?: string, mergeBase?: string, left: string[], failed: string[], broken?: boolean }} */
function readState(stateFile) {
  try {
    const { tree, mergeBase, left, failed } = JSON.parse(readFileSync(stateFile, 'utf8'));
    return { tree, mergeBase, left: left ?? [], failed: failed ?? [] };
  } catch (error) {
    return { left: [], failed: [], broken: /** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT' };
  }
}

/** Selects the files, runs the checks on them and keeps the tree when they pass.
 * @param {string} cwd @param {string[]} argv @param {(selection: Selection) => Promise<Result>} runChecks
 */
export async function checkFast(cwd, argv, runChecks) {
  const options = parseArguments(argv);
  const git = gitIn(cwd);
  const gitDirectory = path.resolve(cwd, git('rev-parse', '--git-dir').trim());
  const stateFile = path.join(gitDirectory, 'check-fast.json');
  // Taken before the checks, so an edit made while they run is selected next time.
  const tree = snapshot(cwd, gitDirectory);
  const files = names(git('ls-tree', '-r', '-z', '--name-only', tree));
  /** @param {string} from */
  const since = from => names(git('diff', '--name-only', '--no-renames', '-z', from, tree, '--'));

  if (!options.usesGreen) {
    const changed = options.files.length ? [...new Set(options.files.map(file => {
      const relative = path.relative(cwd, path.resolve(cwd, file)).split(path.sep).join('/');
      if (!relative || relative.startsWith('../')) throw new Error(`Expected a file inside this checkout: ${file}`);
      return relative;
    }))] : since(git('merge-base', 'HEAD', options.base).trim());
    console.log(`check:fast: ${count(changed.length, 'file')} (${options.files.length ? 'as named' : `since the merge base with ${options.base}`})`);
    const result = await runChecks({ changed, files, failed: [] });
    sayWhatIsLeft(result.left ?? []);
    return result.passed;
  }

  const mergeBase = git('merge-base', 'HEAD', options.base).trim();
  const state = readState(stateFile);
  /** @type {string[] | undefined} */
  let edits;
  let reason = options.full ? '--full' : state.broken ? 'the saved green run is unreadable' : !state.tree ? 'no green run saved yet'
    : state.mergeBase !== mergeBase ? 'the merge base moved since the last green run' : '';
  if (!reason && state.tree) {
    try { edits = since(state.tree); } catch { reason = 'Git no longer has the last green tree'; }
    const shared = edits?.find(file => SHARED_INPUTS.some(input => input.test(file)));
    if (shared) { edits = undefined; reason = `${shared} changed since the last green run`; }
  }
  if (edits && !edits.length) {
    console.log('check:fast: nothing changed since the last green run (--full checks the whole branch again)');
    sayWhatIsLeft(state.left);
    return true;
  }
  const changed = edits ?? since(mergeBase);
  console.log(`check:fast: ${count(changed.length, 'changed file')} since ${edits ? 'the last green run' : `the merge base with ${options.base} (${reason})`}`);
  const exists = new Set(files);
  const { passed, ran = [], left = [], failed = [] } = await runChecks({ changed, files, failed: state.failed.filter(file => exists.has(file)) });
  // Tests an earlier green run left to CI stay listed until a later run covers them.
  const stillLeft = [...new Set([...edits ? state.left : [], ...left])].filter(file => exists.has(file) && !ran.includes(file));
  sayWhatIsLeft(stillLeft);
  writeFileSync(stateFile, JSON.stringify(passed ? { tree, mergeBase, left: stillLeft } : { tree: state.tree, mergeBase: state.mergeBase, left: state.left, failed }));
  return passed;
}

/** @param {string[]} left */
function sayWhatIsLeft(left) {
  if (left.length) console.log(`Left to CI: ${count(left.length, 'related test file')} past the time limit${left.length <= 3 ? ` (${left.join(', ')})` : ''}.`);
  console.log('Not run here: typed oxlint on unchanged files and import cycles (pre-push); other tests, repository guards, knip, build and E2E (CI).');
}

/** What each check has to look at. @param {Selection} selection @param {string} root */
export function planChecks({ changed, files, failed }, root) {
  const exists = new Set(files);
  const sources = changed.filter(file => SOURCE.test(file));
  const users = findUsers(root, files, changed);
  const always = new Set([...changed.filter(file => isUnitTest(file) && exists.has(file)), ...failed]);
  const related = relatedTests(users, changed).filter(({ file }) => exists.has(file));
  const missing = failed.filter(file => !related.some(test => test.file === file)).map(file => ({ file, steps: 0, weight: 1 }));
  return {
    types: changed.some(file => SOURCE.test(file) || file.endsWith('.json')),
    lint: sources.filter(file => exists.has(file)),
    lintAll: changed.some(file => LINT_INPUTS.some(input => input.test(file))),
    lintCached: !changed.some(file => LINT_RULES.test(file)),
    tests: pickTests([...related, ...missing], { always, limit: TEST_SECONDS, secondsOf: file => secondsOf(file, statSync(path.join(root, file)).size) }),
    // The guard reads callers in these folders, so losing the last caller of a function counts too.
    callers: sources.some(file => /^(?:convex|src|scripts)\//.test(file) && !isUnitTest(file)),
    unknown: changed.filter(file => !SOURCE.test(file) && !/\.md$/.test(file) && !users.has(file)),
  };
}

/** @param {string} root @param {Selection} selection @returns {Promise<Result>} */
async function runSteps(root, selection) {
  const plan = planChecks(selection, root);
  const bin = (/** @type {string} */ name) => path.join(root, 'node_modules/.bin', name);
  /** @type {Set<import('node:child_process').ChildProcess>} */
  const running = new Set();
  // heavy.mjs passes the signal on to its own command and gives its slot back.
  for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])) process.once(signal, () => { for (const child of running) child.kill(signal); process.exit(1); });
  let passed = true;

  /** @param {string} name @param {string} command @param {string[]} args @param {NodeJS.ProcessEnv} [env] */
  async function step(name, command, args, env) {
    const started = performance.now();
    let output = '';
    const code = await new Promise(resolve => {
      const child = spawn(command, args, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
      running.add(child);
      for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', chunk => { output += chunk; });
      child.once('error', error => { output += error.message; resolve(1); });
      child.once('close', status => { running.delete(child); resolve(status ?? 1); });
    });
    if (code !== 0) passed = false;
    console.log(`${code === 0 ? 'PASS' : 'FAIL'}  ${name}  ${((performance.now() - started) / 1000).toFixed(1)}s`);
    if (code !== 0) console.log(output.trim());
  }

  const lint = plan.lintAll ? 'whole repository' : count(plan.lint.length, 'file');
  const types = async (/** @type {string} */ project) => { if (plan.types) await step(`types: ${project}`, process.execPath, ['scripts/typecheck.mjs', project]); };
  /** @type {string[]} */
  let failed = [];
  // Three lanes of about the same length, each with one heavy process at a time. Type checks and typed oxlint also
  // wait for one of the Mac's two shared slots (scripts/heavy.mjs).
  await Promise.all([
    (async () => { await types('app'); await types('convex'); })(),
    (async () => {
      await types('tests');
      if (plan.lintAll || plan.lint.length) await step(`typed oxlint: ${lint}`, process.execPath,
        ['scripts/heavy.mjs', bin('oxlint'), '--type-aware', '-A', 'all', '-D', 'typescript/no-floating-promises', ...plan.lintAll ? [] : ['--no-error-on-unmatched-pattern', ...plan.lint]],
        { HEAVY_DIR: path.join(homedir(), '.cache/agent-typecheck'), HEAVY_SLOTS: process.env.HEAVY_SLOTS ?? '2' });
      if (plan.callers && !plan.tests.run.includes(GUARDS)) await step('every Convex function has a caller', bin('vitest'), ['run', GUARDS, '-t', 'gives every exported Convex function a non-test caller']);
    })(),
    (async () => {
      if (plan.lintAll || plan.lint.length) await step(`ESLint: ${lint}`, bin('eslint'), ['--max-warnings', '0', '--no-warn-ignored',
        ...plan.lintCached ? ['--cache', '--cache-strategy', 'content', '--cache-location', 'node_modules/.cache/eslint'] : [], ...plan.lintAll ? ['--concurrency', '4', '.'] : plan.lint]);
      if (!plan.tests.run.length) return;
      const directory = mkdtempSync(path.join(tmpdir(), 'check-fast-'));
      try {
        const report = path.join(directory, 'tests.json');
        // CI's timeout: with the type checks next to them on a busy Mac, slow tests pass the usual 5 s.
        await step(`related tests: ${count(plan.tests.run.length, 'file')}`, bin('vitest'), ['run', '--testTimeout=20000', '--reporter=default', '--reporter=json', `--outputFile.json=${report}`, ...plan.tests.run]);
        failed = failedTests(root, report, plan.tests.run);
      } finally { rmSync(directory, { recursive: true, force: true }); }
    })(),
  ]);

  if (!plan.types && !plan.lint.length && !plan.tests.run.length) console.log('No code changed: types, lint and tests skipped.');
  if (plan.unknown.length) console.log(`Can't tell which tests read ${plan.unknown.slice(0, 3).join(', ')}${plan.unknown.length > 3 ? ` and ${plan.unknown.length - 3} more` : ''}. CI runs them all.`);
  return { passed, ran: plan.tests.run, left: plan.tests.left, failed };
}

/** All of them when Vitest stopped before it wrote its report. @param {string} root @param {string} report @param {string[]} ran */
function failedTests(root, report, ran) {
  try {
    /** @type {{ testResults: { name: string, status: string }[] }} */
    const { testResults } = JSON.parse(readFileSync(report, 'utf8'));
    return testResults.filter(({ status }) => status !== 'passed').map(({ name }) => path.relative(root, name).split(path.sep).join('/'));
  } catch { return ran; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const started = performance.now();
  try {
    const passed = await checkFast(root, process.argv.slice(2), selection => runSteps(root, selection));
    console.log(`check:fast: ${passed ? 'PASS' : 'FAIL'} in ${((performance.now() - started) / 1000).toFixed(1)}s`);
    if (!passed) process.exitCode = 1;
  } catch (error) {
    console.error(`check:fast: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
