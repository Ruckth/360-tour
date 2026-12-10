import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import ts from 'typescript';
import { ESLint, Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import architecture from '../../scripts/eslint-architecture.mjs';
import { inspectArchitecture, SOURCE_EXTENSION, isConvexEntryFile, isTestSource, modulePath } from '../../scripts/lib/architecture.mjs';
import { inspectRuntimeGraph } from '../../scripts/lib/architecture-graph.mjs';
import { inspectEndpointReferences } from '../../scripts/lib/endpoint-references';
import { inspectConvexAccess } from '../../scripts/lib/convex-access.mjs';

const issues = (path: string, source: string) => [
  ...inspectArchitecture(path, source).map(issue => issue.message),
  ...(path.startsWith('convex/') ? inspectConvexAccess(path, source).violations : []),
];

it.each([
  ['convex/pos/leak.ts', "import { query } from '../_generated/server'; export const leak = query({args:{},handler:()=>null});"],
  ['convex/pos/model.ts', "import { adminQuery } from '../auth/model'; export const leak = adminQuery({args:{},handler:()=>null});"],
  ['convex/shared/leak.ts', 'export const leak = process.env.SECRET;'],
  ['convex/catalog/leak.ts', "import { helper } from '../pos/private/orderLinks';"],
])('preserves independent guard findings with a shared parse and refuses stale source: %s', (path, source) => {
  const parsed = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  expect(inspectArchitecture(path, source, parsed)).toEqual(inspectArchitecture(path, source));
  expect(inspectConvexAccess(path, source, parsed)).toEqual(inspectConvexAccess(path, source));
  expect(issues(path, source)).not.toEqual([]);
  for (const inspect of [inspectArchitecture, inspectConvexAccess]) {
    expect(() => inspect(path, source + ' ', parsed)).toThrow('does not match');
    expect(() => inspect(path.replace('.ts', '-other.ts'), source, parsed)).toThrow('does not match');
  }
});

it.each(['ts', 'tsx', 'js', 'mjs'])('inspects deployed .%s sources including aliased and namespace raw builders', ext => {
  for (const source of [
    "import { query as renamed } from '../_generated/server.js'; export const leak = renamed({args:{},handler:()=>null});",
    "import * as server from '../_generated/server.mjs'; export const leak = server['query']({});",
    "export { mutationGeneric as innocent } from 'convex/server';",
    "export * from '../_generated/server.ts';",
    "export * as server from 'convex/server';",
    "const load = require; const server = load('../_generated/server');",
    "const { query: renamed } = require('../_generated/server');",
    "const server = await import('../_generated/server');",
  ]) expect(issues(`convex/catalog/leak.${ext}`, source), source).not.toEqual([]);
});

it.each(['convex/testing/leak.ts', 'convex/pos/tests/leak.js', 'convex/tests/leak.mjs'])('does not exempt deployed test-directory registrations: %s', path => {
  const raw = "import { query } from 'convex/server'; export const leak = query({args:{},handler:()=>null});";
  expect(isConvexEntryFile(path)).toBe(true);
  expect(inspectConvexAccess(path, raw).violations).not.toEqual([]);
  expect(issues(path, raw)).not.toEqual([]);
  expect(inspectConvexAccess(path, "import { adminQuery } from 'convex/auth/model'; export const leak = adminQuery({args:{},handler:()=>null});").violations).not.toEqual([]);
});

it.each(['cjs', 'mts', 'cts', 'jsx'])('scans and rejects unsupported Convex .%s entry points instead of skipping them', extension => {
  const path = `convex/pos/leak.${extension}`;
  expect(SOURCE_EXTENSION.test(path)).toBe(true);
  expect(isConvexEntryFile(path)).toBe(true);
  expect(inspectArchitecture(path, 'export const value = 1;')).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'extension' })]));
  expect(inspectConvexAccess(path, '').violations).not.toEqual([]);
});

it.each(['ownerQuery', 'marketingAction', 'guestAction'])('fails explicitly on an unregistered access builder: %s', builder => {
  expect(inspectConvexAccess('convex/pos/model.ts', `import { ${builder} } from '../auth/model'; export const leak = ${builder}({args:{},handler:()=>null});`).violations).toEqual(expect.arrayContaining([expect.stringContaining('unknown access builder')]));
});

