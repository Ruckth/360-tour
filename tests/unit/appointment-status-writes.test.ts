import { dirname, join, relative } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { isTestSource } from '../../scripts/lib/architecture.mjs';

/**
 * `in_service` and `completed` are reached only through `changeAppointmentStatus` (services/model), which
 * holds the revision, step, deposit, price, intake and visit-hold checks. Default deny: a database write
 * that can reach an appointment fails unless its value provably cannot carry one of the two statuses.
 */
const ALLOWED: Record<string, string> = {
  'convex/auth/private/reportSources.ts#watchReportSources': 'the `db` every mutation gets: it passes on the caller\'s own write, which is checked where it is written',
  'convex/services/private/appointmentStatus.ts#changeAppointmentStatus': 'the one transition helper',
  'convex/services/private/appointmentChanges.ts#recordAppointmentChange': 'the shared history writer; its callers are checked here',
  'convex/services/private/serviceSlots.ts#createAppointmentRecord': 'a booking entered after it ended is created as completed: a new record, not a transition',
  'convex/visits/private/erasure/apply.ts#save': 'erasing replaces whole rows of any table; on an appointment it puts the stored status back before writing',
};

/** Callers that pass `createAppointmentRecord` a policy, which can name a checked actor and create a completed row. */
const POLICY_CALLERS = ['convex/services/private/appointmentCommands.ts#createDeskAppointment'];

const GUARDED = ['in_service', 'completed'];
const WRITES = ['patch', 'replace', 'insert'];
const WATCHED = ['recordAppointmentChange', 'createAppointmentRecord'];
const root = process.cwd();
const fixture = join(root, 'convex/statusWriteFixture.ts');

const fixtureSource = `
    import type { Doc, Id, TableNames } from './_generated/dataModel';
    import type { MutationCtx as C } from './_generated/server';
    import { recordAppointmentChange as record, createAppointmentRecord } from './services/model';
    type A = Id<'appointments'>;
    type S = Doc<'appointments'>['status'];
    export async function direct(ctx: C, id: A) { await ctx.db.patch(id, { status: 'completed' }); }
    export async function variable(ctx: C, id: A, status: S) { await ctx.db.patch(id, { status }); }
    export async function renamedDb(ctx: C, id: A, status: S) { const db = ctx.db; await db.patch(id, { status }); }
    export async function pickedDb({ db }: C, id: A, status: S) { await db.patch(id, { status }); }
    export async function bracket(ctx: C, id: A) { await ctx.db['patch'](id, { status: 'completed' }); }
    export async function castNever(ctx: C, id: A) { await ctx.db.patch(id, { status: 'completed' } as never); }
    export async function anyValue(ctx: C, id: A, value: any) { await ctx.db.patch(id, value); }
    export async function anyId(ctx: C, id: any) { await ctx.db.patch(id, { status: 'completed' }); }
    export async function anyTableId(ctx: C, id: Id<TableNames>) { await ctx.db.patch(id, { status: 'completed' } as never); }
    export async function dynamicTable(ctx: C, table: any, value: object) { await ctx.db.insert(table, { ...value, status: 'completed' } as never); }
    export async function computed(ctx: C, id: A, key: string) { await ctx.db.patch(id, { [key]: 'completed' }); }
    export async function declared(ctx: C, id: A, value: { notes: string } | { status: S }) { await ctx.db.patch(id, value); }
    export async function pickedMethod(ctx: C) { const { patch } = ctx.db; return patch; }
    export async function computedMethod(ctx: C, name: 'patch') { return ctx.db[name]; }
    export async function recorded(ctx: C, row: Doc<'appointments'>) { await record(ctx, row, { status: 'in_service' }, { actor: 'a', kind: 'status' }); }
    export async function aliased(ctx: C) { const write = record; return [ctx, write]; }
    export async function created(ctx: C, input: any) { await createAppointmentRecord(ctx, input, { kind: 'admin_historical', checkedActor: 'a' }); }
    export async function cancelled(ctx: C, id: A) { await ctx.db.patch(id, { status: 'cancelled' }); }
    export async function notes(ctx: C, id: A, notes: string) { await ctx.db.patch(id, { notes }); }
    export async function otherTable(ctx: C, id: Id<'bookings'>) { await ctx.db.patch(id, { status: 'completed' }); }
    export function text(value: string) { return value.replace('a', String(value)); }
  `;

