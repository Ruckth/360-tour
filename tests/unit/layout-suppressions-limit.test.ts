// The per-file count limit on eslint-suppressions.json (scripts/layout-suppressions-limit.mjs): old
// layout/* violations may shrink or move with a renamed file, never grow, and never spread to new
// files; an inline-off scan of the whole tree must match the file exactly, so no inline directive,
// inline config or ignore can hide a layout/* hit.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ESLint, type Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { afterAll, describe, expect, it } from 'vitest';
import layout, { blockingRules } from '../../scripts/eslint-layout.mjs';
import { compareSuppressions, inlineBlindESLint, layoutTargetFiles, parseChanges, parseSuppressions, scanErrors, scanLayoutTree } from '../../scripts/layout-suppressions-limit.mjs';

type Suppressions = Record<string, Record<string, { count: number }>>;

const fr = 'layout/no-bare-fr-track';
const truncate = 'layout/no-truncate-on-flex';
const refund = 'src/components/checkout/RefundForm.tsx';
const editor = 'src/components/admin/AdminPropertyEditor.tsx';
const base = { [refund]: { [fr]: { count: 3 } }, [editor]: { [truncate]: { count: 2 } } };
const tracked = new Set([refund, editor, 'src/components/stock/StockBinPanel.tsx', 'src/lib/utils.ts']);

describe('compareSuppressions', () => {
  it('passes unchanged and lower counts, and removed entries', () => {
    expect(compareSuppressions({ base, head: base, tracked }).errors).toEqual([]);
    expect(compareSuppressions({ base, head: { [refund]: { [fr]: { count: 1 } } }, tracked }).errors).toEqual([]);
    expect(compareSuppressions({ base, head: {}, tracked }).errors).toEqual([]);
  });

  it('fails a higher count, a new file and a new rule in an old file', () => {
    const head = { ...base, [refund]: { [fr]: { count: 4 }, [truncate]: { count: 1 } }, 'src/components/stock/StockBinPanel.tsx': { [fr]: { count: 1 } } };
    expect(compareSuppressions({ base, head, tracked }).errors).toEqual([
      `${refund}: ${fr} rose from 3 to 4. The per-file count limit allows no increase.`,
      `${refund}: new entry for ${truncate} (1). The per-file count limit allows no new files: new code must pass ${truncate}.`,
      `src/components/stock/StockBinPanel.tsx: new entry for ${fr} (1). The per-file count limit allows no new files: new code must pass ${fr}.`,
    ]);
  });

  describe('renames', () => {
    const moved = 'src/shared/patterns/AdminPropertyEditor.tsx';
    const renames = new Map([[moved, editor]]);
    const afterMove = new Set([refund, moved]);

    it('lets a renamed file keep its count under the new path, and nothing more', () => {
      expect(compareSuppressions({ base, head: { [refund]: base[refund], [moved]: { [truncate]: { count: 2 } } }, tracked: afterMove, renames }).errors).toEqual([]);
      expect(compareSuppressions({ base, head: { [moved]: { [truncate]: { count: 3 } } }, tracked: afterMove, renames }).errors).toEqual([
        `${moved}: ${truncate} rose from 2 to 3 (renamed from ${editor}). The per-file count limit allows no increase.`,
      ]);
      // Without a rename, a count that moves to another file is a new entry.
      expect(compareSuppressions({ base, head: { [moved]: { [truncate]: { count: 2 } } }, tracked: afterMove }).errors).toHaveLength(1);
    });

    it('rejects the old key kept after a move', () => {
      const head = { [editor]: { [truncate]: { count: 2 } }, [moved]: { [truncate]: { count: 2 } } };
      expect(compareSuppressions({ base, head, tracked: afterMove, renames }).errors).toEqual([
        `${editor}: not a tracked file at head. Remove its entry with \`bun run lint:eslint --prune-suppressions\`.`,
      ]);
    });

    it('lets one old entry fund only one file when the old path is reused', () => {
      const head = { [editor]: { [truncate]: { count: 2 } }, [moved]: { [truncate]: { count: 2 } } };
      expect(compareSuppressions({ base, head, tracked: new Set([editor, moved]), renames }).errors).toEqual([
        `${moved}: ${truncate} reuses the count of ${editor}, which already funds ${editor}. Each old entry can move to one file only.`,
      ]);
    });
  });

  it('rejects the key of a deleted file', () => {
    expect(compareSuppressions({ base, head: base, tracked: new Set([refund]) }).errors).toEqual([
      `${editor}: not a tracked file at head. Remove its entry with \`bun run lint:eslint --prune-suppressions\`.`,
    ]);
  });

  it('accepts only layout/* rules', () => {
    const head = { ...base, 'src/lib/utils.ts': { 'no-console': { count: 1 } } };
    const error = 'src/lib/utils.ts: no-console is suppressed, but eslint-suppressions.json may hold only layout/* rules. Fix the violation instead.';
    expect(compareSuppressions({ base, head, tracked }).errors).toEqual([error]);
    expect(compareSuppressions({ base: {}, head, tracked, bootstrap: true }).errors).toEqual([error]);
  });

  it('lists a new baseline for review instead of failing it', () => {
    const { errors, entries } = compareSuppressions({ base: {}, head: base, tracked, bootstrap: true });
    expect(errors).toEqual([]);
    expect(entries).toEqual([`${refund}: ${fr} 3`, `${editor}: ${truncate} 2`]);
    // Once a base exists (or existed and was deleted), a missing key counts as zero.
    expect(compareSuppressions({ base: {}, head: base, tracked }).errors).toHaveLength(2);
  });
});