it.each(['publicQuery', 'guestMutation', 'deviceQuery'])('requires an explicit returns validator on no-login %s', builder => {
  const source = (options: string) => `import { ${builder} } from '../auth/model'; export const read = ${builder}({ reason: 'test', args: {}, ${options}handler: () => null });`;
  expect(inspectConvexAccess('convex/catalog/read.ts', source('')).violations).toEqual([expect.stringContaining(`no-login ${builder} read must declare returns:`)]);
  expect(inspectConvexAccess('convex/catalog/read.ts', source('returns: v.null(), ')).violations).toEqual([]);
  expect(inspectConvexAccess('convex/catalog/read.ts', "import { adminQuery } from '../auth/model'; export const read = adminQuery({ args: {}, handler: () => null });").violations).toEqual([]);
});

const rawHtml = (code: string) => new Linter().verify(code, {
  files: ['**/*.tsx'],
  plugins: { architecture },
  languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
  rules: { 'architecture/raw-html-sink': 'error' },
}, 'view.tsx').map(message => message.ruleId);

it.each([
  'const a = <div dangerouslySetInnerHTML={{ __html: html }} />;',
  'const a = { dangerouslySetInnerHTML: { __html: html } };',
  'const a = { ["dangerouslySetInnerHTML"]: props };',
  'el.innerHTML = html;',
  'el["outerHTML"] += html;',
  'el.insertAdjacentHTML("beforeend", html);',
  'document.write("<p>", html);',
  '// nosemgrep: raw-html-sink\nel.innerHTML = html;',
])('rejects an unreviewed raw HTML sink: %s', code => {
  expect(rawHtml(code)).toEqual(['architecture/raw-html-sink']);
});

it.each([
  'const a = <div dangerouslySetInnerHTML={{ __html: "<b>fixed</b>" }} />;',
  'el.innerHTML = "";',
  'document.write("fixed");',
  'el.innerHTML = html; // nosemgrep: raw-html-sink -- escaped upstream',
  '// nosemgrep: raw-html-sink -- escaped upstream\nconst a = <div dangerouslySetInnerHTML={{ __html: html }} />;',
])('allows static HTML and reviewed sinks: %s', code => {
  expect(rawHtml(code)).toEqual([]);
});

const plainError = (code: string) => new Linter().verify(code, {
  files: ['**/*.ts'],
  plugins: { architecture },
  languageOptions: { parser: tseslint.parser },
  rules: { 'architecture/no-plain-convex-error': 'error' },
}, 'convex/pos/orders.ts').map(message => message.ruleId);

it.each([
  "throw new Error('Order not found');",
  "throw Error('Order not found');",
  "if (!order) {\n  throw new Error(`Order ${id} not found`);\n}",
  "// invariant-only\nthrow new Error('no reason given');",
  "const id = 1;\n// invariant-only: a marker two lines up covers nothing\n\nthrow new Error(`Order ${id} not found`);",
  "import { v } from 'convex/values';\n// invariant-only: a marker below the first statement is not a header\n\nexport const f = () => { throw new Error('Order not found'); };",
  "throw new Error('one'); // invariant-only: covers this line\nthrow new Error('two');",
])('rejects a plain Error that production would redact: %s', code => {
  expect(plainError(code)).toEqual(['architecture/no-plain-convex-error']);
});

it.each([
  "throw new ConvexError({ code: 'NOT_FOUND', message: 'Order not found.' });",
  "refuse('NOT_FOUND', 'Order not found.');",
  "throw new TypeError('not an Error identifier');",
  "throw error;",
  "throw new Error('Charge identity mismatch'); // invariant-only: Stripe webhook reconciliation",
  "const id = 1;\n// invariant-only — the scheduler passed a deleted id\nthrow new Error(`Missing job ${id}`);",
  "throw new Error(\n  'Provider refund exceeds recorded money',\n); // invariant-only: provider data",
  "// invariant-only: operator tooling only.\nimport { v } from 'convex/values';\nexport const f = () => { throw new Error('Requires an eval session'); };",
  "/* invariant-only: provider plumbing */\nexport const f = () => { throw new Error('LINE returned 500'); };",
])('allows ConvexError, refuse() and marked invariants: %s', code => {
  expect(plainError(code)).toEqual([]);
});

