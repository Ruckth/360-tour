// Offline schema assembly inspection. Follow bindings from defineSchema, never scan
// every defineTable in the repository (which would include unreachable/component tables).
import ts from 'typescript';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';

export const SCHEMA_DOMAINS = ['auth', 'branches', 'catalog', 'bookings', 'services', 'pos', 'marketing', 'messaging', 'concierge', 'settings', 'commerce'];
export const PROFITABILITY_TABLE_NAMES = ['serviceCostSchedules','serviceFinanceMonths','serviceProfitViews','serviceProfitViewChunks'];
/** Per-person admin calendar layout (settings), reviewed in the flexible calendar change. */
export const CALENDAR_TABLE_NAMES = ['calendarPreferences'];
/** One value row per customer (pos), reviewed in Customers Phase 3a; To chase rows and follow-up tasks, Phase 4a; consent events and audience snapshots, Phase 4b; membership plans and sold memberships, Phase 4d; guest-account bindings and contact changes, and the guest points programme, accounts, per-source holdings and ledger, guest account; guest stay preferences and data requests, guest self-service. */
export const CUSTOMER_TABLE_NAMES = ['customerMetrics', 'customerChase', 'followUps', 'customerConsents', 'outreachAudiences', 'membershipPlans', 'customerMemberships', 'guestAccounts', 'guestContactChanges', 'loyaltyProgram', 'pointsAccounts', 'pointsHoldings', 'pointsEntries', 'guestStayPreferences', 'guestDataRequests'];
export const COMMERCE_TABLE_NAMES = [
  'branches', 'productCategories', 'products', 'productVariants', 'stockLevels', 'stockMovements',
  'handovers', 'packages', 'packageVersions', 'sessionGrants', 'sessionUses', 'grantServices',
  'voucherTemplates', 'vouchers', 'voucherCodes', 'voucherEntries', 'commerceAdjustments', 'commerceSettings',
  'frequentPins', 'paymentAttempts', 'directPaymentPanels', 'orderReturns', 'returnPayouts',
];
/** Stay confirmations and hosted Stripe checkout, with W1a-2's signed gateway events (Thai QR and card). */
export const BOOKING_DELIVERY_TABLES = ['bookingConfirmationDeliveries', 'stripeCheckoutAttempts', 'stripeCaptureReviews', 'stayGatewayEvents']
  .map(name => ({ name, source: 'convex/bookings/tables.ts' }));
/** W1a guest bank transfer checks (bookings). */
export const TRANSFER_CHECK_TABLES = [
  { name: 'guestTransferChecks', source: 'convex/bookings/transferTables.ts' },
  { name: 'guestTransferCredits', source: 'convex/bookings/transferTables.ts' },
];
/** W1b-1 guest online order payments: attempts (one order claim each), the paid-order outbox and refunds; W1b-2 signed provider events; W1b-3 private pay-page grants (pos). */
export const ONLINE_PAYMENT_TABLES = ['onlinePaymentAttempts', 'paidOrderEvents', 'onlineRefunds', 'onlinePaymentEvents', 'guestPayGrants']
  .map(name => ({ name, source: 'convex/pos/onlinePaymentTables.ts' }));
export const SERVICE_PAYMENT_TABLES = ['serviceStripeCheckoutAttempts', 'serviceStripeCaptureReviews', 'serviceStripeRefundCharges']
  .map(name => ({ name, source: 'convex/services/tables.ts' }));
export const STAFF_CHANNEL_TABLES = ['staffChannelInbound', 'staffChannelRefs', 'smsConsents']
  .map(name => ({ name, source: 'convex/messaging/tables.ts' }));
