// The per-file count limit on eslint-suppressions.json (scripts/layout-suppressions-limit.mjs): old
// layout/* violations may shrink or move with a renamed file, never grow, and never spread to new
// files; layout or blanket ESLint directive comments may not increase in a changed file.
import { describe, expect, it } from 'vitest';
import {
  compareSuppressions, countDirectives, directiveErrors, isLayoutDirective, lintedForLayout, parseChanges, parseSuppressions,
} from '../../scripts/layout-suppressions-limit.mjs';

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

describe('ESLint directive comments', () => {
  it.each([
    ['eslint-disable-next-line layout/no-bare-fr-track -- wide table', true],
    [' eslint-disable-line layout/no-truncate-on-flex ', true],
    [' eslint-disable react-hooks/exhaustive-deps, layout/no-bare-fr-track ', true],
    [' eslint-disable ', true],
    [' eslint-disable-next-line -- legacy', true],
    [' eslint-disable-line', true],
    [' eslint\n  "layout/no-truncate-on-flex": "off"\n', true],
    ['\n eslint-disable\n', true],
    [' eslint-disable-next-line react-hooks/exhaustive-deps -- runs once ', false],
    [' eslint quotes: "off" ', false],
    [' eslint-enable layout/no-bare-fr-track ', false],
    [' Avoid eslint-disable layout/no-bare-fr-track here; fix the class instead. ', false],
  ])('%j → %s', (value, expected) => {
    expect(isLayoutDirective(value)).toBe(expected);
  });

  it('counts comments only, not strings, regexes or JSX text', () => {
    const text = [
      'const note = "// eslint-disable-next-line layout/no-bare-fr-track";',
      'const re = /\\/\\* eslint-disable \\*\\//;',
      '// eslint-disable-next-line layout/no-truncate-on-flex',
      'export const A = () => <p className="flex">{/* eslint-disable-line */}eslint-disable layout/x</p>;',
      '/*',
      '  eslint-disable',
      '*/',
    ].join('\n');
    expect(countDirectives(text, 'src/A.tsx')).toBe(3);
  });

  it('fails a file that gains a directive, including a multiline one, and passes the rest', () => {
    const file = 'src/components/Row.tsx';
    const plain = 'export const Row = () => <div className="flex" />;\n';
    const multiline = `/* eslint\n  "layout/no-truncate-on-flex": "off"\n*/\n${plain}`;
    const blanket = `/*\n eslint-disable\n*/\n${plain}`;
    const scoped = `// eslint-disable-next-line react-hooks/exhaustive-deps -- runs once\n${plain}`;
    expect(directiveErrors([{ path: file, base: plain, head: multiline }])).toEqual([
      `${file}: ESLint directive comments that disable a layout/* rule or every rule went from 0 to 1. Fix the class string instead; name the rule a disable is for.`,
    ]);
    expect(directiveErrors([{ path: file, base: plain, head: blanket }])).toHaveLength(1);
    expect(directiveErrors([{ path: 'src/ไทย อื่น.tsx', base: undefined, head: `${plain}// eslint-disable-line layout/no-bare-fr-track\n` }])).toHaveLength(1);
    expect(directiveErrors([{ path: file, base: plain, head: scoped }])).toEqual([]);
    expect(directiveErrors([{ path: file, base: multiline, head: multiline }])).toEqual([]);
    expect(directiveErrors([{ path: file, base: multiline, head: plain }])).toEqual([]);
  });

  it('counts only the TS files the layout rules lint', () => {
    expect(lintedForLayout('src/components/Row.tsx')).toBe(true);
    expect(lintedForLayout('src/lib/utils.ts')).toBe(true);
    expect(lintedForLayout('tests/unit/eslint-layout-rules.test.ts')).toBe(false);
    expect(lintedForLayout('src/start-app/routeTree.gen.ts')).toBe(false);
    expect(lintedForLayout('src/components/reui/calendar.tsx')).toBe(false);
  });
});