it('bans plain Errors in deployed Convex code, not in tests, harnesses, maintenance or generated code', async () => {
  const eslint = new ESLint();
  const rule = async (path: string) => (await eslint.calculateConfigForFile(path))?.rules?.['architecture/no-plain-convex-error'];
  expect(await rule('convex/pos/orders.ts')).toEqual([2]);
  for (const path of ['convex/pos/orders.test.ts', 'convex/testing/staff.test-support.ts', 'convex/maintenance/seed.ts', 'convex/_generated/api.d.ts', 'src/lib/x.ts']) {
    expect(await rule(path), path).toBeUndefined();
  }
});

const currencyIntl = (code: string) => new Linter().verify(code, {
  files: ['**/*.ts'],
  plugins: { architecture },
  languageOptions: { parser: tseslint.parser },
  rules: { 'architecture/no-currency-intl': 'error' },
}, 'src/components/example.ts').map(message => message.ruleId);

it.each([
  "new Intl.NumberFormat('en', { style: 'currency', currency: 'THB' });",
  'Intl.NumberFormat("th-TH", { style: "currency", currency: "USD" });',
  "new Intl['NumberFormat']('en-GB', { style: `currency`, currency: 'THB' });",
])('rejects ad-hoc currency Intl.NumberFormat outside src/shared/format: %s', code => {
  expect(currencyIntl(code)).toEqual(['architecture/no-currency-intl']);
});

it.each([
  "new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });",
  "new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });",
  "new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' });",
])('allows non-currency Intl.NumberFormat and other Intl formatters: %s', code => {
  expect(currencyIntl(code)).toEqual([]);
});

it('applies architecture/no-currency-intl to src/ except src/shared/format/**', async () => {
  const eslint = new ESLint();
  const rule = async (path: string) => (await eslint.calculateConfigForFile(path))?.rules?.['architecture/no-currency-intl'];
  expect(await rule('src/components/admin/labels.ts')).toEqual([2]);
  expect(await rule('src/shared/format/money.ts')).toBeUndefined();
});

it('limits raw public builders to the exact auth model and preserves internal builder reexports', () => {
  const raw = "import { query as rawQuery } from '../_generated/server';";
  expect(issues('convex/auth/model.ts', raw)).toEqual([]);
  expect(issues('convex/auth/model.js', raw)).not.toEqual([]);
  expect(issues('convex/auth/users.ts', raw)).not.toEqual([]);
  expect(issues('convex/auth/private/access.ts', raw.replace('../_generated', '../../_generated'))).not.toEqual([]);
  expect(issues('convex/auth/model.ts', "export { internalQuery, internalMutation, internalAction } from '../_generated/server';")).toEqual([]);
  expect(issues('convex/auth/model.ts', "export { query } from '../_generated/server';")).not.toEqual([]);
});

it.each([
  ['convex/rogue.ts', "import { adminMutation } from './auth/model'; export const write = adminMutation({args:{},handler:()=>null});"],
  ['convex/lib/rogue.js', 'export async function load(context) { return context.db.query("orders"); }'],
  ['convex/lib/readBudget.ts', 'export function load(context) { return context.db.query("orders"); }'],
  ['convex/pos/model.ts', "import { internalQuery as own } from '../auth/model'; export const read = own({args:{},handler:()=>null});"],
  ['convex/pos/private/read.mjs', "import { adminQuery } from '../../auth/model'; export const read = adminQuery({args:{},handler:()=>null});"],
  ['convex/pos/orders.ts', "import { adminQuery as builder } from '../auth/model'; const alias = builder; export const read = alias({});"],
  ['convex/pos/orders.ts', "import * as access from '../auth/model'; export const read = access.adminQuery({});"],
  ['convex/pos/orders.ts', "import { adminQuery } from '../auth/model'; const read = adminQuery({}); export { read };"],
  ['convex/pos/orders.ts', "import { adminQuery } from '../auth/model'; export const read = adminQuery(options);"],
])('rejects misplaced or ambiguous registration/ctx forms in %s', (path, source) => {
  expect(issues(path, source)).not.toEqual([]);
});