/** Hashed My trip secret-link grants (W2a-1) and Find my trip delivery rows (W2a-2), bookings. */
export const TRIP_TABLES = [
  { name: 'tripLinkGrants', source: 'convex/bookings/tripTables.ts' },
  { name: 'tripRecoveryDeliveries', source: 'convex/bookings/tripTables.ts' },
];
/** The W5a-1 guest email outbox (bookings). */
export const LIFECYCLE_EMAIL_TABLES = [{ name: 'guestEmailDeliveries', source: 'convex/bookings/lifecycleEmailTables.ts' }];
export const INTAKE_TABLES = [
  {name: 'guestDocumentScanDaily', source: 'convex/settings/tables.ts'},
  {name: 'stayingGuests', source: 'convex/bookings/tables.ts'},
  {name: 'occupantRegistrations', source: 'convex/bookings/tables.ts'},
  {name: 'occupantRegistrationEvents', source: 'convex/bookings/tables.ts'},
  {name: 'intakeProfileRevisions', source: 'convex/settings/tables.ts'},
  {name: 'appointmentIntakeAnswers', source: 'convex/services/tables.ts'},
  {name: 'serviceStaffIdentities', source: 'convex/services/tables.ts'},
];
const STOCK_TABLE_GROUPS = {
  'convex/commerce/stockCoreTables.ts': [
    'stockBins', 'stockBinPositions', 'stockBinRelocations',
    'stockGrants', 'stockBranchPolicies', 'stockReorderPoints', 'stockOperations', 'stockOperationKeys', 'stockCorrections', 'stockProblemReports',
  ],
  'convex/commerce/purchasingTables.ts': [
    'suppliers', 'supplierActivity', 'purchaseRequests', 'purchaseRequestLines', 'purchaseOrders', 'purchaseOrderLines',
    'purchaseOrderRevisions', 'supplierReceipts', 'supplierReceiptLines', 'supplierReceiptAdjustments', 'purchaseHolds',
    'stockIncoming', 'purchaseOperations', 'purchaseEvents',
  ],
  'convex/commerce/stockExpansionTables.ts': [
    'stockTracking', 'stockLots', 'stockLotBalances', 'stockLotMovements', 'stockReservations',
    'stockTransfers', 'stockTransferLines', 'stockTransferEvents', 'stockLotCountSessions',
  ],
  'convex/pos/tables.ts': ['retailCartAdds'],
};
export const STOCK_TABLES = Object.entries(STOCK_TABLE_GROUPS).flatMap(([source, names]) =>
  names.map(name => ({ name, source })));

// The guard fixture checks these against the reviewed historical schema. Static CI
// has a shallow checkout, so the scorecard reads the inventory without git history.
export const BASE_TABLE_NAMES = [
  'adminReplyAttempts', 'affiliateCreditChanges', 'affiliateCredits', 'appointmentChanges', 'appointmentFeeAttempts', 'appointmentPaymentCorrections',
  'appointmentPayments', 'appointmentRefunds', 'appointments', 'availability', 'bookingCreateAttempts', 'bookingPayments',
  'bookingRefunds', 'bookings', 'businessFacts', 'cashierRules', 'channelEvents', 'chatBrowserHandoffs',
  'chatStaticSuggestionInteractions', 'chatUnknownQuestions', 'configurationHistoryIndex', 'conversations', 'couponRedemptions', 'couponRefusalDays',
  'couponVersions', 'coupons', 'customerMergeJobs', 'customers', 'dateBlocks', 'displayDriverLeases',
  'displayPairLinks', 'displayPresence', 'displays', 'icalSources', 'leads', 'marketingAffiliates',
  'marketingCampaigns', 'marketingEvents', 'marketingGrants', 'marketingLinks', 'marketingSessionDays', 'marketingSessions',
  'marketingSpend', 'messages', 'orderAudit', 'orderCorrections', 'orderCounters', 'orderLineLinks',
  'orderLines', 'orderPayments', 'orderRefunds', 'orders', 'otaRates', 'properties',
  'rateLimits', 'recordChanges', 'reviewStats', 'reviews', 'rosterBatchItems', 'rosterBatches',
  'services', 'siteSettings', 'staff', 'staffApprovalRequests', 'staffAvatarUploads', 'staffDays',
  'staffGrants', 'staffPatternVersions', 'staffTimeOff', 'stripeRefundCharges', 'tills', 'tourScenes',
  'tourSnippets', 'users',
];