describe('parseSuppressions', () => {
  const json = (data: unknown) => JSON.stringify(data);

  it('accepts canonical keys with positive integer counts', () => {
    expect(parseSuppressions(json(base), 'x')).toEqual(base);
  });

  it.each([
    ['a ./ key after the canonical one', { [editor]: { [truncate]: { count: 2 } }, [`./${editor}`]: { [truncate]: { count: 2 } } }],
    ['a ./ key before the canonical one', { [`./${editor}`]: { [truncate]: { count: 2 } }, [editor]: { [truncate]: { count: 2 } } }],
    ['a backslash key', { 'src\\components\\a.tsx': { [fr]: { count: 1 } } }],
    ['a doubled slash', { 'src//a.tsx': { [fr]: { count: 1 } } }],
    ['a parent segment', { 'src/../a.tsx': { [fr]: { count: 1 } } }],
  ])('rejects %s', (_, data) => {
    expect(() => parseSuppressions(json(data), 'x')).toThrow(/canonical repo path/);
  });

  it.each([0, -1, 1.5, '2', null])('rejects the count %j', (count) => {
    expect(() => parseSuppressions(json({ [refund]: { [fr]: { count } } }), 'x')).toThrow(/positive integer count/);
  });

  it('rejects a non-object file', () => {
    expect(() => parseSuppressions('[]', 'x')).toThrow(/object of files/);
  });
});

describe('parseChanges', () => {
  it('reads NUL-delimited paths, including spaces, tabs and Thai', () => {
    const output = ['M', 'src/New File.tsx', 'R087', 'src/components/admin/A.tsx', 'src/shared/ไทย.tsx', 'A', 'src/tab\there.tsx', 'D', 'src/gone.tsx', ''].join('\0');
    expect(parseChanges(output)).toEqual([
      { status: 'M', path: 'src/New File.tsx' },
      { status: 'R087', path: 'src/shared/ไทย.tsx', from: 'src/components/admin/A.tsx' },
      { status: 'A', path: 'src/tab\there.tsx' },
      { status: 'D', path: 'src/gone.tsx' },
    ]);
  });
});