it.each([
  "import { hidden } from '../services';",
  "export { hidden } from 'convex/services';",
  "import { hidden as alias } from '../services/private/photos.js';",
  "import type { Hidden } from '../services/appointments.tsx';",
  "export * from '../services/appointments.mjs';",
  "export * as helpers from '../services/private/photos';",
  "const helpers = await import('../services/private/photos');",
  "const helpers = require('../services/private/photos');",
  "type Hidden = import('../services/private/photos').Hidden;",
  "import helpers = require('../services/private/photos');",
  "await import('../' + domain + '/private/photos');",
])('requires cross-domain model imports for %s', source => {
  expect(issues('convex/pos/orders.ts', source)).not.toEqual([]);
});

it.each([
  "import type { Hidden } from 'convex/pos/model.js';",
  "export * from '../../convex/pos/private/orderLinks.mjs';",
  "export * as backend from 'convex/bookings/bookings';",
  "await import('convex/lib/readBudget');",
  "type Context = import('convex/_generated/server').QueryCtx;",
  "const backend = require('convex/services/model');",
])('keeps browser dependencies off backend implementations for %s', source => {
  expect(issues('src/components/leak.tsx', source)).not.toEqual([]);
});

it.each([
  "import type { QueryCtx as Context } from '../_generated/server';",
  "import { publicQuery as register } from '../auth/model';",
  "export * from '../lib/readBudget';",
  "import { helpers } from '../pos/model';",
  "export const url = process['env'].URL;",
  "const { env } = process;",
  "const send = globalThis.fetch;",
  "const send = globalThis['fetch'];",
  "const send = globalThis[name];",
  "const runtime = globalThis; export const send = runtime['fetch'];",
  "const { fetch: send } = globalThis;",
  "const socket = new WebSocket('wss://example.test');",
  "const environment = import.meta.env;",
  "import { readFile } from 'node:fs/promises';",
  'export function total(ctx) { return ctx.db.get("id"); }',
])('enforces shared purity for %s', source => {
  expect(issues('convex/shared/leak.ts', source)).not.toEqual([]);
});

it('preserves legitimate typed browser/shared imports, domain models and focused private tests', () => {
  expect(issues('src/components/good.tsx', "import type { Doc } from 'convex/_generated/dataModel'; import type { PriceQuote } from 'convex/shared/pricing.js'; import { api } from 'convex/_generated/api'; import { useQuery } from 'convex/react';")).toEqual([]);
  expect(issues('convex/shared/good.ts', "import { type Doc } from '../_generated/dataModel'; import { v } from 'convex/values'; import { percentageOf } from './money'; // process.env and fetch() are only a comment\n export const label = 'ctx.db.query';")).toEqual([]);
  expect(issues('convex/shared/data.ts', 'export const audit = { process: "booking", fetch: "caption" }; export type Details = { ctx: string }; export const label = audit.process;')).toEqual([]);
  expect(issues('convex/shared/crypto.ts', 'export const digest = globalThis.crypto.subtle;')).toEqual([]);
  expect(issues('convex/shared/parameters.ts', 'export function title(document: { title: string }) { return document.title; } const process = "booking"; export const label = process;')).toEqual([]);
  expect(issues('convex/shared/fields.ts', 'type Callback = Function; export function copy(data: { window: number, document: string }) { const { document: label } = data; return { window: data.window, label }; }')).toEqual([]);
  expect(issues('convex/pos/orders.ts', "import { createAppointmentRecord } from '../services/model.js'; import { internalMutation as command } from '../auth/model'; export const write = command({ args: {}, handler: () => null });")).toEqual([]);
  expect(issues('convex/pos/private/orderLinks.test.ts', "import { privateHelper } from '../../services/private/photos';")).toEqual([]);
  expect(issues('tests/unit/example.test.ts', "import { privateHelper } from '../../convex/pos/private/orderLinks';")).toEqual([]);
});