/** @param {TableSource[]} tables */
export function reviewedTableDifferences(tables) {
  const actual = new Map(tables.map(({ name, source }) => [name, source]));
  const expected = new Set([
    ...BASE_TABLE_NAMES, ...COMMERCE_TABLE_NAMES, ...PROFITABILITY_TABLE_NAMES, ...CALENDAR_TABLE_NAMES, ...CUSTOMER_TABLE_NAMES, 'propertyMediaUploads',
    ...[...STOCK_TABLES, ...INTAKE_TABLES, ...BOOKING_DELIVERY_TABLES, ...SERVICE_PAYMENT_TABLES, ...STAFF_CHANNEL_TABLES, ...TRIP_TABLES, ...TRANSFER_CHECK_TABLES, ...ONLINE_PAYMENT_TABLES, ...LIFECYCLE_EMAIL_TABLES].map(({ name }) => name),
  ]);
  return [
    ...[...expected].filter(name => !actual.has(name)).map(name => `Missing table: ${name}`),
    ...tables.filter(({ name }) => !expected.has(name)).map(({ name }) => `Unexpected table: ${name}`),
    ...[...STOCK_TABLES, ...INTAKE_TABLES, ...BOOKING_DELIVERY_TABLES, ...SERVICE_PAYMENT_TABLES, ...STAFF_CHANNEL_TABLES, ...TRIP_TABLES, ...TRANSFER_CHECK_TABLES, ...ONLINE_PAYMENT_TABLES, ...LIFECYCLE_EMAIL_TABLES].filter(({ name, source }) => actual.has(name) && actual.get(name) !== source)
      .map(({ name, source }) => `Wrong owner for ${name}: expected ${source}, found ${actual.get(name)}`),
  ];
}

/** @typedef {{name: string, source: string}} TableSource */

/** A reader works on a checkout, a historical git tree, or an in-memory test repository.
 * @param {string} root @param {string} [ref]
 * @returns {(path: string) => string | undefined}
 */
