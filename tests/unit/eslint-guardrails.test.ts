import { ESLint } from 'eslint';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

it('keeps ESLint untyped and checks floating promises with the standard oxlint script', async () => {
  const pkg = JSON.parse(await readFile('package.json', 'utf8'));
  expect(pkg.scripts['lint:types']).toBe('oxlint --type-aware -A all -D typescript/no-floating-promises');
  expect(pkg.scripts.lint).toContain('bun run lint:types');
  const eslint = new ESLint();
  const config = await eslint.calculateConfigForFile('tests/unit/eslint-guardrails.test.ts');
  expect(config.languageOptions.parserOptions.project).toBeUndefined();
  expect(config.rules['@typescript-eslint/no-floating-promises']).toBeUndefined();
  const fixtures = [
    ...['src', 'convex', 'tests/unit', 'scripts'].map(dir => `${dir}/floating-promise-${process.pid}.ts`),
    `scripts/floating-promise-${process.pid}.mjs`,
  ];
  try {
    for (const file of fixtures) await writeFile(file, 'async function operation() { return 1; }\noperation();\nexport {};\n');
    const bad = await promisify(execFile)('bun', ['run', '--silent', 'lint:types', ...fixtures]).catch(error => error);
    expect(bad.code).toBe(1);
    expect(bad.stdout).toContain('no-floating-promises');
    for (const file of fixtures) expect(bad.stdout).toContain(file);
    for (const file of fixtures) await writeFile(file, 'async function operation() { return 1; }\nawait operation();\nexport {};\n');
    await expect(promisify(execFile)('bun', ['run', '--silent', 'lint:types', ...fixtures])).resolves.toMatchObject({ stderr: '' });
  } finally {
    await Promise.all(fixtures.map(file => rm(file, { force: true })));
  }
});

it('wires current-source ownership into standard ESLint while allowing focused private tests', async () => {
  const eslint = new ESLint();
  const source = "import type { QueryCtx } from 'convex/pos/private/orderLinks'; export type Context = QueryCtx;";
  const [browser] = await eslint.lintText(source, { filePath: 'src/components/booking/PayClient.tsx' });
  expect(browser.messages.some(m => m.ruleId === 'architecture/ownership')).toBe(true);
  const [test] = await eslint.lintText(source, { filePath: 'tests/unit/eslint-guardrails.test.ts' });
  expect(test.messages.some(m => m.ruleId === 'architecture/ownership')).toBe(false);
});

it('checks deployed harness registrations and configures every Convex entry extension', async () => {
  const eslint = new ESLint();
  const [harness] = await eslint.lintText("import { query } from '../_generated/server'; export const leak = query({ args: {}, handler: () => null });", { filePath: 'convex/testing/harness.ts' });
  expect(harness.messages.some(message => message.ruleId === 'no-restricted-imports')).toBe(true);
  expect(harness.messages.some(message => message.ruleId === 'architecture/ownership')).toBe(true);
  for (const extension of ['ts', 'tsx', 'js', 'mjs', 'cjs', 'mts', 'cts', 'jsx']) {
    const config = await eslint.calculateConfigForFile(`convex/pos/leak.${extension}`);
    expect(config.rules['architecture/ownership'][0]).toBe(2);
  }
});

// The five framework-neutral checks kept from @next/next, each as its own rule in the real config.
it.each([
  ["no-raw-img", 'export const A = () => <img src="/a.webp" alt="" />;', 'import Image from "@/platform/image";\nexport const A = () => <Image src="/a.webp" alt="" width={1} height={1} />;'],
  ["no-stylesheet-link", 'export const A = () => <link rel="stylesheet" href="/a.css" />;', 'export const A = () => <link rel="preload" href="/a.woff2" as="font" />;'],
  ["no-sync-scripts", 'export const A = () => <script src="/a.js" />;', 'export const A = () => <><script src="/a.js" async /><script src="/b.js" defer /><script>{"1"}</script></>;'],
  ["no-polyfill-io", 'export const A = () => <script async src="https://cdn.polyfill.io/v3/polyfill.min.js" />;', 'export const A = () => <script async src="https://example.test/app.js" />;'],
  ["no-module-variable", 'const module = 1;\nexport default module;', 'const moduleName = 1;\nexport default moduleName;'],
])("enforces react-app/%s with its own name in the repository config", async (name, bad, good) => {
  const eslint = new ESLint();
  const filePath = "src/components/guard-fixture.tsx";
  const ids = async (source: string) => (await eslint.lintText(source, { filePath }))[0].messages.map(m => m.ruleId);
  expect((await eslint.calculateConfigForFile(filePath)).rules[`react-app/${name}`]).toEqual([2]);
  expect(await ids(bad)).toContain(`react-app/${name}`);
  expect(await ids(good)).not.toContain(`react-app/${name}`);
  // An exemption names exactly this rule and silences nothing else.
  const exempt = await eslint.lintText(`// eslint-disable-next-line react-app/${name} -- fixture\n${bad}`, { filePath });
  expect(exempt[0].messages.map(m => m.ruleId)).not.toContain(`react-app/${name}`);
});

it('keeps multiline fields and calendar primitives behind their shared UI boundaries', async () => {
  const eslint = new ESLint();
  const messages = async (filePath: string, source: string) =>
    (await eslint.lintText(source, { filePath }))[0].messages.map(message => message.ruleId);
  const view = 'src/components/checkout/ReceiptView.tsx';
  const raw = 'export const Field = () => <textarea readOnly />;';
  expect(await messages(view, raw)).toContain('no-restricted-syntax');
  expect(await messages('src/components/ui/textarea.tsx', raw)).not.toContain('no-restricted-syntax');
  expect(await messages(view, "import { Button } from '@/components/reui/ui/button'; export { Button };")).toContain('no-restricted-imports');
  expect(await messages(view, "import { Button } from '@/components/ui/button'; export { Button };")).not.toContain('no-restricted-imports');
});