it.each([
  "import { fixture } from '../../../tests/support/checkout-backend';",
  "import { fixture } from './fixture.test';",
  "export * from '../../../tests';",
])('keeps browser production code off test infrastructure: %s', source => {
  expect(issues('src/components/admin/feature.tsx', source)).not.toEqual([]);
});

it('refuses invalid syntax and runtime cycles or registrations behind model interfaces', () => {
  expect(issues('convex/pos/orders.ts', 'import {')).not.toEqual([]);
  expect(inspectRuntimeGraph({
    'convex/pos/model.ts': "export { read } from './orders.js';",
    'convex/pos/orders.ts': "import { internalQuery } from '../auth/model'; export const read = internalQuery({args:{},handler:()=>null});",
  })).toEqual(expect.arrayContaining([expect.stringContaining('reexports endpoint registrations')]));
  expect(inspectRuntimeGraph({
    'convex/pos/model.ts': "import { read as hidden } from './orders'; export { hidden as safe };",
    'convex/pos/orders.ts': "import { internalQuery } from '../auth/model'; export const read = internalQuery({args:{},handler:()=>null});",
  })).toEqual(expect.arrayContaining([expect.stringContaining('reexports endpoint registrations')]));
  expect(inspectRuntimeGraph({
    'convex/pos/model.ts': "export { b } from './private/b';",
    'convex/pos/private/b.mjs': "export { a } from '../model';",
  })).toEqual(expect.arrayContaining([expect.stringContaining('Runtime cycle')]));
  expect(inspectRuntimeGraph({ 'convex/pos/same.ts': '', 'convex/pos/same.js': '' })).toEqual(['Ambiguous deployed module: convex/pos/same']);
  expect(inspectRuntimeGraph({
    'convex/pos/model.ts': "import type { B } from './private/b'; export type A = B;",
    'convex/pos/private/b.ts': "import type { A } from '../model'; export type B = A[];",
  })).toEqual([]);
});

it('checks every current deployed source and actual emitted backend graph without historical snapshots', () => {
  function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.name === '_generated' ? [] : entry.isDirectory() ? walk(join(dir, entry.name)) : SOURCE_EXTENSION.test(entry.name) ? [join(dir, entry.name)] : []);
  }
  const sources = Object.fromEntries([...walk('src'), ...walk('convex')].map(path => [path, readFileSync(path, 'utf8')]));
  for (const [path, source] of Object.entries(sources)) expect(issues(path, source), path).toEqual([]);
  expect(inspectRuntimeGraph(sources)).toEqual([]);
});

it.each([
  "import { read as registeredRead } from './orders'; export const forwarded = registeredRead;",
  "import { read } from './orders'; const renamed = read; export { renamed as forwarded };",
  "import * as endpoints from './orders'; export const forwarded = endpoints.read;",
  "import * as endpoints from './orders'; const renamed = endpoints; export const forwarded = renamed['read'];",
])('rejects endpoint aliases forwarded through a model: %s', model => {
  expect(inspectRuntimeGraph({
    'convex/pos/model.ts': model,
    'convex/pos/orders.ts': "import { internalQuery } from '../auth/model'; export const read = internalQuery({args:{},handler:()=>null});",
  })).toEqual(expect.arrayContaining([expect.stringContaining('reexports endpoint registrations')]));
});

