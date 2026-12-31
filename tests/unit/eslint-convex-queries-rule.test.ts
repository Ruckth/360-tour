// convex-queries/no-clock: a query must not read the clock or a random value, because Convex runs it again
// only when its data changes. An exception is one line with a reason, and has to go when its read is gone.
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ESLint, RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import convexQueries, { QUERY_BUILDERS } from '../../scripts/eslint-convex-queries.mjs';
import * as builders from '../../convex/auth/model';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { parser: tseslint.parser } });
const reads = (...what: string[]) => what.map((item) => ({ messageId: 'read', data: { what: item } }));
const inQuery = (read: string) => `export const get = staffQuery({ capability: 'checkout', args: {}, handler: async (ctx, { at }) => { return ${read}; } });`;

tester.run('no-clock', convexQueries.rules['no-clock'], {
  valid: [
    // A given time.
    ...['new Date(at)', 'new Date(at).getTime()', 'Date.UTC(2026, 0, 1)', 'Date.parse(at)', 'Math.max(1, at)', "crypto.subtle.digest('SHA-256', at)", 'clock.now()', 'at.now()',
      'resortTodayIso(at)', 'resortDayRange(at)'].map(inQuery),
    // Mutations, actions and HTTP actions may read the clock.
    ...['mutation', 'action', 'httpAction', 'internalMutation', 'internalAction', 'staffMutation', 'publicAction', 'customerMutation', 'deskCustomerMutation'].map((name) =>
      `export const set = ${name}({ args: {}, handler: async (ctx) => [Date.now(), new Date(), crypto.randomUUID(), resortTodayIso()] });`),
    'export const http = httpAction(async () => new Response(String(Date.now())));',
    // A plain helper, and what stands beside the handler.
    'export const age = (at) => Date.now() - at;',
    'const started = Date.now(); export const get = staffQuery({ args: {}, handler: async (ctx) => started });',
    // A function of the project that only shares a name with the clock's.
    'const Date = (value) => value; export const get = staffQuery({ args: {}, handler: async () => other(Date) });',
  ],
  invalid: [
    // Every builder of a query.
    ...[...QUERY_BUILDERS].map((name) => ({ code: `export const get = ${name}({ args: {}, handler: async (ctx) => Date.now() });`, errors: reads('Date.now') })),
    // Every read, wherever it stands in the handler.
    ...([
      ['Date.now()', 'Date.now'], ['new Date()', 'new Date()'], ['new Date', 'new Date()'], ['Date()', 'Date()'], ['Math.random()', 'Math.random'],
      ['crypto.randomUUID()', 'crypto.randomUUID'], ['crypto.getRandomValues(new Uint8Array(4))', 'crypto.getRandomValues'], ['performance.now()', 'performance.now'],
      ['globalThis.crypto.randomUUID()', 'crypto.randomUUID'], ['at ?? Date.now()', 'Date.now'], ['[1].map(Date.now)', 'Date.now'],
      ['await Promise.all([1].map(async () => { const now = Date.now(); return now; }))', 'Date.now'],
      ['resortTodayIso()', 'resortTodayIso() without a time'], ['resortDayRange()', 'resortDayRange() without a time'],
    ] as const).map(([read, what]) => ({ code: inQuery(read), errors: reads(what) })),
    { code: inQuery('[Date.now(), Math.random()]'), errors: reads('Date.now', 'Math.random') },
    // However the handler is written.
    { code: 'export const get = staffQuery({ args: {}, handler(ctx) { return Date.now(); } });', errors: reads('Date.now') },
    { code: 'export const get = internalQuery(async () => Date.now());', errors: reads('Date.now') },
    { code: 'export const get = staffQuery({ args: {}, handler: read }); async function read() { return Date.now(); }', errors: reads('Date.now') },
    { code: 'const read = async () => Date.now(); export const get = staffQuery({ args: {}, handler: read });', errors: reads('Date.now') },
    { code: 'const definition = { args: {}, handler: () => Date.now() }; export const get = staffQuery(definition);', errors: reads('Date.now') },
    { code: 'export const get = staffQuery({ args: {}, handler: guarded(async () => Date.now()) });', errors: reads('Date.now') },
    // Under another name.
    { code: "import { staffQuery as desk } from '../auth/model'; export const get = desk({ args: {}, handler: async () => Date.now() });", errors: reads('Date.now') },
    { code: "import { resortTodayIso as today } from '../shared/time'; export const get = staffQuery({ args: {}, handler: async () => today() });", errors: reads('resortTodayIso() without a time') },
  ],
});

describe('in this project', () => {
  const RULE = 'convex-queries/no-clock';
  const eslint = new ESLint();

  it('knows every query builder of auth/model', () => {
    const exported = Object.keys(builders).filter((name) => /Query$/.test(name));
    expect(exported.length).toBeGreaterThanOrEqual(10);
    expect(exported.filter((name) => !QUERY_BUILDERS.has(name))).toEqual([]);
  });

  it('is an error in convex/, where an exception that is not needed is one too, and off for tests and the site', async () => {
    const configOf = async (file: string) => await eslint.calculateConfigForFile(path.join(process.cwd(), file));
    const convex = await configOf('convex/visits/day.ts');
    expect(convex.rules[RULE]).toEqual([2]);
    expect(convex.linterOptions.reportUnusedDisableDirectives).toBe(2);
    for (const file of ['convex/ical.test.ts', 'convex/testing/staff.test-support.ts', 'src/components/trip/TripPage.tsx']) {
      expect((await configOf(file)).rules[RULE], file).toBeUndefined();
    }
  });

  it('lets an exception cover the next line only, and only while there is a read', async () => {
    const only = new ESLint({ overrideConfigFile: true, overrideConfig: { files: ['**/*.ts'], languageOptions: { parser: tseslint.parser },
      linterOptions: { reportUnusedDisableDirectives: 'error' }, plugins: { 'convex-queries': convexQueries }, rules: { [RULE]: 'error' } } as ESLint.Options['overrideConfig'] });
    const broken = async (lines: string) => {
      const [result] = await only.lintText(`export const get = staffQuery({ args: {}, handler: async () => {\n// eslint-disable-next-line ${RULE} -- the lease\n${lines}\n} });`, { filePath: 'convex/example.ts' });
      return result!.messages.map((message) => message.ruleId ?? message.message.split(' (')[0]);
    };
    expect(await broken('return Date.now();')).toEqual([]);
    expect(await broken('const now = Date.now();\nreturn [now, Date.now()];')).toEqual([RULE]);
    expect(await broken('return 1;')).toEqual(['Unused eslint-disable directive']);
  });

  it('gives a reason with every exception, one line at a time', () => {
    const exceptions = globSync('convex/**/*.{ts,tsx,js,mjs}').filter((file) => !file.includes('_generated'))
      .flatMap((file) => readFileSync(file, 'utf8').split('\n').filter((line) => line.includes(RULE)).map((line) => `${file}: ${line.trim()}`));
    expect(exceptions.length).toBeGreaterThan(0);
    expect(exceptions.filter((line) => !/: \/\/ eslint-disable-next-line convex-queries\/no-clock -- \S.{14,}$/.test(line))).toEqual([]);
  });
});
