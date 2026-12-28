// Recognize builders by imported identity, never by a bare spelling or a fixed endpoint quota.
import ts from 'typescript';
import { domainOf, importTarget, isSkippedSource, isTestSource, isConvexEntryFile, INSPECTED_SOURCE_EXTENSION, modulePath, sourceImports } from './architecture.mjs';
export const ACCESS_BUILDERS = new Set([
  'publicQuery', 'publicMutation', 'publicAction',
  'guestQuery', 'guestMutation', 'deviceQuery', 'deviceMutation',
  'authenticatedQuery', 'authenticatedMutation', 'authenticatedAction',
  'staffQuery', 'staffMutation', 'staffAction', 'adminQuery', 'adminMutation', 'adminAction',
  'marketingQuery', 'marketingMutation',
  // A Clerk sign-in bound to one partner (auth/private/partnerAccess requirePartner).
  'partnerQuery', 'partnerMutation',
  // Customer visit page: its switch, then the person's own list (auth/private/customerAccess requireCustomerPermission).
  'customerQuery', 'customerMutation',
  // Older customer endpoints: today's desk capability, or the person's own list when they have one (requireDeskOrList).
  'deskCustomerQuery', 'deskCustomerMutation',
]);
// Callable without a login: their responses must be explicitly validated projections.
const NO_LOGIN = new Set(['publicQuery', 'publicMutation', 'publicAction', 'guestQuery', 'guestMutation', 'deviceQuery', 'deviceMutation']);
const RAW = new Set(['query', 'mutation', 'action', 'httpAction', 'queryGeneric', 'mutationGeneric', 'actionGeneric', 'httpActionGeneric']);
const INTERNAL = new Set(['internalQuery', 'internalMutation', 'internalAction', 'internalQueryGeneric', 'internalMutationGeneric', 'internalActionGeneric']);
const builders = new Set([...RAW, ...INTERNAL, ...ACCESS_BUILDERS]);
/** A raw internal mutation writes past what keeps the stored report rows (auth/private/reportSources). These wait for the
 * Notifications work to land; do not add names. A stale entry fails tests/unit/architecture-guards.test.ts. */