describe('inline directives and inline config', () => {
  const cwd = process.cwd();
  const normal = new ESLint({ cwd, ruleFilter: ({ ruleId }) => ruleId.startsWith('layout/') });
  const blind = inlineBlindESLint({ cwd });
  const flex = 'export const X = () => <p className="flex truncate">Text</p>;';
  const file = 'src/components/GuardFixture.tsx';
  /** Layout hits in normal lint, and the guard's errors with inline config off. */
  const check = async (code: string, at = file, suppressions = {}) => {
    const filePath = path.join(cwd, at);
    const [shown] = await normal.lintText(code, { filePath });
    return {
      shown: shown.messages.filter((m) => m.ruleId?.startsWith('layout/')).length,
      errors: scanErrors(await blind.lintText(code, { filePath }), suppressions, cwd),
    };
  };
  const hidden = (at = file, hits = 1, entry = 0) =>
    `${at}: ${hits} layout/no-truncate-on-flex hit(s) with inline comments ignored, ${entry} in eslint-suppressions.json. Fix the class string; no eslint-disable or eslint config comment may hide a layout/* hit.`;

  it.each([
    ['a quoted next-line rule', `// eslint-disable-next-line "layout/no-truncate-on-flex"\n${flex}`],
    ['a single-quoted block rule', `/* eslint-disable 'layout/no-truncate-on-flex' */\n${flex}`],
    ['a quoted trailing -line rule', `${flex} // eslint-disable-line "layout/no-truncate-on-flex"`],
    ['an empty rule list', `/* eslint-disable , */\n${flex}`],
    ['a blanket disable', `/* eslint-disable */\n${flex}`],
    ['a multiline blanket disable', `/*\n  eslint-disable\n*/\n${flex}`],
    ['a blanket next-line disable with a reason', `// eslint-disable-next-line -- legacy\n${flex}`],
    ['inline config with an escaped slash', `/* eslint "layout\\/no-truncate-on-flex": "off" */\n${flex}`],
    ['multiline inline config', `/* eslint\n  "layout/no-truncate-on-flex": "off"\n*/\n${flex}`],
  ])('fails a hit hidden by %s', async (_, code) => {
    // Normal lint shows nothing, so the comment really hides the hit; the guard still counts it.
    expect(await check(code)).toEqual({ shown: 0, errors: [hidden()] });
  }, 30_000);

  it('fails the moved TSX file of a JS file with a blanket disable, at a Thai path with spaces', async () => {
    const at = 'src/components/ไทย อื่น.tsx';
    expect((await check(`/* eslint-disable */\n${flex}`, at)).errors).toEqual([hidden(at)]);
  });

  it('passes prose, unrelated named disables and clean files', async () => {
    const clean = 'export const X = () => <p className="truncate">Text</p>;';
    expect(await check(`// eslint layout/no-truncate-on-flex is useful\n${clean}`)).toEqual({ shown: 0, errors: [] });
    expect(await check(`// eslint-disable-next-line no-console -- debugging\nconsole.log(1);\n${clean}`)).toEqual({ shown: 0, errors: [] });
    expect(await check(`const note = "// eslint-disable-next-line layout/no-truncate-on-flex";\n${clean}`)).toEqual({ shown: 0, errors: [] });
  });

  it('parses each head file in its own language, so extension-changing renames pass', async () => {
    expect((await check('export const id = <T,>(x: T) => x;', 'src/lib/Common.tsx')).errors).toEqual([]);
    expect((await check('export const W = () => null;', 'src/lib/W.ts')).errors).toEqual([]);
    // JSX in a .ts file is an error at head.
    expect((await check('export const W = () => <div />;', 'src/lib/W.ts')).errors).toEqual([expect.stringMatching(/^src\/lib\/W\.ts: ESLint can't parse it/)]);
  });
});

describe('full inline-off scan', () => {
  const dirs: string[] = [];
  afterAll(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });
  /** A throwaway tree of files, linted with a config like the repository's: layout rules on src TS/TSX. */
  const tree = (files: Record<string, string>) => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'layout-guard-')));
    dirs.push(dir);
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    }
    return dir;
  };
  const scan = async (dir: string, suppressions: Suppressions = {}, ignores: string[] = []) => {
    const overrideConfig = [
      ...(ignores.length ? [{ ignores }] : []),
      {
        files: ['src/**/*.{ts,tsx}'],
        languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
        plugins: { layout },
        rules: Object.fromEntries(blockingRules.map((rule) => [`layout/${rule}`, 'error'])),
      },
    ] as Linter.Config[];
    return scanErrors(await scanLayoutTree(inlineBlindESLint({ cwd: dir, overrideConfigFile: true, overrideConfig }), dir), suppressions, dir);
  };
  const flex = 'export const X = () => <p className="flex truncate">Text</p>;\n';
  const allows = (file: string, count: number): Suppressions => ({ [file]: { 'layout/no-truncate-on-flex': { count } } });
  const notLinted = (file: string) => `${file}: eslint-suppressions.json allows 1 layout/no-truncate-on-flex hit(s), but ESLint doesn't lint this file (ignored, not a lint target or missing). Remove the entry.`;

  it('fails a blanket-disabled hit once the ignore around its file is removed', async () => {
    const dir = tree({ 'src/vendor/Hidden.tsx': `/* eslint-disable */\n${flex}` });
    expect(await scan(dir, {}, ['src/vendor/**'])).toEqual([]);
    expect(await scan(dir)).toEqual([
      'src/vendor/Hidden.tsx: 1 layout/no-truncate-on-flex hit(s) with inline comments ignored, 0 in eslint-suppressions.json. Fix the class string; no eslint-disable or eslint config comment may hide a layout/* hit.',
    ]);
  });

  it('stops an allowance from parking on an ignored file to fund a later hit', async () => {
    // Step 1: src/Old.tsx moves into an ignored folder, is fixed, and keeps its key. The JSON
    // comparison accepts the move; the scan rejects the key, so step 2 has nothing to inherit.
    const parked = 'src/vendor/Old.tsx';
    const dir = tree({ [parked]: 'export const X = () => <p className="block truncate">Text</p>;\n' });
    const step1 = { base: allows('src/Old.tsx', 1), head: allows(parked, 1), tracked: new Set([parked]), renames: new Map([[parked, 'src/Old.tsx']]) };
    expect(compareSuppressions(step1).errors).toEqual([]);
    expect(await scan(dir, step1.head, ['src/vendor/**'])).toEqual([notLinted(parked)]);
  });

  it('rejects entries for files outside the lint scope or missing', async () => {
    const dir = tree({ 'other/Old.tsx': flex });
    expect(await scan(dir, allows('other/Old.tsx', 1))).toEqual([notLinted('other/Old.tsx')]);
    expect(await scan(dir, allows('src/Gone.tsx', 1))).toEqual([notLinted('src/Gone.tsx')]);
  });

  it('counts a hidden hit in a file whose name has a line break', async () => {
    const dir = tree({ 'src/New\nFile.tsx': `${flex.trim()} // eslint-disable-line layout/no-truncate-on-flex\n` });
    expect(await scan(dir)).toEqual([expect.stringMatching(/^src\/New\nFile\.tsx: 1 layout\/no-truncate-on-flex hit\(s\)/)]);
  });

  it('skips files whose config enables no layout/* rules while scanning those that do', async () => {
    const dir = tree({
      'src/A.tsx': flex,
      'convex/B.ts': 'export const ok = 1;\n',
      'tests/C.tsx': flex,
    });
    const overrideConfig = [
      {
        files: ['src/**/*.{ts,tsx}'],
        languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
        plugins: { layout },
        rules: Object.fromEntries(blockingRules.map((rule) => [`layout/${rule}`, 'error'])),
      },
      {
        files: ['convex/**/*.ts', 'tests/**/*.tsx'],
        languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
      },
    ] as Linter.Config[];
    const eslint = inlineBlindESLint({ cwd: dir, overrideConfigFile: true, overrideConfig });
    const targets = (await layoutTargetFiles(eslint, dir)).map((file) => path.relative(dir, file).split(path.sep).join('/'));
    expect(targets).toEqual(['src/A.tsx']);
    expect(scanErrors(await scanLayoutTree(eslint, dir), {}, dir)).toHaveLength(1);
  });

  it('requires each count to match its entry exactly, in both directions', async () => {
    const dir = tree({ 'src/A.tsx': `${flex}export const Y = () => <p className="grid truncate">More</p>;\n` });
    expect(await scan(dir, allows('src/A.tsx', 2))).toEqual([]);
    expect(await scan(dir, allows('src/A.tsx', 1))).toEqual([
      'src/A.tsx: 2 layout/no-truncate-on-flex hit(s) with inline comments ignored, 1 in eslint-suppressions.json. Fix the class string; no eslint-disable or eslint config comment may hide a layout/* hit.',
    ]);
    expect(await scan(dir, allows('src/A.tsx', 3))).toEqual([
      'src/A.tsx: 2 layout/no-truncate-on-flex hit(s) with inline comments ignored, 3 in eslint-suppressions.json. Remove the extra count with `bun run lint:eslint --prune-suppressions`.',
    ]);
  });
});