it('requires app dropdowns across JSX and element factories, including in the textarea primitive', async () => {
  const eslint = new ESLint();
  async function violations(path: string, source: string) {
    const [result] = await eslint.lintText(source, { filePath: path });
    expect(result.fatalErrorCount).toBe(0);
    return result.messages.filter(message => message.ruleId === 'forms/no-native-select');
  }
  for (const path of ['src/views/choice.tsx', 'src/views/choice.jsx', 'src/components/ui/textarea.tsx']) {
    expect(await violations(path, 'export const Field = () => <select />;')).toHaveLength(1);
    expect(await violations(path, 'import { SelectField } from "@/components/ui/select-field"; export const Field = () => <SelectField />;')).toHaveLength(0);
  }
  for (const [extension, source] of [
    ['ts', 'import { createElement } from "react"; createElement("select");'],
    ['ts', 'import { createElement as h } from "react"; const tag = "select"; h(tag);'],
    ['js', 'import React from "react"; React.createElement("select");'],
    ['mjs', 'import * as R from "react"; R.createElement("select");'],
    ['js', 'document.createElement("select");'],
  ]) {
    expect(await violations(`src/views/choice.${extension}`, source), source).toHaveLength(1);
  }
  expect(await violations('src/views/choice.ts', 'import { createElement } from "react"; createElement("section");')).toHaveLength(0);
  expect(await violations('src/views/choice.ts', 'import { createElement } from "other"; createElement("select");')).toHaveLength(0);
  expect(await violations('tests/unit/fixture.tsx', 'export const Mock = () => <select />;')).toHaveLength(0);
});

it('flags URL writes in app effects that could abort a navigation, and honours a named exemption', async () => {
  const eslint = new ESLint();
  const filePath = 'src/components/admin/guard-fixture.tsx';
  const rule = 'navigation/no-effect-url-writes';
  const ids = async (source: string, path = filePath) => (await eslint.lintText(source, { filePath: path }))[0].messages.map(m => m.ruleId);
  expect((await eslint.calculateConfigForFile(filePath)).rules[rule]).toEqual([2, { helpers: ['updateParams', 'updateSearch'] }]);
  const write = 'useEffect(() => { if (stale) router.replace("/admin/hotel"); }, [stale]);\nexport {};\n';
  const helper = 'useEffect(() => { updateParams({ session }); }, [session]);\nexport {};\n';
  expect(await ids(write)).toContain(rule);
  expect(await ids(helper)).toContain(rule);
  expect(await ids(write.replace('"/admin/hotel")', '"/admin/hotel", { onlyWhileOn: "/admin/hotel" })'))).not.toContain(rule);
  const exempt = `useEffect(() => {\n  // eslint-disable-next-line ${rule} -- updateParams always passes onlyWhileOn\n  updateParams({ session });\n}, [session]);\nexport {};\n`;
  const [result] = await eslint.lintText(exempt, { filePath });
  expect(result.messages.map(m => m.ruleId)).not.toContain(rule);
  expect(result.suppressedMessages.map(m => m.ruleId)).toEqual([rule]);
  // Tests drive routers from effects freely; the rule covers app code.
  expect(await ids(write, 'tests/unit/fixture.tsx')).not.toContain(rule);
});

it('rejects fresh object literals passed to useQueries while allowing memoized and module-constant requests', async () => {
  const eslint = new ESLint();
  const filePath = 'src/components/checkout/guard-fixture.tsx';
  const rule = 'convex-react/stable-use-queries';
  const ids = async (source: string, path = filePath) => (await eslint.lintText(source, { filePath: path }))[0].messages.map(m => m.ruleId);
  expect((await eslint.calculateConfigForFile(filePath)).rules[rule]).toEqual([2]);
  for (const bad of [
    'import { useQueries } from "convex/react"; export function A() { return useQueries({ a: { query: q, args: {} } }); }',
    'import { useQueries } from "convex/react"; export function A(open: boolean) { return useQueries(open ? { a: { query: q, args: {} } } : {}); }',
    'import { useQueries } from "convex/react"; const EMPTY = {}; export function A(open: boolean) { return useQueries(open ? { a: { query: q, args: {} } } : EMPTY); }',
    'import { useQueries as readMany } from "convex/react"; export function A() { const req = {}; return readMany(req); }',
    'import { useQueries } from "convex/react"; export function A() { return useQueries(Object.fromEntries([])); }',
  ]) {
    expect(await ids(bad), bad).toContain(rule);
  }
  for (const good of [
    'import { useMemo } from "react"; import { useQueries } from "convex/react"; const EMPTY = {}; export function A(open: boolean) { const req = useMemo(() => (open ? { a: { query: q, args: {} } } : EMPTY), [open]); return useQueries(req); }',
    'import { useQueries } from "convex/react"; const ON = { a: { query: q, args: {} } }; const OFF = {}; export function A(open: boolean) { return useQueries(open ? ON : OFF); }',
  ]) {
    expect(await ids(good), good).not.toContain(rule);
  }
  expect(await ids('useQueries({}); export {};', 'tests/unit/fixture.ts')).not.toContain(rule);
});