export function schemaSourceReader(root, ref) {
  /** @type {Map<string, string | undefined>} */
  const cache = new Map();
  return path => {
    if (cache.has(path)) return cache.get(path);
    let source;
    if (ref) {
      try { source = execFileSync('git', ['show', `${ref}:${path}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
      catch { source = undefined; }
    } else {
      const absolute = resolve(root, path);
      source = existsSync(absolute) ? readFileSync(absolute, 'utf8') : undefined;
    }
    cache.set(path, source);
    return source;
  };
}

/** @param {(path: string) => string | undefined} readSource */
export function inspectSchema(readSource) {
  /** @type {Map<string, {file: import('typescript').SourceFile, source: string}>} */
  const modules = new Map();
  /** @param {string} path */
  function load(path) {
    let loaded = modules.get(path);
    if (!loaded) {
      const source = readSource(path);
      if (source === undefined) throw new Error(`Missing schema source: ${path}`);
      const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
      if (ts.transpileModule(source, { reportDiagnostics: true }).diagnostics?.length) throw new Error(`Invalid schema syntax: ${path}`);
      loaded = { file, source };
      modules.set(path, loaded);
    }
    return loaded;
  }
  /** @param {string} path @param {string} specifier */
  function localPath(path, specifier) {
    if (!specifier.startsWith('.')) throw new Error(`Schema assembly must use repository imports: ${specifier}`);
    const base = posix.normalize(posix.join(posix.dirname(path), specifier));
    if (!base.startsWith('convex/') || base.split('/').includes('node_modules')) throw new Error(`Schema import outside convex/: ${base}`);
    const candidates = /\.[cm]?[jt]s$/.test(base) ? [base.replace(/\.js$/, '.ts'), base] : [base + '.ts', base + '.js', base + '/index.ts'];
    const found = candidates.find(candidate => readSource(candidate) !== undefined);
    if (!found) throw new Error(`Unresolved schema import: ${path} → ${specifier}`);
    return found;
  }
  /** @param {string} path @param {string} name */
  function binding(path, name) {
    const { file } = load(path);
    for (const statement of file.statements) {
      if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && !statement.importClause?.isTypeOnly) {
        const clause = statement.importClause;
        if (clause?.name?.text === name) return { path: localPath(path, statement.moduleSpecifier.text), name: 'default' };
        const names = clause?.namedBindings;
        if (names && ts.isNamedImports(names)) for (const spec of names.elements) {
          if (spec.name.text !== name || spec.isTypeOnly) continue;
          return { specifier: statement.moduleSpecifier.text, name: (spec.propertyName ?? spec.name).text, path };
        }
      }
      if (ts.isVariableStatement(statement)) for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.name.text === name && declaration.initializer) return { path, node: declaration.initializer };
      }
      if (name === 'default' && ts.isExportAssignment(statement) && !statement.isExportEquals) return { path, node: statement.expression };
    }
    throw new Error(`Unsupported/missing schema binding: ${path}:${name}`);
  }
  /** @type {Set<string>} */
  const resolving = new Set();
  /** @param {string} path @param {string} name @param {(path: string, node: import('typescript').Expression) => TableSource[]} consume
   * @returns {TableSource[]}
   */
  function follow(path, name, consume) {
    const key = `${path}:${name}`;
    if (resolving.has(key)) throw new Error(`Circular schema assembly: ${key}`);
    resolving.add(key);
    try {
      const value = binding(path, name);
      if (value.node) return consume(path, value.node);
      const target = value.specifier ? localPath(path, value.specifier) : value.path;
      return follow(target, value.name, consume);
    } finally { resolving.delete(key); }
  }
  /** @param {string} path @param {import('typescript').Expression} expression @param {string} name */
  function convexBuilder(path, expression, name) {
    if (!ts.isIdentifier(expression)) return false;
    const value = binding(path, expression.text);
    return value.specifier === 'convex/server' && value.name === name;
  }
  /** @param {string} path @param {import('typescript').Expression} expression */
  function table(path, expression) {
    // Only unwrap index declarations; do not accept arbitrary wrapper calls.
    while (ts.isCallExpression(expression) && ts.isPropertyAccessExpression(expression.expression)
      && ['index', 'searchIndex', 'vectorIndex'].includes(expression.expression.name.text)) expression = expression.expression.expression;
    if (!ts.isCallExpression(expression) || !convexBuilder(path, expression.expression, 'defineTable')) {
      throw new Error(`Unsupported table definition in ${path}: ${expression.getText(load(path).file)}`);
    }
  }
  /** @param {string} path @param {import('typescript').Expression} expression @returns {TableSource[]} */
  function object(path, expression) {
    while (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)) expression = expression.expression;
    if (ts.isIdentifier(expression)) return follow(path, expression.text, object);
    if (!ts.isObjectLiteralExpression(expression)) throw new Error(`Unsupported schema assembly in ${path}`);
    return expression.properties.flatMap(property => {
      if (ts.isSpreadAssignment(property)) return object(path, property.expression);
      if (!ts.isPropertyAssignment(property) || !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) throw new Error(`Unsupported table key in ${path}`);
      table(path, property.initializer);
      return [{ name: property.name.text, source: path }];
    });
  }
  const tables = follow('convex/schema.ts', 'default', (path, expression) => {
    if (!ts.isCallExpression(expression) || !convexBuilder(path, expression.expression, 'defineSchema') || !expression.arguments[0]) throw new Error('Expected default defineSchema assembly');
    return object(path, expression.arguments[0]);
  });
  /** @type {Set<string>} */
  const names = new Set();
  for (const table of tables) {
    if (names.has(table.name)) throw new Error(`Duplicate schema table: ${table.name}`);
    names.add(table.name);
  }
  const assemblySources = [...modules.keys()];
  // Preserve/verify runtime validator dependencies too: checking schema.ts alone
  // would miss a changed domain table or imported leaf validator during rollback.
  for (const [path, { file }] of modules) for (const statement of file.statements) {
    if (!(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) || !statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier) || (ts.isExportDeclaration(statement) && statement.isTypeOnly)) continue;
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause?.isTypeOnly) continue;
      const names = clause?.namedBindings;
      if (!clause?.name && names && ts.isNamedImports(names) && names.elements.every(spec => spec.isTypeOnly)) continue;
    }
    if (statement.moduleSpecifier.text.startsWith('.')) load(localPath(path, statement.moduleSpecifier.text));
  }
  return { tables, assemblySources, sources: Object.fromEntries([...modules].map(([path, loaded]) => [path, loaded.source])) };
}