// Slow by nature, and left so: nearly all of it is type checking, and reading fewer files would check less.
/** One program for both tests: the deployed sources plus a made-up file of write forms that must fail. */
function program() {
  const config = join(root, 'convex/tsconfig.json');
  const parsed = ts.parseJsonConfigFileContent(ts.readConfigFile(config, ts.sys.readFile).config, ts.sys, dirname(config));
  // Test files and their packages are left out: loading them doubles the run time.
  const files = parsed.fileNames.filter(path => !isTestSource(relative(root, path).split('\\').join('/')));
  const host = ts.createCompilerHost(parsed.options, true);
  const { getSourceFile, fileExists } = host;
  host.fileExists = path => path === fixture || fileExists(path);
  host.getSourceFile = (path, version, ...rest) => path === fixture ? ts.createSourceFile(path, fixtureSource, version, true) : getSourceFile.call(host, path, version, ...rest);
  return ts.createProgram([...files, fixture], parsed.options, host);
}

function unwrap(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)
    ? unwrap(node.expression) : node;
}

const memberName = (node: ts.Node) => ts.isPropertyAccessExpression(node) ? node.name.text
  : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;

/** The second argument of a `String.replace`. */
const isText = (value: ts.Expression) => ts.isStringLiteralLike(value) || ts.isTemplateExpression(value) || ts.isArrowFunction(value) || ts.isFunctionExpression(value);