export const PENDING_RAW_MUTATIONS = new Set(['convex/bookings/maintenance', 'convex/messaging/inboxLifecycle', 'convex/messaging/maintenance', 'convex/notifications/run', 'convex/services/maintenance', 'convex/services/serviceBookings']);
const isRawMutation = (/** @type {string} */ name) => name === 'internalMutation' || name === 'internalMutationGeneric';
/** @param {string} path @param {string} source @param {import('typescript').SourceFile} [parsed] */
export function inspectConvexAccess(path, source, parsed) {
  path = path.replaceAll('\\', '/');
  /** @type {string[]} */
  const violations = [];
  /** @type {{name: string, builder: string, policy: Record<string, string | undefined>, location: string}[]} */
  const registrations = [];
  /** @type {string[]} */
  const endpoints = [];
  if (isSkippedSource(path)) return { violations, registrations, endpoints };
  if (isConvexEntryFile(path) && !INSPECTED_SOURCE_EXTENSION.test(path)) violations.push(`${path}: unsupported deployable extension; use .ts, .tsx, .js or .mjs`);
  const file = parsed ?? ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  if (file.fileName !== path || file.text !== source) throw new Error('Parsed access source does not match its path/content');
  /** @type {Map<string, string>} */
  const bindings = new Map();
  const unknownBuilders = new Map();
  /** @type {Set<import('typescript').Node>} */
  const importNames = new Set();
  const authModel = path === 'convex/auth/model.ts';
  /** @param {import('typescript').Node} node */
  const location = node => `${path}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`;
  /** @param {import('typescript').Node} node @param {string} message */
  const fail = (node, message) => violations.push(`${location(node)} ${message}`);
  if (!('parseDiagnostics' in file) || !Array.isArray(file.parseDiagnostics) || file.parseDiagnostics.length) fail(file, 'cannot inspect invalid registration syntax');
  for (const { node, specifier, typeOnly, form } of sourceImports(file)) {
    if (!specifier || typeOnly) continue;
    const target = importTarget(path, specifier);
    if (!['convex/_generated/server', 'convex/server', 'convex/auth/model'].includes(target)) continue;
    if (form !== 'import' && form !== 'export') {
      fail(node, 'use named static imports for builder modules; dynamic/require builder bindings cannot be verified');
      continue;
    }
    const rawModule = target !== 'convex/auth/model';
    const names = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : ts.isExportDeclaration(node) ? node.exportClause : undefined;
    if (!names || ts.isNamespaceImport(names) || ts.isNamespaceExport(names)) {
      fail(node, 'use explicit named imports/reexports for builder modules; namespace/star bindings are ambiguous');
      continue;
    }
    if (ts.isImportDeclaration(node) && node.importClause?.name) fail(node, 'default builder module imports cannot be verified');
    for (const spec of names.elements) {
      if (spec.isTypeOnly) continue;
      const original = (spec.propertyName ?? spec.name).text;
      if (!builders.has(original)) {
        if (!rawModule && /(?:Query|Mutation|Action)$/.test(original)) {
          unknownBuilders.set(spec.name.text, original);
          importNames.add(spec.name);
        }
        continue;
      }
      if (rawModule && RAW.has(original) && !authModel) fail(spec, `imports/reexports raw ${original}; only convex/auth/model.ts owns raw public builders`);
      if (rawModule && isRawMutation(original) && !authModel && !isTestSource(path) && !PENDING_RAW_MUTATIONS.has(modulePath(path))) fail(spec, 'imports the raw internalMutation, which writes past the stored report rows; import it from auth/model');
      if (ts.isExportDeclaration(node)) {
        if (!(authModel && INTERNAL.has(original) && !isRawMutation(original))) fail(spec, 'do not reexport registration builders; import from auth/model at the registration');
      } else {
        bindings.set(spec.name.text, original);
        importNames.add(spec.name);
        const owner = domainOf(path) || path.startsWith('convex/maintenance/');
        if (!authModel && (!owner || !isConvexEntryFile(path) || isTestSource(path) || /\/(?:model|tables)\.[^.]+$|\/private\//.test(path)) && !(modulePath(path) === 'convex/http' && original === 'httpAction')) fail(spec, 'registration builders belong in domain endpoint files, not root, lib, model or private/test implementations');
      }
    }
  }
  /** @param {import('typescript').Node} node */
  function visit(node) {
    if (ts.isIdentifier(node) && unknownBuilders.has(node.text) && !importNames.has(node)) {
      const call = ts.isCallExpression(node.parent) && node.parent.expression === node ? node.parent : undefined;
      const declaration = call?.parent;
      const statement = declaration && ts.isVariableDeclaration(declaration) ? declaration.parent.parent : undefined;
      if (!call || statement && ts.isVariableStatement(statement) && statement.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) fail(node, `unknown access builder ${unknownBuilders.get(node.text)}; add its verified policy to ACCESS_BUILDERS before use`);
    }
    if (ts.isIdentifier(node) && bindings.has(node.text) && !importNames.has(node)) {
      const builder = bindings.get(node.text) ?? "";
      // auth/model composes wrappers and deliberately preserves internal queries and actions.
      if (!authModel) {
        if (!ts.isCallExpression(node.parent) || node.parent.expression !== node) fail(node, 'builder aliases, forwarding and indirect registration are unsupported; call the imported builder directly');
        else if (builder !== 'httpAction') {
          const call = node.parent, declaration = call.parent;
          const statement = ts.isVariableDeclaration(declaration) ? declaration.parent.parent : undefined;
          if (!ts.isVariableDeclaration(declaration) || !statement || !ts.isVariableStatement(statement) || !statement.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) || !ts.isIdentifier(declaration.name) || !call.arguments[0] || !ts.isObjectLiteralExpression(call.arguments[0])) fail(call, 'use export const name = builder({ ... }) so access policy and registration ownership can be verified');
          else {
            endpoints.push(declaration.name.text);
            if (ACCESS_BUILDERS.has(builder)) {
              const options = call.arguments[0];
              if (NO_LOGIN.has(builder) && !options.properties.some(p => !ts.isSpreadAssignment(p) && p.name.getText(file).replaceAll(/["']/g, '') === 'returns')) fail(declaration, `no-login ${builder} ${declaration.name.text} must declare returns: so it exposes only validated fields`);
              const policy = Object.fromEntries(options.properties.filter(ts.isPropertyAssignment).filter(p => ['reason', 'capability', 'permission', 'feature'].includes(p.name.getText(file).replaceAll(/["']/g, ''))).map(p => [p.name.getText(file).replaceAll(/["']/g, ''), ts.isStringLiteral(p.initializer) ? p.initializer.text : undefined]));
              registrations.push({ name: declaration.name.text, builder, policy, location: location(declaration) });
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return { violations, registrations, endpoints };
}
