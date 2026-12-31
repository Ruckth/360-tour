// Which unit tests a change can affect, read from the imports and API paths written in the source.
// Vitest's own `related` can't tell: most backend tests load all of convex/ through
// import.meta.glob("./**/*.ts"), so one backend edit selects every one of them.
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST_CODE = /^tests\/|^convex\/testing\/|\.test(?:-support)?\.ts$/;
// Each part of the clause can match in one way only. With two ways through a comment, a few comment lines in an
// exported function take minutes.
const STATIC_IMPORT = /^[ \t]*(?:import|export)\s+(?!type\s)((?:[^"'`;/]|\/\/.*\n|\/(?!\/))*?\bfrom\s*)?["']([^"']+)["']/gm;
const LATE_IMPORT = /\b(?:import|importActual|require|new URL)(?:<\w+>)?\(\s*["'`]([^"'`]+)["'`]/g;
const API_PATH = /\b(?:api|internal)((?:\s*\.\s*\w+)+)/g;
const FUNCTION_NAME = /["'`]([\w/-]+):\w+["'`]/g;

/** Reads the whole repository and quotes many paths; check:fast runs the part that can fail from an ordinary edit. */
export const GUARDS = 'tests/unit/architecture-guards.test.ts';
/** That part. Vitest passes when no test has this name, so check-fast.test.ts looks for it. */
export const CALLER_GUARD = 'gives every exported Convex function a non-test caller';

/** The same tests vitest-projects.mjs finds. @param {string} file */
export const isUnitTest = file => /^(?:tests\/unit|convex)\/.*\.test\.ts$/.test(file);

/** Resolves the way vitest.config.ts does. @param {string} from @param {string} specifier @param {Set<string>} files */
function resolveImport(from, specifier, files) {
  const base = specifier.startsWith('@/') ? `src/${specifier.slice(2)}`
    : /^convex\/(?!(?:server|values|browser|react|react-clerk)$)/.test(specifier) ? specifier
      : specifier.startsWith('.') ? path.posix.join(path.posix.dirname(from), specifier) : null;
  if (base === null) return undefined;
  const bare = base.replace(/\.[cm]?js$/, '');
  return [base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, `${base}.js`, `${bare}.ts`, `${bare}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find(file => files.has(file));
}

/** The files one source file uses. @param {string} file @param {string} text @param {Set<string>} files */
function usedFiles(file, text, files) {
  /** @type {Set<string | undefined>} */
  const used = new Set();
  for (const [, clause, specifier] of text.matchAll(STATIC_IMPORT)) {
    const names = /^\s*\{([^}]*)\}/.exec(clause ?? '')?.[1].split(',').map(name => name.trim()).filter(Boolean);
    if (!names?.length || !names.every(name => name.startsWith('type '))) used.add(resolveImport(file, specifier, files));
  }
  for (const [, specifier] of text.matchAll(LATE_IMPORT)) used.add(resolveImport(file, specifier, files));
  if (TEST_CODE.test(file)) {
    for (const [, names] of text.matchAll(API_PATH)) {
      const parts = names.split('.').slice(1).map(name => name.trim());
      used.add([parts, parts.slice(0, -1)].map(module => `convex/${module.join('/')}.ts`).find(module => files.has(module)));
    }
    for (const [, module] of text.matchAll(FUNCTION_NAME)) used.add(resolveImport(file, `convex/${module}`, files));
  }
  used.delete(undefined);
  used.delete(file);
  return /** @type {Set<string>} */ (used);
}

/**
 * For each file, the files that use it.
 * @param {string} root
 * @param {string[]} files every file in the working tree
 * @param {string[]} changed including deleted files
 */
export function findUsers(root, files, changed) {
  // A deleted file stays resolvable, so the tests of what still imports it are found.
  const known = new Set([...files, ...changed]);
  /** @type {Map<string, string[]>} */
  const users = new Map();
  /** @param {string} file @param {string} user */
  const link = (file, user) => { const list = users.get(file); if (list) list.push(user); else users.set(file, [user]); };
  for (const file of files) {
    if (!SOURCE.test(file)) continue;
    const text = readFileSync(path.join(root, file), 'utf8');
    for (const used of usedFiles(file, text, known)) link(used, file);
    // A test that reads a changed file from disk usually writes its path.
    if (isUnitTest(file) && file !== GUARDS) for (const read of changed) if (read !== file && text.includes(read)) link(read, file);
  }
  return users;
}

/**
 * Tests with their distance from the change: 0 is a changed test, 1 uses a changed file, and so on. `weight` splits each
 * file's share among its users, so the only test of a changed file comes before one of a hundred.
 * @param {Map<string, string[]>} users
 * @param {string[]} changed
 */
export function relatedTests(users, changed) {
  const reached = new Map(changed.map(file => [file, { steps: 0, weight: 1 }]));
  // A Map also visits the entries added while it is read, so this goes outwards one step at a time.
  for (const [file, { steps, weight }] of reached) {
    const list = users.get(file) ?? [];
    for (const user of list) {
      const known = reached.get(user);
      if (!known) reached.set(user, { steps: steps + 1, weight: weight / list.length });
      else if (known.steps === steps + 1) known.weight += weight / list.length;
    }
  }
  return [...reached].filter(([file]) => isUnitTest(file)).map(([file, reach]) => ({ file, ...reach }));
}

/**
 * The nearest tests that fit in `limit` seconds. `always` runs whatever it takes.
 * @param {ReturnType<typeof relatedTests>} tests
 * @param {{ always: Set<string>, limit: number, secondsOf: (file: string) => number }} options
 */
export function pickTests(tests, { always, limit, secondsOf }) {
  const entries = tests.map(test => ({ ...test, seconds: secondsOf(test.file), first: always.has(test.file) }));
  entries.sort((a, b) => Number(b.first) - Number(a.first) || a.steps - b.steps || b.weight / b.seconds - a.weight / a.seconds || a.file.localeCompare(b.file));
  let spent = 0;
  const cut = entries.findIndex(({ first, seconds }) => { spent += seconds; return !first && spent > limit; });
  const files = entries.map(({ file }) => file);
  return cut < 0 ? { run: files, left: [] } : { run: files.slice(0, cut), left: files.slice(cut) };
}