/** An object literal that visibly has no guarded status, decided without type information. */
function plainlySafe(value: ts.Expression) {
  const node = unwrap(value);
  return ts.isObjectLiteralExpression(node) && node.properties.every(property => {
    if (!(ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) || ts.isComputedPropertyName(property.name)) return false;
    if (property.name.getText().replace(/['"]/g, '') !== 'status') return true;
    if (!ts.isPropertyAssignment(property)) return false;
    const status = unwrap(property.initializer);
    return ts.isStringLiteralLike(status) && !GUARDED.includes(status.text);
  });
}

function scan(compiled: ts.Program) {
  const writes = new Set<string>();
  const policyCallers = new Set<string>();
  const loose = new Set<string>();
  let checker: ts.TypeChecker | undefined;
  const types = () => checker ??= compiled.getTypeChecker();

  const parts = (type: ts.Type): ts.Type[] => type.isUnion() ? type.types.flatMap(parts) : [type];
  const UNKNOWN = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never;
  const NOTHING = ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Never;

  const statusCanBeGuarded = (type: ts.Type) => parts(type).some(part => part.isStringLiteral()
    ? GUARDED.includes(part.value) : !(part.flags & NOTHING));

  function canCarry(value: ts.Expression) {
    if (plainlySafe(value)) return false;
    const inner = unwrap(value);
    return parts(types().getTypeAtLocation(inner)).some(part => {
      if (part.flags & UNKNOWN || part.getStringIndexType() || part.flags & ts.TypeFlags.TypeParameter) return true;
      const status = part.getProperty('status');
      return Boolean(status) && statusCanBeGuarded(types().getTypeOfSymbolAtLocation(status!, inner));
    });
  }

  /** The database writer, or a receiver whose type says nothing. */
  function isWriter(receiver: ts.Expression) {
    const type = types().getTypeAtLocation(receiver);
    return Boolean(type.flags & ts.TypeFlags.Any) || Boolean(type.getProperty('patch') && type.getProperty('normalizeId'));
  }

  /** Whether a patched id can belong to an appointment; an id whose table can't be told counts. */
  function mayBeAppointment(id: ts.Expression) {
    return parts(types().getTypeAtLocation(unwrap(id))).some(part => {
      const table = part.getProperty('__tableName');
      if (!table) return true;
      return parts(types().getTypeOfSymbolAtLocation(table, id)).some(name => !name.isStringLiteral() || name.value === 'appointments');
    });
  }

  function unsafeWrite(method: string, args: ts.NodeArray<ts.Expression>) {
    if (args.some(ts.isSpreadElement)) return true;
    const [first, second, third] = args;
    // A database write takes at least an id or table and a value.
    if (!first || !second) return false;
    const table = ts.isStringLiteralLike(first) ? first.text : undefined;
    if (method === 'insert') {
      if (table !== undefined) return table === 'appointments' && canCarry(second!);
      const names = parts(types().getTypeAtLocation(first));
      return names.some(name => !name.isStringLiteral() || name.value === 'appointments') && canCarry(second!);
    }
    if (third) return (table === undefined || table === 'appointments') && canCarry(third);
    return !plainlySafe(second) && mayBeAppointment(first) && canCarry(second);
  }

  function owner(node: ts.Node): string {
    for (let current = node.parent; current; current = current.parent) {
      if (ts.isFunctionDeclaration(current) && current.name) return current.name.text;
      if (ts.isVariableDeclaration(current) && ts.isIdentifier(current.name) && ts.isSourceFile(current.parent.parent.parent)) return current.name.text;
    }
    return 'module';
  }

  for (const file of compiled.getSourceFiles()) {
    const path = relative(root, file.fileName).split('\\').join('/');
    if (!path.startsWith('convex/') || path.startsWith('convex/_generated/') || file.isDeclarationFile || isTestSource(path)) continue;
    // Local names of the watched functions, so an import alias is followed.
    const local = new Map<string, string>(WATCHED.map(name => [name, name]));
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement) || !statement.importClause?.namedBindings || !ts.isNamedImports(statement.importClause.namedBindings)) continue;
      for (const binding of statement.importClause.namedBindings.elements) {
        const original = (binding.propertyName ?? binding.name).text;
        if (WATCHED.includes(original)) local.set(binding.name.text, original);
      }
    }

    const visit = (node: ts.Node) => {
      // Type positions and import/export lists don't use a value.
      if (ts.isImportDeclaration(node) || ts.isTypeNode(node) || (ts.isExportDeclaration(node) && !node.exportClause?.getText().includes(' as '))) return;
      const site = () => `${path}#${owner(node)}`;
      const called = ts.isCallExpression(node.parent) && node.parent.expression === node;
      const watched = ts.isIdentifier(node) ? local.get(node.text) : WATCHED.find(name => name === memberName(node));

      // A watched function may only be called: passing or renaming it hides its writes.
      if (watched && !(ts.isFunctionDeclaration(node.parent) && node.parent.name === node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
        if (!called) loose.add(site());
        else {
          const args = (node.parent as ts.CallExpression).arguments;
          if (watched === 'createAppointmentRecord' && (args.length > 2 || args.some(ts.isSpreadElement))) policyCallers.add(site());
          if (watched === 'recordAppointmentChange' && (args.some(ts.isSpreadElement) || (args[2] && canCarry(args[2])))) writes.add(site());
        }
      }

      const method = memberName(node);
      if (method && WRITES.includes(method)) {
        const receiver = (node as ts.PropertyAccessExpression).expression;
        if (called) {
          const args = (node.parent as ts.CallExpression).arguments;
          // Every call of these names counts as a database write, whatever the receiver is called: asking for
          // the receiver's type is slow. Only string replacement is set aside.
          const value = args[args.length - 1];
          if (value && !(method === 'replace' && isText(value)) && !plainlySafe(value) && unsafeWrite(method, args)) writes.add(site());
        } else if (isWriter(receiver)) loose.add(site());
      }
      // `const { patch } = ctx.db` and `ctx.db[name]` hide which write runs.
      if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) && WRITES.includes((node.propertyName ?? node.name).getText())) {
        const from = node.parent.parent;
        if (!ts.isVariableDeclaration(from) || !from.initializer || isWriter(from.initializer)) loose.add(site());
      }
      if (ts.isElementAccessExpression(node) && method === undefined && /(^|\.)db$/.test(unwrap(node.expression).getText())) loose.add(site());

      ts.forEachChild(node, visit);
    };
    ts.forEachChild(file, visit);
  }
  return { writes: [...writes].sort(), policyCallers: [...policyCallers].sort(), loose: [...loose].sort() };
}

let found: ReturnType<typeof scan> | undefined;
/** Findings in the real sources, or in the fixture. */
function findings(inFixture: boolean) {
  found ??= scan(program());
  const pick = (sites: string[]) => sites.filter(site => site.startsWith('convex/statusWriteFixture.ts#') === inFixture);
  return { writes: pick(found.writes), policyCallers: pick(found.policyCallers), loose: pick(found.loose) };
}

it('lets only the listed places write in_service or completed to an appointment', () => {
  expect(findings(false)).toEqual({ writes: Object.keys(ALLOWED).sort(), policyCallers: POLICY_CALLERS, loose: [] });
}, 180_000);

it('fails every indirect or undecidable write form, and leaves safe ones alone', () => {
  const at = (names: string[]) => names.map(name => `convex/statusWriteFixture.ts#${name}`).sort();
  expect(findings(true)).toEqual({
    writes: at(['direct', 'variable', 'renamedDb', 'pickedDb', 'bracket', 'castNever', 'anyValue', 'anyId', 'anyTableId', 'dynamicTable', 'computed', 'declared', 'recorded']),
    policyCallers: at(['created']),
    loose: at(['pickedMethod', 'computedMethod', 'aliased']),
  });
}, 60_000);
