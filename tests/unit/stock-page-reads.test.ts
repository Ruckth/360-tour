// @vitest-environment edge-runtime
/**
 * What each Stock page asks for, with the arguments it sends, on a big fixture: documents and ranges read (each with its
 * own limit) and a fingerprint of every answer for every role, so a faster query can't change what it says.
 *
 * `STOCK_SPEED_OUT=<file>` writes the measured reads as JSON instead of checking them. Functions are looked up by name,
 * so the file also runs on an older tree (a query that isn't there yet is left out).
 */
import { convexTest } from 'convex-test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import schema from '../../convex/schema';
import { countDb } from '../support/count-reads';
import { MONTH, NOW, PAGE_PEOPLE, pageIdentity, seedStockPages, TODAY, type PagePerson, type StockPageSeed } from '../support/stock-page-fixture';

const modules = import.meta.glob('/convex/**/*.ts');
const OUT = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.STOCK_SPEED_OUT;

type Handler = { _handler: (ctx: unknown, args: unknown) => Promise<unknown> };
type Call = [key: string, fn: string, args: (seed: StockPageSeed) => Record<string, unknown>];

async function handlerOf(fn: string): Promise<Handler | undefined> {
  const [module, name] = fn.split(':');
  const load = modules[`/convex/${module}.ts`];
  return load ? ((await load()) as Record<string, Handler | undefined>)[name] : undefined;
}

const page = { paginationOpts: { numItems: 25, cursor: null } };
const at = (seed: StockPageSeed) => ({ branchId: seed.hot });
const list = (more: Record<string, unknown> = {}) => (seed: StockPageSeed) => ({ branchId: seed.hot, ...more, ...page });

const CALLS: Call[] = [
  ['access', 'commerce/stock:access', at],
  ['recountSummary', 'commerce/stock:recountSummary', at],
  ['openReportCount', 'commerce/stock:openReportCount', at],
  ['openHoldCount', 'commerce/purchasing:openHoldCount', at],
  ['balances', 'commerce/stock:listBalances', list({ includeReorderPoint: true })],
  ['balancesSearch', 'commerce/stock:listBalances', list({ includeReorderPoint: true, search: 'Item 0' })],
  ['balancesRecount', 'commerce/stock:listBalances', list({ includeReorderPoint: true, recountOnly: true })],
  ['balancesLow', 'commerce/stock:listBalances', list({ includeReorderPoint: true, lowOnly: true })],
  ['compareBranches', 'commerce/stockCompare:branches', () => ({})],
  ['compareAll', 'commerce/stockCompare:balances', () => ({ filter: 'all', paginationOpts: { numItems: 20, cursor: null } })],
  ['compareLow', 'commerce/stockCompare:balances', () => ({ filter: 'low', paginationOpts: { numItems: 20, cursor: null } })],
  ['expiredLotsReview', 'commerce/stockLots:expiredLotsReview', at],
  ['itemsInOpenCount', 'commerce/stockCount:itemsInOpenCount', (seed) => ({ branchId: seed.hot, variantIds: seed.variants.slice(0, 50) })],
  ['listCounts', 'commerce/stockCount:listCounts', list()],
  ['countReview', 'commerce/stockCount:countReview', (seed) => ({ branchId: seed.hot, sessionId: seed.sessionId })],
  ['countApproval', 'commerce/stockCount:countApproval', (seed) => ({ branchId: seed.hot, sessionId: seed.sessionId })],
  ['countSession', 'commerce/stockCount:countSession', (seed) => ({ branchId: seed.hot, sessionId: seed.sessionId })],
  ['activity', 'commerce/stock:listActivity', list()],
  ['activityStaff', 'commerce/stock:listActivity', list({ actor: 'somchai' })],
  ['activityReason', 'commerce/stock:listActivity', list({ reasonCode: 'damaged' })],
  ['activityItemType', 'commerce/stock:listActivity', (seed) => ({ branchId: seed.hot, variantId: seed.variants[4], kind: 'write_off', ...page })],
  ['reports', 'commerce/stock:listReports', list({ status: 'open' })],
  ['valuationOverview', 'commerce/stockValuation:overview', at],
  ['valuationTotals', 'commerce/stockValuation:totalsPage', (seed) => ({ branchId: seed.hot, paginationOpts: { numItems: 500, cursor: null } })],
  ['valuationTotalsAll', 'commerce/stockValuation:totalsPage', (seed) => ({ branchId: seed.hot, allBranches: true, paginationOpts: { numItems: 500, cursor: null } })],
  ['valuationTransit', 'commerce/stockValuation:transitPage', (seed) => ({ branchId: seed.hot, paginationOpts: { numItems: 500, cursor: null } })],
  ['valuationItems', 'commerce/stockValuation:listItems', list()],
  ['valuationNeedsCost', 'commerce/stockValuation:listNeedsCost', list()],
  ['margins', 'commerce/stockMargins:margins', (seed) => ({ branchId: seed.hot, from: MONTH, to: MONTH })],
  ['losses', 'commerce/stockMargins:losses', (seed) => ({ branchId: seed.hot, month: MONTH })],
  ['used', 'commerce/stockMargins:used', (seed) => ({ branchId: seed.hot, month: MONTH })],
  ['categories', 'commerce/stock:listCategories', at],
  ['products', 'commerce/stock:listProducts', list({ status: 'active' })],
  ['ordersOpen', 'commerce/purchasing:orders', list({ view: { kind: 'phase', phase: 'open' } })],
  ['ordersDue', 'commerce/purchasing:orders', list({ view: { kind: 'due', today: TODAY } })],
  ['requestsApproval', 'commerce/purchasing:requests', list({ view: { kind: 'approvalQueue' } })],
  ['requestsMine', 'commerce/purchasing:requests', list({ view: { kind: 'mine' } })],
  ['requestCounts', 'commerce/purchasing:myRequestCountsAt', at],
  ['receipts', 'commerce/purchasing:receipts', list()],
  ['holds', 'commerce/purchasing:holds', list({ status: 'open' })],
  ['order', 'commerce/purchasing:order', (seed) => ({ orderId: seed.orders[0] })],
  ['request', 'commerce/purchasing:request', (seed) => ({ requestId: seed.requests[1] })],
  ['receipt', 'commerce/purchasing:receipt', (seed) => ({ receiptId: seed.receipts[0] })],
  ['transfersOut', 'commerce/stockExpansion:listTransfers', list({ direction: 'origin' })],
  ['transfersIn', 'commerce/stockExpansion:listTransfers', list({ direction: 'destination', state: 'inTransit' })],
  ['expiryCounts', 'commerce/stockExpansion:branchExpiryCounts', at],
  ['expiryMonth', 'commerce/stockExpansion:branchExpiry', list({ window: 'month' })],
  ['expiryExpired', 'commerce/stockExpansion:branchExpiry', list({ window: 'expired' })],
  ['reservations', 'commerce/stockExpansion:branchReservations', list()],
  ['todaySummary', 'commerce/stockToday:summary', (seed) => ({ branchId: seed.hot, today: TODAY })],
  ['todayLowStock', 'commerce/stockToday:lowStock', at],
  ['requestsWaiting', 'commerce/stockToday:requestsWaiting', at],
];

