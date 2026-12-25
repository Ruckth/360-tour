import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { paperTables } from '../../convex/pos/paperTables';
import { visitsTables } from '../../convex/visits/tables';

/**
 * Ask AI (concierge's staff assistant) and the guest chat (concierge and messaging) can't read anything
 * of the customer visit page. Two rules hold that: their own code imports, calls and queries nothing of
 * it, and the backend files that query its tables are the ones listed here, so a new reader (also one
 * inside a shared model they use) fails until somebody has looked at who can reach it.
 */
const TABLES = [...Object.keys(visitsTables), ...Object.keys(paperTables)];

const sources = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
  ? entry.name === '_generated' || entry.name === 'testing' ? [] : sources(join(folder, entry.name))
  : /\.ts$/.test(entry.name) && !/\.(test|test-support|d)\.ts$/.test(entry.name) ? [join(folder, entry.name)] : []);

const reads = (source: string) => TABLES.filter(table => new RegExp(`(query|normalizeId)\\(\\s*['"\`]${table}['"\`]`).test(source));
/** Any way into the page or its papers: its folder, the paper modules, their endpoints and tables. */
const WAYS_IN = /from\s+['"][^'"]*(\/visits\/|paperTables|paperJobs|\/paper[A-Z]\w*|taxDocuments|taxPapers|customerCompanies)[^'"]*['"]|\b(internal|api)\.(visits|pos\.(taxDocuments|customerCompanies|paperJobs))\b/;

const chat = [...sources('convex/concierge'), ...sources('convex/messaging')];

/** Files that may query the page's tables. None of them is Ask AI's or the chat's. */
const READERS = [
  'convex/pos/customerCompanies.ts', 'convex/pos/paperJobs.ts', 'convex/pos/private/paperBills.ts', 'convex/pos/private/paperGaps.ts', 'convex/pos/private/paperRequests.ts',
  'convex/pos/private/paperSnapshots.ts', 'convex/pos/private/paperViews.ts', 'convex/pos/private/taxPapers.ts',
  'convex/pos/receiptLinks.ts', 'convex/pos/taxDocuments.ts',
];

describe('Ask AI and the guest chat', () => {
  it('cover the tables of the page', () => {
    expect(TABLES).toEqual(expect.arrayContaining(['customerFiles', 'healthResults', 'visitFormAnswers', 'taxDocuments', 'customerCompanies']));
    expect(chat.length).toBeGreaterThan(50);
  });

  it('import, call and query nothing of it', () => {
    expect(chat.filter(file => { const source = readFileSync(file, 'utf8'); return WAYS_IN.test(source) || reads(source).length > 0; })).toEqual([]);
  });

  it('share no new reader of its tables', () => {
    const readers = sources('convex').filter(file => !file.startsWith('convex/visits/') && reads(readFileSync(file, 'utf8')).length).sort();
    expect(readers.filter(file => !READERS.includes(file))).toEqual([]);
  });

  it('notice a read or a way in that is added', () => {
    expect(reads("await ctx.db.query('careNotes').take(1)")).toEqual(['careNotes']);
    expect(WAYS_IN.test("import { healthConsent } from '../visits/model';")).toBe(true);
    expect(WAYS_IN.test('await ctx.runQuery(internal.visits.files.list, {})')).toBe(true);
  });
});