// Unit tests and generated declarations must never keep a deployed endpoint alive.
// Manual operator commands and staged commerce endpoints each need a documented reason.
const functionReferenceAllowlist: Record<string, string> = {
  "auth/owners:listOwners": "Deployment CLI enumerates company owner grants.",
  "auth/owners:revokeOwner": "Deployment CLI revokes an owner while retaining another owner grant.",
  "pos/onlinePayments:closeRecovery": "Staged: WIRE-2 staff recovery screen closes an online bill payment after its hold.",
  "pos/onlinePayments:confirmEmbeddedPromptPayProof": "Staged: WIRE-2 Guest payments settings confirm the embedded Thai QR proof.",
  "pos/onlinePayments:issues": "Staged: WIRE-2 staff recovery screen lists online bill payments and refunds that need a person.",
  "pos/onlinePayments:resolveRefund": "Staged: WIRE-2 staff recovery screen resolves a failed or manual online refund.",
  "branches/branches:setState": "Staged: Settings › Branches state actions return with the Phuket launch (plan step 7).",
  "pos/commands/adjust:approve": "Dormant D19 approval command for the W3+ desk approval panel.",
  "catalog/publicProperties:featuredReviews": "Previous site builds' root and home loaders read it; it returns an empty list since staff-typed reviews retired (W9). Remove once no previous build is live.",
  "maintenance/aiEval:cancelTestBookings": "Operator command: convex/maintenance/aiEval.ts usage comments.",
  "maintenance/aiEval:cleanup": "Operator command: convex/maintenance/aiEval.ts usage comments.",
  "maintenance/aiEval:seed": "Operator command: convex/maintenance/aiEval.ts usage comments.",
  "maintenance/tourCertificates:page": "Operator command: docs/architecture/tour-certificate-recovery.md marker audit and clear.",
  "messaging/staffInbox:resumePendingEmail": "Deployment operator resumes pending inbound mail after maintenance using the DEPLOYMENT.md recovery runbook.",
  "messaging/projectionMaintenance:initializeInbox": "Operator command: bounded inbox projection initialization on a populated deployment (removed with the D2 schema purge).",
  "commerce/stock:clearConflictingSku": "Deployment-admin collision repair for imported SKUs, documented in DEPLOYMENT.md.",
  "commerce/purchasing:backfillPurchasingLegacy": "Operator migration reconstructs historical PO line values and indexes existing documents during rollout.",
  "commerce/purchasing:rebuildPurchaseLineValuation": "Operator migration: exact chunked valuation of one long-history PO line reported pending by backfillPurchasingLegacy (stock-dashboard-rollout.md).",
  "commerce/purchasing:backfillSupplierData": "Operator migration for existing supplier activity and contact search, documented in stock-dashboard-rollout.md.",
  "marketing/profitViews:drainPreparedViews": "Operator rollback command documented in profitability-snapshot-rollback.md.",
  "commerce/stock:backfillMovementFilters": "Optional operator command to refresh historical staff search keys without altering movement evidence.",
  "pos/commands/saveOrder:saveOrder": "No checkout screen saves an order on its own any more (Wave D1c-2a); remove the endpoint with the backend cleanup.",
  "commerce/paymentCutover:closeDirectPanel": "Compatibility for open direct-pay tabs from the prior bundle. The RPC refuses unresolved panels; remove it after cutover reloads those tills.",
};

it('gives every exported Convex function a non-test caller or a documented exception', () => {
  const sources = new Map<string, ts.SourceFile>();
  function walk(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '_generated') walk(path);
      } else if (SOURCE_EXTENSION.test(path) && !isTestSource(path) && !path.endsWith('.d.ts')) {
        sources.set(path, ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true));
      }
    }
  }
  for (const dir of ['convex', 'src', 'scripts']) walk(dir);
  const functions = new Set<string>();
  const references = new Set<string>();
  for (const [path, file] of sources) {
    if (isConvexEntryFile(path)) {
      const inspected = inspectConvexAccess(path, file.text, file);
      expect(inspected.violations, path).toEqual([]);
      for (const name of inspected.endpoints) functions.add(`${modulePath(path).slice(7)}:${name}`);
    }
    const wiring = inspectEndpointReferences(path, file.text);
    for (const target of wiring.references) references.add(target);
    for (const target of wiring.functions) functions.add(target);
  }
  expect(functions.size).toBeGreaterThan(0);
  for (const [path, reason] of Object.entries(functionReferenceAllowlist)) {
    expect(functions.has(path), `Stale function allowlist entry: ${path}`).toBe(true);
    expect(reason.trim(), path).not.toBe('');
    expect(references.has(path), `Allowlisted function now has a caller; remove its exception: ${path}`).toBe(false);
  }
  expect([...functions].filter(path => !references.has(path) && !functionReferenceAllowlist[path]).sort(),
    'Convex exports need a production reference or a one-line allowlist reason').toEqual([]);
});
