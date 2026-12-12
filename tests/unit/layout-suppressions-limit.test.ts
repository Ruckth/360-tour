// The per-file count limit on eslint-suppressions.json (scripts/layout-suppressions-limit.mjs): old
// layout/* violations may shrink or move with a renamed file, never grow, and never spread to new files.
import { describe, expect, it } from 'vitest';
import { compareSuppressions, parseRenames, parseSuppressions, scanDirectives } from '../../scripts/layout-suppressions-limit.mjs';

const fr = 'layout/no-bare-fr-track';
const truncate = 'layout/no-truncate-on-flex';
const base = {
  'src/components/checkout/RefundForm.tsx': { [fr]: { count: 3 } },
  'src/components/admin/AdminPropertyEditor.tsx': { [truncate]: { count: 2 } },
};

describe('compareSuppressions', () => {
  it('passes unchanged and lower counts, and removed entries', () => {
    expect(compareSuppressions({ base, head: base }).errors).toEqual([]);
    expect(compareSuppressions({ base, head: { 'src/components/checkout/RefundForm.tsx': { [fr]: { count: 1 } } } }).errors).toEqual([]);
    expect(compareSuppressions({ base, head: {} }).errors).toEqual([]);
  });

  it('fails a higher count, a new file and a new rule in an old file', () => {
    const head = {
      ...base,
      'src/components/checkout/RefundForm.tsx': { [fr]: { count: 4 }, [truncate]: { count: 1 } },
      'src/components/stock/StockBinPanel.tsx': { [fr]: { count: 1 } },
    };
    expect(compareSuppressions({ base, head }).errors).toEqual([
      `src/components/checkout/RefundForm.tsx: ${fr} rose from 3 to 4. The per-file count limit allows no increase.`,
      `src/components/checkout/RefundForm.tsx: new entry for ${truncate} (1). The per-file count limit allows no new files: new code must pass ${truncate}.`,
      `src/components/stock/StockBinPanel.tsx: new entry for ${fr} (1). The per-file count limit allows no new files: new code must pass ${fr}.`,
    ]);
  });

  it('lets a renamed file keep its count under the new path, and nothing more', () => {
    const moved = 'src/shared/patterns/AdminPropertyEditor.tsx';
    const renames = new Map([[moved, 'src/components/admin/AdminPropertyEditor.tsx']]);
    const keep = { 'src/components/checkout/RefundForm.tsx': base['src/components/checkout/RefundForm.tsx'], [moved]: { [truncate]: { count: 2 } } };
    expect(compareSuppressions({ base, head: keep, renames }).errors).toEqual([]);
    expect(compareSuppressions({ base, head: { [moved]: { [truncate]: { count: 3 } } }, renames }).errors).toEqual([
      `${moved}: ${truncate} rose from 2 to 3 (renamed from src/components/admin/AdminPropertyEditor.tsx). The per-file count limit allows no increase.`,
    ]);
    // Without a rename, a count that moves to another file is a new entry.
    expect(compareSuppressions({ base, head: keep }).errors).toHaveLength(1);
  });

  it('accepts only layout/* rules', () => {
    const head = { ...base, 'src/lib/utils.ts': { 'no-console': { count: 1 } } };
    expect(compareSuppressions({ base, head }).errors).toEqual([
      'src/lib/utils.ts: no-console is suppressed, but eslint-suppressions.json may hold only layout/* rules. Fix the violation instead.',
    ]);
    expect(compareSuppressions({ base: {}, head, bootstrap: true }).errors).toHaveLength(1);
  });

  it('lists a new baseline for review instead of failing it', () => {
    const { errors, entries } = compareSuppressions({ base: {}, head: base, bootstrap: true });
    expect(errors).toEqual([]);
    expect(entries).toEqual([`src/components/checkout/RefundForm.tsx: ${fr} 3`, `src/components/admin/AdminPropertyEditor.tsx: ${truncate} 2`]);
    // Once a base exists (or existed and was deleted), a missing key counts as zero.
    expect(compareSuppressions({ base: {}, head: base }).errors).toHaveLength(2);
  });
});

describe('parseSuppressions', () => {
  it('normalizes paths and rejects bad counts', () => {
    expect(parseSuppressions(JSON.stringify({ './src/a.tsx': { [fr]: { count: 1 } } }), 'x')).toEqual({ 'src/a.tsx': { [fr]: { count: 1 } } });
    expect(() => parseSuppressions(JSON.stringify({ 'src/a.tsx': { [fr]: { count: -1 } } }), 'x')).toThrow(/valid count/);
    expect(() => parseSuppressions('[]', 'x')).toThrow(/object of files/);
  });
});

describe('parseRenames', () => {
  it('maps new paths to old ones from git diff -M --name-status -z', () => {
    const output = ['M', 'eslint.config.mjs', 'R087', 'src/components/admin/A.tsx', 'src/shared/patterns/A.tsx', 'C100', 'src/x.ts', 'src/y.ts', 'A', 'src/z.ts', ''].join('\0');
    expect([...parseRenames(output)]).toEqual([['src/shared/patterns/A.tsx', 'src/components/admin/A.tsx']]);
  });
});

describe('scanDirectives', () => {
  const diff = (file: string, ...lines: string[]) =>
    [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, '@@ -10,0 +11,9 @@', ...lines].join('\n');

  it('fails inline disables and config that name a layout rule, and blanket disables', () => {
    const errors = scanDirectives(diff('src/components/Row.tsx',
      '+  // eslint-disable-next-line layout/no-bare-fr-track -- wide table',
      '+  {/* eslint-disable-next-line layout/no-truncate-on-flex */}',
      '+/* eslint layout/no-bare-fr-track: "off" */',
      '+  // eslint-disable-next-line',
      '+/* eslint-disable */',
      '+  // eslint-disable-line -- legacy',
    ));
    expect(errors.map((error) => error.split(':').slice(0, 2).join(':'))).toEqual([
      'src/components/Row.tsx:11', 'src/components/Row.tsx:12', 'src/components/Row.tsx:13',
      'src/components/Row.tsx:14', 'src/components/Row.tsx:15', 'src/components/Row.tsx:16',
    ]);
  });

  it('allows scoped disables of other rules, removed lines and files outside src', () => {
    expect(scanDirectives(diff('src/components/Row.tsx',
      '+  // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once',
      '-  // eslint-disable-next-line layout/no-bare-fr-track',
      '+  const label = "grid-cols-[minmax(0,1fr)_auto]";',
    ))).toEqual([]);
    expect(scanDirectives(diff('tests/unit/eslint-layout-rules.test.ts', "+  '// eslint-disable-next-line layout/no-bare-fr-track',"))).toEqual([]);
    expect(scanDirectives(diff('src/start-app/routeTree.gen.ts', '+/* eslint-disable */'))).toEqual([]);
  });
});
