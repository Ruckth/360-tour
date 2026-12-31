import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { checkFast, planChecks } from '../../scripts/check-fast.mjs';
import { CALLER_GUARD, findUsers, GUARDS, pickTests, relatedTests } from '../../scripts/lib/related-tests.mjs';

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), '360-check-fast-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

function write(file: string, text = file) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}
const remove = (file: string) => rmSync(path.join(root, file));
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
  cwd: root, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
});
const commit = (message: string) => { git('add', '.'); git('commit', '-qm', message); };

/** A work branch with one committed change; origin/main stays behind. */
function branch() {
  git('init', '-q', '--template=');
  for (const file of ['kept.ts', 'other.ts', 'package.json']) write(file);
  commit('Base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('switch', '-qc', 'work');
  write('branch.ts');
  commit('Change on the work branch');
}

type Result = Awaited<ReturnType<Parameters<typeof checkFast>[2]>>;
/** One run with stand-in checks. `changed` stays undefined when no check starts. */
async function run(args: string[] = [], result: Partial<Result> = {}, during = () => {}) {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  let changed: string[] | undefined, failed: string[] | undefined;
  try {
    const passed = await checkFast(root, args, async selection => {
      ({ changed, failed } = selection);
      during();
      return { passed: true, ...result };
    });
    return { passed, changed: changed?.sort(), failed, printed: log.mock.calls.flat().join('\n') };
  } finally { log.mockRestore(); }
}

it('checks the branch once, then nothing, then only the next edit', async () => {
  branch();
  write('other.ts', 'edited');
  const first = await run();
  expect(first.changed).toEqual(['branch.ts', 'other.ts']);
  expect(first.printed).toContain('no green run saved yet');

  commit('Commit the checked edit');
  const second = await run();
  expect(second).toMatchObject({ passed: true, changed: undefined });
  expect(second.printed).toContain('nothing changed since the last green run');
  expect(second.printed).toContain('Checked later');

  write('kept.ts', 'edited');
  expect((await run()).changed).toEqual(['kept.ts']);
  expect((await run(['--full'])).changed).toEqual(['branch.ts', 'kept.ts', 'other.ts']);
});

it('keeps a failed run selected and names the tests that failed', async () => {
  branch();
  write('kept.test.ts');
  await run();
  write('kept.ts', 'broken');
  expect((await run([], { passed: false, failed: ['kept.test.ts'] })).passed).toBe(false);
  write('other.ts', 'edited');
  expect(await run()).toMatchObject({ changed: ['kept.ts', 'other.ts'], failed: ['kept.test.ts'] });
  expect((await run()).changed).toBeUndefined();
});

it('selects an edit made while the checks run', async () => {
  branch();
  await run([], {}, () => write('kept.ts', 'edited'));
  expect((await run()).changed).toEqual(['kept.ts']);
});

it('selects new, deleted and renamed files, and leaves the real index alone', async () => {
  branch();
  await run();
  write('kept.ts', 'staged');
  git('add', 'kept.ts');
  write('kept.ts', 'unstaged');
  write('new folder/new.ts');
  write('capture.png');
  remove('other.ts');
  git('mv', 'branch.ts', 'moved.ts');
  const index = () => readFileSync(path.join(root, '.git/index'));
  const before = index();
  expect((await run()).changed).toEqual(['branch.ts', 'kept.ts', 'moved.ts', 'new folder/new.ts', 'other.ts']);
  expect((await run()).changed).toBeUndefined();
  expect(index().equals(before)).toBe(true);
});

it('returns to the merge base when it moved, a shared input changed or the green run is unusable', async () => {
  branch();
  await run();
  write('package.json', 'changed');
  const shared = await run();
  expect(shared.changed).toEqual(['branch.ts', 'package.json']);
  expect(shared.printed).toContain('package.json changed since the last green run');

  commit('Shared input');
  git('switch', '-qc', 'upstream', 'origin/main');
  write('upstream.ts');
  commit('Advance main');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('switch', '-q', 'work');
  expect((await run()).changed).toBeUndefined();
  git('merge', '-q', '--no-edit', 'origin/main');
  const moved = await run();
  expect(moved.changed).toEqual(['branch.ts', 'package.json']);
  expect(moved.printed).toContain('the merge base moved');

  const state = path.join(root, '.git/check-fast.json');
  writeFileSync(state, JSON.stringify({ ...JSON.parse(readFileSync(state, 'utf8')), tree: '0'.repeat(40) }));
  expect((await run([], { passed: false })).printed).toContain('Git no longer has the last green tree');
  writeFileSync(state, '{');
  expect((await run()).printed).toContain('unreadable');
});

it('neither reads nor saves the green run for named files and --base', async () => {
  branch();
  await run();
  write('kept.ts', 'edited');
  expect((await run(['kept.ts', './kept.ts', 'gone.ts'])).changed).toEqual(['gone.ts', 'kept.ts']);
  expect((await run(['--base', 'HEAD'])).changed).toEqual(['kept.ts']);
  expect((await run()).changed).toEqual(['kept.ts']);
  await expect(run(['../outside.ts'])).rejects.toThrow('inside this checkout');
  await expect(run(['--bsae', 'HEAD'])).rejects.toThrow('Unknown option');
});

it('keeps saying which tests a green run left to CI until one covers them', async () => {
  branch();
  write('far.test.ts');
  write('near.test.ts');
  expect((await run([], { left: ['far.test.ts', 'near.test.ts'] })).printed).toContain('Left to CI: 2 related test files past the time limit (far.test.ts, near.test.ts)');
  expect((await run()).printed).toContain('Left to CI: 2 related test files');
  write('kept.ts', 'edited');
  expect((await run([], { ran: ['near.test.ts'] })).printed).toContain('Left to CI: 1 related test file past the time limit (far.test.ts)');
});

/** The tests a change reaches, with their distance. */
function reached(sources: Record<string, string>, ...changed: string[]) {
  for (const [file, text] of Object.entries(sources)) write(file, text);
  return Object.fromEntries(relatedTests(findUsers(root, Object.keys(sources), changed), changed).map(({ file, steps }) => [file, steps]));
}

it('follows relative, @/ and convex/ imports, late imports and re-exports, but not types or packages', () => {
  const sources = {
    'src/a.ts': 'export const a = 1;', 'src/view/index.tsx': "export * from '../a.js';", 'convex/shared/money.ts': "import { v } from 'convex/values';", 'convex/values.ts': '',
    'tests/unit/alias.test.ts': "import {\n  a, // it's one\n} from '@/view';", 'tests/unit/late.test.ts': "const a = await import('@/a');",
    'tests/unit/convex.test.ts': "import { v } from 'convex/shared/money';", 'tests/unit/type.test.ts': "import type { A } from '@/a';\nimport { type B } from '@/a';",
    'tests/unit/disk.test.ts': "readFileSync('src/a.ts')",
  };
  expect(reached(sources, 'src/a.ts')).toEqual({ 'tests/unit/late.test.ts': 1, 'tests/unit/alias.test.ts': 2, 'tests/unit/disk.test.ts': 1 });
  expect(reached(sources, 'convex/shared/money.ts')).toEqual({ 'tests/unit/convex.test.ts': 1 });
  expect(reached(sources, 'convex/values.ts')).toEqual({});
  expect(reached(sources, 'tests/unit/type.test.ts')).toEqual({ 'tests/unit/type.test.ts': 0 });
});

it('reads a function full of comments at once', () => {
  const notes = Array.from({ length: 40 }, (_, index) => `  // note ${index} / about the next step`).join('\n');
  const started = performance.now();
  expect(reached({ 'src/a.ts': '', 'tests/unit/a.test.ts': `export const run = () => {\n${notes}\n  return 1 / 2\n}\nimport '@/a';` }, 'src/a.ts')).toEqual({ 'tests/unit/a.test.ts': 1 });
  expect(performance.now() - started).toBeLessThan(1_000);
});

it('names a guard that exists', () => {
  expect(readFileSync(GUARDS, 'utf8')).toContain(`it('${CALLER_GUARD}`);
});

it("finds a backend test by the functions it names, not by the files it globs", () => {
  const sources = {
    'convex/visits/warnings.ts': "import { rule } from './private/rules';", 'convex/visits/private/rules.ts': '', 'convex/visits/other.ts': '',
    'convex/glob.test.ts': "const modules = import.meta.glob('./**/*.ts');",
    'convex/path.test.ts': 'await t.query(api.visits\n  .warnings.list, {});', 'convex/internal.test.ts': 'await t.run(internal.visits.warnings.sweep);',
    'convex/name.test.ts': "makeFunctionReference('visits/warnings:list')", 'convex/other.test.ts': 'await t.query(api.visits.other.list);',
    'tests/support/desk.ts': 'export const open = () => t.query(api.visits.warnings.list);', 'tests/unit/desk.test.ts': "import { open } from '../support/desk';",
    'src/view.ts': 'useQuery(api.visits.warnings.list)', 'tests/unit/view.test.ts': "import '@/view';",
  };
  const named = { 'convex/path.test.ts': 1, 'convex/internal.test.ts': 1, 'convex/name.test.ts': 1, 'tests/unit/desk.test.ts': 2 };
  expect(reached(sources, 'convex/visits/warnings.ts')).toEqual(named);
  expect(reached(sources, 'convex/visits/private/rules.ts')).toEqual(Object.fromEntries(Object.entries(named).map(([file, steps]) => [file, steps + 1])));
});

it('runs the nearest and most specific tests that fit, and always the changed and failed ones', () => {
  const test = (file: string, steps: number, weight = 1) => ({ file, steps, weight });
  const pick = (limit: number, always: string[] = []) => pickTests([test('far', 2), test('shared', 1, 0.1), test('own', 1), test('changed', 0), test('failed', 9)],
    { always: new Set(always), limit, secondsOf: () => 10 });
  expect(pick(100)).toEqual({ run: ['changed', 'own', 'shared', 'far', 'failed'], left: [] });
  expect(pick(20)).toEqual({ run: ['changed', 'own'], left: ['shared', 'far', 'failed'] });
  expect(pick(5, ['changed', 'failed'])).toEqual({ run: ['changed', 'failed'], left: ['own', 'shared', 'far'] });
});

it('skips only the checks a change cannot affect, and says when it cannot tell', () => {
  const files = ['src/a.ts', 'src/a.css', 'docs/a.md', 'tests/unit/a.test.ts', 'eslint.config.mjs', 'scripts/eslint-rule.mjs'];
  for (const file of files) write(file, file === 'tests/unit/a.test.ts' ? "import '@/a';" : '');
  const plan = (...changed: string[]) => planChecks({ changed, files, failed: [] }, root);
  const nothing = { types: false, lint: [], lintAll: false, callers: false, tests: { run: [], left: [] }, unknown: [] };
  expect(plan('docs/a.md')).toMatchObject(nothing);
  expect(plan('src/a.css')).toMatchObject({ ...nothing, unknown: ['src/a.css'] });
  expect(plan('src/a.ts')).toMatchObject({ types: true, lint: ['src/a.ts'], lintAll: false, callers: true, tests: { run: ['tests/unit/a.test.ts'] } });
  expect(plan('bun.lock')).toMatchObject({ types: true, lintAll: true });
  expect(plan('src/deleted.ts')).toMatchObject({ types: true, lint: [], callers: true });
  expect(plan('eslint.config.mjs')).toMatchObject({ lintAll: true, lintCached: true });
  expect(plan('scripts/eslint-rule.mjs')).toMatchObject({ lintAll: true, lintCached: false });
});