/** Answers that depend on who reads all branches. */
const OWNER_ONLY = new Set(['valuationTotalsAll', 'valuationTransit']);

/** JSON with sorted keys, so two answers that say the same are the same text. */
const stable = (value: unknown): string => JSON.stringify(value, (_key, row: unknown) =>
  row && typeof row === 'object' && !Array.isArray(row)
    ? Object.fromEntries(Object.entries(row).sort(([a], [b]) => a.localeCompare(b))) : row) ?? 'undefined';

async function fingerprint(value: unknown) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(stable(value)));
  return Array.from(new Uint8Array(digest).slice(0, 8), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** How much a page holds, so a fingerprint that changes is easier to place. */
function size(value: unknown): number | undefined {
  if (Array.isArray(value)) return value.length;
  const pageRows = (value as { page?: unknown[] } | null)?.page;
  return Array.isArray(pageRows) ? pageRows.length : undefined;
}

describe('Stock page reads', () => {
  const t = convexTest(schema, modules);
  let seed: StockPageSeed;
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW });
    seed = await t.run((ctx) => seedStockPages(ctx));
  }, 60_000);
  afterAll(() => { vi.useRealTimers(); });

  const run = (handler: Handler, args: Record<string, unknown>, person: PagePerson) => t.run(async (ctx) => {
    const { db, stats } = countDb(ctx.db);
    const wrapped = { ...ctx, db, auth: { ...ctx.auth, getUserIdentity: async () => pageIdentity(person) } };
    try {
      return { answer: await handler._handler(wrapped, args), stats };
    } catch (error) {
      const data = (error as { data?: unknown }).data;
      return { answer: { refused: typeof data === 'object' && data ? (data as { code?: string }).code ?? data : String(data ?? (error as Error).message).slice(0, 80) }, stats };
    }
  });

  it('reads each page query inside its limit', { timeout: 120_000 }, async () => {
    const reads: Record<string, { documents: number; ranges: number; bytes: number }> = {};
    for (const [key, fn, args] of CALLS) {
      const handler = await handlerOf(fn);
      if (!handler) continue;
      const { answer, stats } = await run(handler, args(seed), OWNER_ONLY.has(key) ? 'owner' : 'full');
      expect((answer as { refused?: unknown } | null)?.refused, key).toBeUndefined();
      reads[key] = { documents: stats.documents, ranges: stats.ranges, bytes: stats.bytes };
    }
    if (OUT) {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(OUT, `${JSON.stringify(reads, null, 2)}\n`);
      return;
    }
    for (const [key, stats] of Object.entries(reads)) {
      expect(stats.documents, `${key} documents`).toBeLessThanOrEqual(LIMITS[key]?.[0] ?? 0);
      expect(stats.ranges, `${key} ranges`).toBeLessThanOrEqual(LIMITS[key]?.[1] ?? 0);
    }
  });

  it.skipIf(Boolean(OUT))('gives every role the same answers', { timeout: 120_000 }, async () => {
    const answers: Record<string, Record<string, string>> = {};
    for (const [key, fn, args] of CALLS) {
      const handler = await handlerOf(fn);
      if (!handler || SPLIT.has(key)) continue;
      answers[key] = {};
      for (const person of PAGE_PEOPLE) {
        let { answer } = await run(handler, args(seed), person);
        // The counts moved out of `access` into their own queries: together they must still say what it said.
        if (key === 'access') answer = await withCounts(answer, args(seed), person);
        const rows = size(answer);
        answers[key][person] = `${await fingerprint(answer)}${rows === undefined ? '' : ` ${rows} rows`}`;
      }
    }
    await expect(`${JSON.stringify(answers, null, 1)}\n`).toMatchFileSnapshot('./__snapshots__/stock-page-answers.json');
  });

  /** `access` as it answered before its counts had their own queries: zeros for someone who reads nothing. */
  async function withCounts(access: unknown, args: Record<string, unknown>, person: PagePerson) {
    const [recount, reports] = await Promise.all([handlerOf('commerce/stock:recountSummary'), handlerOf('commerce/stock:openReportCount')]);
    if (!recount || !reports || !access || typeof access !== 'object' || 'refused' in access) return access;
    const { read, lead } = access as { read: boolean; lead: boolean };
    return {
      ...access,
      recountCount: 0, lastVerifiedCountAt: null, openReportCount: 0,
      ...(read ? (await run(recount, args, person)).answer as object : {}),
      ...(read && lead ? { openReportCount: (await run(reports, args, person)).answer } : {}),
    };
  }
});

