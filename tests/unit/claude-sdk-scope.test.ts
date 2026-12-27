import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * A Convex function loads every file its code can reach, on each of its calls. Claude's SDK is large, so it stays behind the
 * one action that asks Claude; everything else calls that action (convex/concierge/ai.ts) and may import only its types.
 */
const CLAUDE = 'convex/concierge/claude.ts';
const files = readdirSync('convex', { recursive: true, encoding: 'utf8' })
  .map(file => `convex/${file.replaceAll('\\', '/')}`)
  .filter(file => /\.[jt]sx?$/.test(file) && !file.includes('/_generated/') && !/\.(test|test-support|d)\.[jt]sx?$/.test(file));
const importing = (module: RegExp) => files.filter(file => {
  const source = readFileSync(file, 'utf8').replace(/^(import|export) type [^;]*;/gm, '');
  return [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"])([^'"]+)\1/g)].some(match => module.test(match[2]));
});

describe('where Claude’s SDK is loaded', () => {
  it('only in the one action that asks Claude', () => {
    expect(importing(/^@anthropic-ai\/sdk/)).toEqual([CLAUDE]);
    expect(importing(/(^|\/)claude(\.[jt]s)?$/)).toEqual([]);
    // The same search does find a file everybody imports, so it cannot pass by finding nothing.
    expect(importing(/(^|\/)llm$/)).toContain('convex/concierge/ai.ts');
  });
});