/** New queries that carry part of an older answer: they are checked through it. */
const SPLIT = new Set(['recountSummary', 'openReportCount', 'countApproval']);

/** The most each query may read, [documents, ranges]: a little above what it reads today. */
const LIMITS: Record<string, [number, number]> = {
  access: [6, 6],
  recountSummary: [112, 7],
  openReportCount: [111, 6],
  openHoldCount: [36, 6],
  balances: [90, 84],
  balancesSearch: [90, 87],
  balancesRecount: [91, 84],
  balancesLow: [54, 30],
  compareBranches: [11, 11],
  compareAll: [288, 299],
  compareLow: [330, 407],
  expiredLotsReview: [117, 65],
  itemsInOpenCount: [7, 7],
  listCounts: [11, 10],
  countReview: [63, 31],
  countApproval: [10, 10],
  countSession: [7, 9],
  activity: [31, 16],
  activityStaff: [57, 13],
  activityReason: [57, 30],
  activityItemType: [15, 16],
  reports: [57, 32],
  valuationOverview: [7, 7],
  valuationTotals: [131, 6],
  valuationTotalsAll: [235, 9],
  valuationTransit: [15, 8],
  valuationItems: [57, 32],
  valuationNeedsCost: [30, 23],
  margins: [176, 93],
  losses: [269, 171],
  used: [6, 8],
  categories: [110, 6],
  products: [57, 32],
  ordersOpen: [31, 6],
  ordersDue: [26, 6],
  requestsApproval: [17, 6],
  requestsMine: [30, 6],
  requestCounts: [17, 7],
  receipts: [31, 6],
  holds: [52, 63],
  order: [14, 10],
  request: [21, 18],
  receipt: [10, 9],
  transfersOut: [35, 10],
  transfersIn: [24, 10],
  expiryCounts: [217, 7],
  expiryMonth: [341, 70],
  expiryExpired: [64, 38],
  reservations: [68, 43],
  todaySummary: [88, 15],
  todayLowStock: [228, 115],
  requestsWaiting: [24, 7],
};
