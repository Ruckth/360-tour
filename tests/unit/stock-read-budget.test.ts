// @vitest-environment edge-runtime
/**
 * Fast synthetic Stock read-budget & 1x/2x invariance regression probe (convex-test).
 */
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { internal } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { reserveStock, resolveCommerceSettings, writeStockMovement } from '../../convex/commerce/model';
import { stockSearchFields } from '../../convex/commerce/private/stockCatalog';
import * as stockEndpoints from '../../convex/commerce/stock';
import * as stockLotEndpoints from '../../convex/commerce/stockLots';
import * as purchasingEndpoints from '../../convex/commerce/purchasing';
import * as shortcutEndpoints from '../../convex/commerce/purchasingShortcuts';
import * as expansionEndpoints from '../../convex/commerce/stockExpansion';
import * as todayEndpoints from '../../convex/commerce/stockToday';
import * as searchEndpoints from '../../convex/commerce/stockSearch';
import * as retailEndpoints from '../../convex/pos/retail';
import * as countEndpoints from '../../convex/commerce/stockCount';
import * as scanEndpoints from '../../convex/commerce/stockScan';
import { prepareCountPage } from '../../convex/commerce/private/stockCountPrepare';
import { postCountPage } from '../../convex/commerce/private/stockCountPosting';
import type { MutationCtx } from '../../convex/_generated/server';
import { PURCHASING_PAGE_SIZE } from '../../convex/commerce/purchasingTables';
import { READ_BUDGET_BYTES, READ_BUDGET_DOCUMENTS, READ_BUDGET_RANGES, readBudget } from '../../convex/lib/readBudget';
import schema from '../../convex/schema';
import { asTestOwner, seedTestBranch } from '../../convex/testing/staff.test-support';

const modules = import.meta.glob('/convex/**/*.ts');
const encoder = new TextEncoder();

// Scheduled pages and lot-expiry timers run only when a test drains them; the clock itself stays real.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); });

type RawHandler = { _handler: (ctx: unknown, args: unknown) => Promise<unknown> };

function countDb<T extends object>(db: T) {
  const stats = { ranges: 0, documents: 0, bytes: 0, writes: 0 };
  const record = (doc: unknown) => {
    if (doc !== null && doc !== undefined) {
      stats.documents++;
      stats.bytes += encoder.encode(JSON.stringify(doc)).length;
    }
    return doc;
  };
  const wrapQuery = (q: Record<string, unknown>): Record<string, unknown> =>
    new Proxy(q, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (typeof value !== 'function') return value;
        if (prop === 'withIndex' || prop === 'withSearchIndex' || prop === 'order' || prop === 'filter') {
          return (...args: unknown[]) => wrapQuery(value.apply(target, args) as Record<string, unknown>);
        }
        if (prop === 'first' || prop === 'unique') {
          return async (...args: unknown[]) => {
            stats.ranges++;
            return record(await value.apply(target, args));
          };
        }
        if (prop === 'take' || prop === 'collect') {
          return async (...args: unknown[]) => {
            stats.ranges++;
            const rows = (await value.apply(target, args)) as unknown[];
            for (const row of rows) record(row);
            return rows;
          };
        }
        if (prop === 'paginate') {
          return async (...args: unknown[]) => {
            stats.ranges++;
            const res = (await value.apply(target, args)) as { page: unknown[] };
            for (const row of res.page) record(row);
            return res;
          };
        }
        // Streams (filtered lists) read row by row.
        if (prop === Symbol.asyncIterator) {
          return () => {
            stats.ranges++;
            const rows = (value.call(target) as AsyncIterator<unknown>);
            return { next: async () => { const step = await rows.next(); if (!step.done) record(step.value); return step; } };
          };
        }
        return value.bind(target);
      },
    });
  const proxy = new Proxy(db, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      if (prop === 'get') {
        return async (...args: unknown[]) => {
          stats.ranges++;
          return record(await value.apply(target, args));
        };
      }
      if (prop === 'query') {
        return (...args: unknown[]) => wrapQuery(value.apply(target, args) as Record<string, unknown>);
      }
      if (prop === 'insert' || prop === 'patch' || prop === 'replace' || prop === 'delete') {
        return async (...args: unknown[]) => {
          stats.writes++;
          return await value.apply(target, args);
        };
      }
      return value.bind(target);
    },
  });
  return { db: proxy, stats };
}

/** Runs an endpoint as `identity` and counts its reads and writes. The read budget throws once passed, so a call that returns stayed inside it. */
function measure(t: ReturnType<typeof convexTest>, handler: unknown, args: Record<string, unknown>, identity: object) {
  return t.run(async (ctx) => {
    const { db, stats } = countDb(ctx.db);
    const wrapped = { ...ctx, db, auth: { ...ctx.auth, getUserIdentity: async () => identity } };
    const result = await (handler as RawHandler)._handler(wrapped, args);
    return { result, db: stats };
  });
}

describe('stock read/write budgets & 1x->2x invariance (synthetic)', () => {
  it('stays within pilot read/write budgets and <=10% read growth when history doubles', { timeout: 60_000 }, async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    const setup = await t.run(async (ctx) => {
      const hotBranchId = await seedTestBranch(ctx, 'koh-samui');
      const coldBranchId = await seedTestBranch(ctx, 'phuket');
      const allBranchIds: Id<'branches'>[] = [hotBranchId, coldBranchId];
      for (let i = 0; i < 18; i++) {
        const extra = await ctx.db.insert('branches', {
          key: `extra-${i}`,
          name: `Extra Branch ${i}`,
          slug: `extra-${i}`,
          issuer: { legalName: 'Test Co', taxId: '0105559999999', branchCode: String(i + 3).padStart(5, '0'), address: 'Local' },
          state: 'active',
          stateChangedAt: now,
          stateChangedByEmail: 'owner@example.com',
          revision: 1,
          createdAt: now,
          updatedAt: now,
        });
        allBranchIds.push(extra);
      }
      const roles = { requester: true, approver: true, buyer: true, receiver: true, lead: true };
      const grantId = await ctx.db.insert('staffGrants', {
        email: 'buyer20@example.com',
        role: 'manager',
        branchIds: allBranchIds,
        tokenIdentifier: 'test|buyer20',
        revision: 1,
        createdAt: now,
        updatedAt: now,
        updatedByEmail: 'owner@example.com',
      });
      await ctx.db.insert('stockGrants', {
        branchId: hotBranchId,
        staffGrantId: grantId,
        roles,
        revision: 1,
        changedBy: 'owner',
        changedAt: now,
      });
      await ctx.db.insert('stockBranchPolicies', {
        branchId: hotBranchId,
        directOrder: true,
        directReceipt: true,
        revision: 1,
        changedBy: 'owner',
        changedAt: now,
      });
      const settings = resolveCommerceSettings(null);
      await ctx.db.insert('commerceSettings', {
        key: 'default',
        ...settings,
        paymentsMode: 'attempts',
        saleSwitches: { ...settings.saleSwitches, products: 'everyone' },
      });
      const supplierId = await ctx.db.insert('suppliers', {
        name: 'Coastal Supply',
        nameKey: 'coastal supply',
        status: 'active',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      });
      const categoryId = await ctx.db.insert('productCategories', { name: 'Retail', sort: 0 });
      const variantIds: Id<'productVariants'>[] = [];
      for (let i = 0; i < 60; i++) {
        const name = i === 0 ? 'Apex Hot Sunscreen' : i === 1 ? 'New Unstocked Serum' : `Item ${i}`;
        const sku = i === 0 ? 'HOT-SKU-0001' : i === 1 ? 'NEW-NOBAL-0002' : `SKU-${i}`;
        const productId = await ctx.db.insert('products', {
          categoryId,
          name,
          status: 'active',
          vatProfile: 'standard',
          options: [],
          minPrice: 25000,
          maxPrice: 25000,
          variantCount: 1,
          sort: i,
          revision: 1,
        });
        const label = '50ml';
        const barcode = i === 0 ? '8850000000017' : undefined;
        const search = stockSearchFields({ name, status: 'active' }, { label, sku, barcode });
        const variantId = await ctx.db.insert('productVariants', {
          productId,
          optionValueIds: [],
          label,
          sku,
          barcode,
          price: 25000,
          status: 'active',
          revision: 1,
          ...search,
        });
        variantIds.push(variantId);
        if (i !== 1) {
          await ctx.db.insert('stockLevels', {
            branchId: hotBranchId,
            productId,
            variantId,
            onHand: 500,
            revision: 1,
            needsRecount: i >= 2 && i < 30,
          });
        }
      }
      // A 600-line whole-branch round (blind off, so the sheet carries every field) beside 30 older rounds.
      const roundFields = {
        branchId: hotBranchId, scope: { kind: 'branch' as const }, blind: false, salesMode: 'keep' as const, recountUnits: 4,
        createdBy: 'test|buyer20', createdByLabel: 'buyer20@example.com', lastActivityAt: now,
        totals: { lines: 600, counted: 300, changed: 100, overRule: 20 }, postedLines: 0, skippedLines: 0, revision: 1,
      };
      for (let i = 0; i < 30; i++) {
        await ctx.db.insert('stockCountSessions', { ...roundFields, state: 'cancelled', open: false, startedAt: now - 1000 - i, cancelReason: 'Old' });
      }
      const countSessionId = await ctx.db.insert('stockCountSessions', { ...roundFields, state: 'counting', open: true, startedAt: now });
      await ctx.db.insert('stockCountOpenRounds', { branchId: hotBranchId, sessionId: countSessionId, scopeKind: 'branch', acceptsNewStock: true, salesMode: 'keep' });
      for (let i = 0; i < 600; i++) {
        const counted = i % 2 === 0;
        await ctx.db.insert('stockCountLines', {
          sessionId: countSessionId, branchId: hotBranchId, variantId: variantIds[i % 60], label: `Item ${i} · 50ml`, sku: `SKU-${i}`,
          status: counted ? 'counted' : 'pending', snapshotOnHand: 500,
          ...(counted ? { countedQty: 499, countedAt: now, systemAtCount: 500, diff: -1 } : {}),
          changed: counted, overRule: false, recountRound: 0, revision: counted ? 1 : 0,
        });
      }
      // A sent 600-line round for the review probes (not the branch's open round): 300 changed lines, 200 saves by the
      // lead reading it, and 200 sales of its items since it started.
      const reviewSessionId = await ctx.db.insert('stockCountSessions', {
        ...roundFields, state: 'review', open: false, startedAt: now - 1000, submittedAt: now, totals: { lines: 600, counted: 300, changed: 300, overRule: 0 },
      });
      for (let i = 0; i < 600; i++) {
        const counted = i % 2 === 0;
        const lineId = await ctx.db.insert('stockCountLines', {
          sessionId: reviewSessionId, branchId: hotBranchId, variantId: variantIds[i % 60], label: `Item ${i} · 50ml`, sku: `SKU-${i}`,
          status: counted ? 'counted' : 'pending', snapshotOnHand: 500,
          ...(counted ? { countedQty: 499, countedAt: now - 500, countedByLabel: 'buyer20@example.com', systemAtCount: 500, diff: -1 } : {}),
          changed: counted, overRule: false, recountRound: 0, revision: counted ? 1 : 0,
        });
        if (counted && i < 400) {
          await ctx.db.insert('stockCountEntries', {
            sessionId: reviewSessionId, lineId, variantId: variantIds[i % 60], actor: 'test|buyer20', actorLabel: 'buyer20@example.com', quantity: 499, mode: 'replace',
            clientKey: `k${i}`, fingerprint: `f${i}`, countedQty: 499, lineRevision: 1, recountRound: 0, at: now - 500,
          });
        }
      }
      for (let i = 0; i < 200; i++) {
        await ctx.db.insert('stockMovements', {
          branchId: hotBranchId, variantId: variantIds[(i % 58) + 2], delta: -1, before: 500, after: 499, kind: 'sale',
          sourceKey: `sale:review:${i}`, actor: 'test|buyer20', actorLabel: 'buyer20@example.com', createdAt: now - 900 + i,
        });
      }
      return { hotBranchId, coldBranchId, supplierId, variantIds, unstockedProductId: (await ctx.db.get(variantIds[1]))!.productId, hotProductId: (await ctx.db.get(variantIds[0]))!.productId, countSessionId, reviewSessionId };
    });

    const hotVariantId = setup.variantIds[0];
    const fiftyVariants = [hotVariantId, ...setup.variantIds.slice(2, 51)];

    const addHistory = async (batchTag: string, orders: number, movements: number) => {
      await t.run(async (ctx) => {
        for (let i = 0; i < orders; i++) {
          const isOpen = i < 30;
          const orderId = await ctx.db.insert('purchaseOrders', {
            branchId: setup.hotBranchId,
            reference: `PO-${batchTag}-${i}`,
            referenceCode: `PO-${batchTag}-${i}`.slice(-5),
            status: isOpen ? 'ordered' : 'received',
            phase: isOpen ? 'open' : 'closed',
            supplierId: setup.supplierId,
            supplier: { name: 'Coastal Supply' },
            issuedRevision: 1,
            revision: 2,
            lineCount: 2,
            openLineCount: isOpen ? 2 : 0,
            orderedUnits: 20,
            acceptedUnits: isOpen ? 0 : 20,
            dueUnits: isOpen ? 20 : 0,
            totalCost: 100000,
            createdByKey: 'test|buyer20',
            createdByLabel: 'buyer20@example.com',
            issuedAt: now + i,
            createdAt: now + i,
            updatedAt: now + i,
          });
          for (const [sort, variantId] of [hotVariantId, setup.variantIds[(i % 50) + 2]].entries()) {
            await ctx.db.insert('purchaseOrderLines', {
              orderId,
              branchId: setup.hotBranchId,
              variantId,
              item: { productName: 'Apex Hot Sunscreen', variantLabel: '50ml', sku: 'HOT-SKU-0001' },
              ordered: 10,
              cancelled: 0,
              accepted: isOpen ? 0 : 10,
              rejected: 0,
              acceptedValue: isOpen ? 0 : 50_000,
              corrected: 0,
              returned: 0,
              unitCost: 5000,
              open: isOpen,
              sort,
            });
          }
        }
        for (let i = 0; i < 40; i++) {
          const orderId = await ctx.db.insert('purchaseOrders', {
            branchId: setup.hotBranchId, reference: `PO-D-${batchTag}-${i}`, referenceCode: `D${batchTag}${i}`,
            status: i % 2 ? 'awaiting_approval' : 'draft', phase: 'draft', supplierId: setup.supplierId, supplier: { name: 'Coastal Supply' },
            issuedRevision: 0, revision: 1, lineCount: 1, openLineCount: 0, orderedUnits: 10, acceptedUnits: 0, dueUnits: 0, totalCost: 50_000,
            createdByKey: 'test|buyer20', createdByLabel: 'buyer20@example.com', createdAt: now + i, updatedAt: now + i,
          });
          await ctx.db.insert('purchaseOrderLines', {
            orderId, branchId: setup.hotBranchId, variantId: hotVariantId,
            item: { productName: 'Apex Hot Sunscreen', variantLabel: '50ml', sku: 'HOT-SKU-0001' },
            ordered: 10, cancelled: 0, accepted: 0, rejected: 0, acceptedValue: 0, corrected: 0, returned: 0, unitCost: 5000, open: false, sort: 0,
          });
        }
        for (let i = 0; i < movements; i++) {
          await ctx.db.insert('stockMovements', {
            branchId: setup.hotBranchId,
            variantId: i % 2 === 0 ? hotVariantId : setup.variantIds[(i % 50) + 2],
            delta: 1,
            before: i,
            after: i + 1,
            kind: i < 30 ? 'write_off' : 'purchase_receipt',
            sourceKey: `hist:${batchTag}:${i}`,
            actor: 'test|buyer20',
            actorLabel: 'buyer20@example.com',
            itemLabel: 'Apex Hot Sunscreen · 50ml',
            sku: 'HOT-SKU-0001',
            createdAt: now + i,
          });
        }
      });
    };

    const probe = (ctx: Parameters<Parameters<typeof t.run>[0]>[0]) => {
      const identity = {
        issuer: 'test',
        subject: 'buyer20',
        tokenIdentifier: 'test|buyer20',
        email: 'buyer20@example.com',
        emailVerified: true,
      };
      return async (handler: RawHandler, args: Record<string, unknown>) => {
        const { db, stats } = countDb(ctx.db);
        const wrapped = { ...ctx, db, auth: { ...ctx.auth, getUserIdentity: async () => identity } };
        await handler._handler(wrapped, args);
        const budget = readBudget(wrapped);
        return { db: stats, budget: { documents: budget.documents, ranges: budget.ranges, bytes: budget.bytes } };
      };
    };

    const measureLists = async () =>
      t.run(async (ctx) => {
        const runProbe = probe(ctx);
        const page = { numItems: 25, cursor: null };
        return {
          balances_default: await runProbe(stockEndpoints.listBalances as unknown as RawHandler, { branchId: setup.hotBranchId, paginationOpts: page }),
          balances_recount: await runProbe(stockEndpoints.listBalances as unknown as RawHandler, { branchId: setup.hotBranchId, recountOnly: true, paginationOpts: page }),
          // What the Balances page sends: each row with its reorder point.
          balances_page: await runProbe(stockEndpoints.listBalances as unknown as RawHandler, { branchId: setup.hotBranchId, includeReorderPoint: true, paginationOpts: page }),
          balances_page_recount: await runProbe(stockEndpoints.listBalances as unknown as RawHandler, { branchId: setup.hotBranchId, recountOnly: true, includeReorderPoint: true, paginationOpts: page }),
          balances_low: await runProbe(stockEndpoints.listBalances as unknown as RawHandler, { branchId: setup.hotBranchId, lowOnly: true, includeReorderPoint: true, paginationOpts: page }),
          balances_last_movements: await runProbe(stockEndpoints.listActivity as unknown as RawHandler, { branchId: setup.hotBranchId, variantId: hotVariantId, paginationOpts: { numItems: 5, cursor: null } }),
          count_items_held: await runProbe(countEndpoints.itemsInOpenCount as unknown as RawHandler, { branchId: setup.hotBranchId, variantIds: fiftyVariants }),
          // A scan: by barcode, by SKU, and a code nothing has.
          scan_barcode: await runProbe(scanEndpoints.find as unknown as RawHandler, { branchId: setup.hotBranchId, code: '8850000000017' }),
          scan_sku: await runProbe(scanEndpoints.find as unknown as RawHandler, { branchId: setup.hotBranchId, code: 'HOT-SKU-0001' }),
          scan_unknown: await runProbe(scanEndpoints.find as unknown as RawHandler, { branchId: setup.hotBranchId, code: '8859999999999' }),
          scan_item: await runProbe(scanEndpoints.barcodeOf as unknown as RawHandler, { branchId: setup.hotBranchId, variantId: hotVariantId }),
          count_find: await runProbe(countEndpoints.findCountItem as unknown as RawHandler, { branchId: setup.hotBranchId, sessionId: setup.countSessionId, code: '8850000000017' }),
          balances_barcode: await runProbe(stockEndpoints.listBalances as unknown as RawHandler, { branchId: setup.hotBranchId, search: '8850000000017', includeReorderPoint: true, paginationOpts: page }),
          products_barcode: await runProbe(stockEndpoints.listProducts as unknown as RawHandler, { branchId: setup.hotBranchId, search: '8850000000017', paginationOpts: page }),
          activity_hot: await runProbe(stockEndpoints.listActivity as unknown as RawHandler, { branchId: setup.hotBranchId, variantId: hotVariantId, paginationOpts: page }),
          activity_rare: await runProbe(stockEndpoints.listActivity as unknown as RawHandler, { branchId: setup.hotBranchId, kind: 'write_off', paginationOpts: page }),
          activity_staff: await runProbe(stockEndpoints.listActivity as unknown as RawHandler, { branchId: setup.hotBranchId, actor: 'nobody', paginationOpts: page }),
          activity_item_reason: await runProbe(stockEndpoints.listActivity as unknown as RawHandler, { branchId: setup.hotBranchId, variantId: hotVariantId, kind: 'write_off', reasonCode: 'damaged', paginationOpts: page }),
          archive_impact: await runProbe(stockEndpoints.productArchiveImpact as unknown as RawHandler, { branchId: setup.hotBranchId, productId: setup.unstockedProductId }),
          archive_waiting: await runProbe(stockEndpoints.productArchiveWaiting as unknown as RawHandler, { branchId: setup.hotBranchId, productId: setup.unstockedProductId }),
          archive_unissued: await runProbe(stockEndpoints.productArchiveUnissued as unknown as RawHandler, { branchId: setup.hotBranchId, productId: setup.unstockedProductId }),
          // The same checks for a product with stock at the branch, hundreds of orders and a pile of unsent drafts.
          archive_impact_heavy: await runProbe(stockEndpoints.productArchiveImpact as unknown as RawHandler, { branchId: setup.hotBranchId, productId: setup.hotProductId }),
          archive_waiting_heavy: await runProbe(stockEndpoints.productArchiveWaiting as unknown as RawHandler, { branchId: setup.hotBranchId, productId: setup.hotProductId }),
          archive_unissued_heavy: await runProbe(stockEndpoints.productArchiveUnissued as unknown as RawHandler, { branchId: setup.hotBranchId, productId: setup.hotProductId }),
          orders_open: await runProbe(purchasingEndpoints.orders as unknown as RawHandler, { branchId: setup.hotBranchId, view: { kind: 'phase', phase: 'open' }, paginationOpts: page }),
          orders_on_order: await runProbe(purchasingEndpoints.orders as unknown as RawHandler, { branchId: setup.hotBranchId, view: { kind: 'item', variantId: hotVariantId, openOnly: true }, paginationOpts: page }),
          count_lines: await runProbe(countEndpoints.countLines as unknown as RawHandler, { branchId: setup.hotBranchId, sessionId: setup.countSessionId, paginationOpts: page }),
          count_lines_counted: await runProbe(countEndpoints.countLines as unknown as RawHandler, { branchId: setup.hotBranchId, sessionId: setup.countSessionId, status: 'counted', paginationOpts: page }),
          count_session: await runProbe(countEndpoints.countSession as unknown as RawHandler, { branchId: setup.hotBranchId, sessionId: setup.countSessionId }),
          count_item_lines: await runProbe(countEndpoints.countItemLines as unknown as RawHandler, { branchId: setup.hotBranchId, sessionId: setup.countSessionId, variantId: hotVariantId }),
          count_start_options: await runProbe(countEndpoints.countStartOptions as unknown as RawHandler, { branchId: setup.hotBranchId }),
          count_list: await runProbe(countEndpoints.listCounts as unknown as RawHandler, { branchId: setup.hotBranchId, paginationOpts: page }),
          count_review: await runProbe(countEndpoints.countReview as unknown as RawHandler, { branchId: setup.hotBranchId, sessionId: setup.reviewSessionId }),
          count_review_lines: await runProbe(countEndpoints.countReviewLines as unknown as RawHandler, { branchId: setup.hotBranchId, sessionId: setup.reviewSessionId, paginationOpts: page }),
          count_sales_window: await runProbe(countEndpoints.countSalesWindow as unknown as RawHandler, { branchId: setup.hotBranchId, sessionId: setup.reviewSessionId, paginationOpts: page }),
          count_lines_mine: await runProbe(countEndpoints.countLines as unknown as RawHandler, { branchId: setup.hotBranchId, sessionId: setup.reviewSessionId, mine: true, paginationOpts: page }),
          count_posted_changes: await runProbe(countEndpoints.countPostedChanges as unknown as RawHandler, { branchId: setup.hotBranchId, sessionId: setup.reviewSessionId, paginationOpts: page }),
          count_posting_notes: await runProbe(countEndpoints.countPostingNotes as unknown as RawHandler, { branchId: setup.hotBranchId, sessionId: setup.reviewSessionId, paginationOpts: page }),
          today_summary: await runProbe(todayEndpoints.summary as unknown as RawHandler, { branchId: setup.hotBranchId, today: new Date(now).toISOString().slice(0, 10) }),
          retail_browse: await runProbe(retailEndpoints.browse as unknown as RawHandler, { branchId: setup.hotBranchId, search: '', paginationOpts: { numItems: 24, cursor: null } }),
        };
      });

    // The most reads the draft check makes: as many unsent drafts as it takes, none with the product, so it reads them all.
    const atCap = await t.run(async (ctx) => {
      const drafts: Id<'purchaseOrders'>[] = [];
      for (let i = 0; i < 12; i++) {
        drafts.push(await ctx.db.insert('purchaseOrders', {
          branchId: setup.hotBranchId, reference: `PO-CAP-${i}`, referenceCode: `CAP${i}`, status: 'draft', phase: 'draft',
          supplierId: setup.supplierId, supplier: { name: 'Coastal Supply' }, issuedRevision: 0, revision: 1, lineCount: 0, openLineCount: 0,
          orderedUnits: 0, acceptedUnits: 0, dueUnits: 0, totalCost: 0, createdByKey: 'test|buyer20', createdByLabel: 'buyer20@example.com',
          createdAt: now + i, updatedAt: now + i,
        }));
      }
      const read = await probe(ctx)(stockEndpoints.productArchiveUnissued as unknown as RawHandler, { branchId: setup.hotBranchId, productId: setup.unstockedProductId });
      for (const orderId of drafts) await ctx.db.delete(orderId);
      return read;
    });
    expect(atCap.db.ranges, 'archive_unissued at cap ranges').toBeGreaterThan(50);
    expect(atCap.db.ranges, 'archive_unissued at cap ranges').toBeLessThanOrEqual(60);
    expect(atCap.db.documents, 'archive_unissued at cap docs').toBeLessThanOrEqual(150);

    await addHistory('1x', 100, 500);
    const m1x = await measureLists();
    await addHistory('2x', 100, 500);
    const m2x = await measureLists();

    for (const [name, s1] of Object.entries(m1x)) {
      const s2 = m2x[name as keyof typeof m2x];
      // A page of 25 items with their reorder points reads one more range an item; a check of 50 items, one an item.
      const ranges = name.startsWith('balances_page') || name === 'balances_low' || name === 'count_items_held' ? 90 : 60;
      expect(s1.db.documents, `${name} 1x docs`).toBeLessThanOrEqual(150);
      expect(s1.db.ranges, `${name} 1x ranges`).toBeLessThanOrEqual(ranges);
      expect(s1.db.bytes, `${name} 1x bytes`).toBeLessThanOrEqual(256 * 1024);
      expect(s2.db.documents, `${name} 2x docs`).toBeLessThanOrEqual(150);
      expect(s2.db.ranges, `${name} 2x ranges`).toBeLessThanOrEqual(ranges);
      expect(s2.db.bytes, `${name} 2x bytes`).toBeLessThanOrEqual(256 * 1024);
      if (s1.db.documents > 0) {
        expect((s2.db.documents - s1.db.documents) / s1.db.documents, `${name} 1x->2x doc growth`).toBeLessThanOrEqual(0.1);
      }
      if (s1.db.ranges > 0) {
        expect((s2.db.ranges - s1.db.ranges) / s1.db.ranges, `${name} 1x->2x range growth`).toBeLessThanOrEqual(0.1);
      }
    }

    const identity = { issuer: 'test', subject: 'buyer20', tokenIdentifier: 'test|buyer20', email: 'buyer20@example.com', emailVerified: true };
    const setRoundOpen = (open: boolean) => t.run(async (ctx) => {
      await ctx.db.patch(setup.countSessionId, { open });
      const marker = await ctx.db.query('stockCountOpenRounds').withIndex('by_sessionId', q => q.eq('sessionId', setup.countSessionId)).unique();
      if (!open && marker) await ctx.db.delete(marker._id);
      if (open && !marker) {
        await ctx.db.insert('stockCountOpenRounds', { branchId: setup.hotBranchId, sessionId: setup.countSessionId, scopeKind: 'branch', acceptsNewStock: true, salesMode: 'keep' });
      }
    });

    // 50 untracked lines of items the hot branch already stocks.
    const untrackedReceipt = (tag: string) => t.run(async (ctx) => {
      const orderId = await ctx.db.insert('purchaseOrders', {
        branchId: setup.hotBranchId, reference: `PO-50-${tag}`, referenceCode: tag.slice(-5), status: 'ordered', phase: 'open',
        supplierId: setup.supplierId, supplier: { name: 'Coastal Supply' }, issuedRevision: 1, revision: 2, lineCount: 50, openLineCount: 50,
        orderedUnits: 250, acceptedUnits: 0, dueUnits: 250, totalCost: 1_250_000, createdByKey: 'test|buyer20', createdByLabel: 'buyer20@example.com',
        issuedAt: now, createdAt: now, updatedAt: now,
      });
      const lines: { orderLineId: Id<'purchaseOrderLines'>; accepted: number }[] = [];
      for (const [sort, variantId] of fiftyVariants.entries()) {
        const orderLineId = await ctx.db.insert('purchaseOrderLines', {
          orderId, branchId: setup.hotBranchId, variantId, item: { productName: 'Item', variantLabel: '50ml' },
          ordered: 5, cancelled: 0, accepted: 0, rejected: 0, acceptedValue: 0, corrected: 0, returned: 0, unitCost: 5000, open: true, sort,
        });
        const incoming = await ctx.db.query('stockIncoming').withIndex('by_branch_variant', q => q.eq('branchId', setup.hotBranchId).eq('variantId', variantId)).unique();
        if (incoming) await ctx.db.patch(incoming._id, { quantity: incoming.quantity + 5 });
        else await ctx.db.insert('stockIncoming', { branchId: setup.hotBranchId, variantId, quantity: 5 });
        lines.push({ orderLineId, accepted: 5 });
      }
      const { db, stats } = countDb(ctx.db);
      const wrapped = { ...ctx, db, auth: { ...ctx.auth, getUserIdentity: async () => identity } };
      await (purchasingEndpoints.receivePurchaseOrder as unknown as RawHandler)._handler(wrapped, {
        orderId, expectedIssuedRevision: 1, operationKey: `synthetic-50-line-receipt-${tag}`, lines,
      });
      return stats;
    });

    // 50 tracked lines of new items, one new lot each.
    const trackedReceipt = (tag: string) => t.run(async (ctx) => {
      const orderId = await ctx.db.insert('purchaseOrders', {
        branchId: setup.hotBranchId, reference: `PO-50-TRACKED-${tag}`, referenceCode: tag.slice(-5), status: 'ordered', phase: 'open', supplierId: setup.supplierId,
        supplier: { name: 'Coastal Supply' }, issuedRevision: 1, revision: 2, lineCount: 50, openLineCount: 50, orderedUnits: 250,
        acceptedUnits: 0, dueUnits: 250, totalCost: 1_250_000, createdByKey: 'test|buyer20', createdByLabel: 'buyer20@example.com',
        issuedAt: now, createdAt: now, updatedAt: now,
      });
      const lines: { orderLineId: Id<'purchaseOrderLines'>; accepted: number; lotReceipt: { code: string; expiresAt: number } }[] = [];
      const categoryId = (await ctx.db.query('productCategories').first())!._id;
      for (let sort = 0; sort < 50; sort++) {
        // Fresh tracked items: tracking an item that already has untracked On hand needs a lot count first.
        const productId = await ctx.db.insert('products', {
          categoryId, name: `Tracked ${tag} ${sort}`, status: 'active', vatProfile: 'standard', options: [], minPrice: 100, maxPrice: 100, variantCount: 1, sort, revision: 1,
        });
        const variantId = await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: '50ml', price: 100, status: 'active', revision: 1 });
        await ctx.db.insert('stockTracking', { variantId, enabledBy: 'owner', enabledAt: now });
        const orderLineId = await ctx.db.insert('purchaseOrderLines', {
          orderId, branchId: setup.hotBranchId, variantId, item: { productName: 'Item', variantLabel: '50ml' },
          ordered: 5, cancelled: 0, accepted: 0, rejected: 0, acceptedValue: 0, corrected: 0, returned: 0, unitCost: 5000, open: true, sort,
        });
        await ctx.db.insert('stockIncoming', { branchId: setup.hotBranchId, variantId, quantity: 5 });
        lines.push({ orderLineId, accepted: 5, lotReceipt: { code: `LOT-${sort}`, expiresAt: now + 90 * 86_400_000 } });
      }
      const { db, stats } = countDb(ctx.db);
      const wrapped = { ...ctx, db, auth: { ...ctx.auth, getUserIdentity: async () => identity } };
      await (purchasingEndpoints.receivePurchaseOrder as unknown as RawHandler)._handler(wrapped, {
        orderId, expectedIssuedRevision: 1, operationKey: `synthetic-50-tracked-receipt-${tag}`, lines,
      });
      const lots = await ctx.db.query('stockLotMovements').collect();
      const countLines = await ctx.db.query('stockCountLines').withIndex('by_sessionId_and_status', q => q.eq('sessionId', setup.countSessionId).eq('status', 'pending')).collect();
      return { ...stats, lotMovements: lots.length, pendingCountLines: countLines.length };
    });

    // The receipt gates are measured first with no count round open at the branch, then with one.
    await setRoundOpen(false);
    const receiptStats = await untrackedReceipt('BUDGET');
    const trackedStats = await trackedReceipt('A');
    await setRoundOpen(true);
    const duringCount = await untrackedReceipt('COUNT');
    const trackedDuringCount = await trackedReceipt('B');

    // Full 50-line receipt budget proof (<= 350 docs read, <= 275 ranges, <= 350 writes). Each line that adds stock
    // checks for an open count round at the branch (1 range, no document when none is open), hence 225 + 50 ranges.
    expect(receiptStats.documents, '50-line receipt docs read').toBeLessThanOrEqual(350);
    expect(receiptStats.ranges, '50-line receipt ranges').toBeLessThanOrEqual(275);
    expect(receiptStats.writes, '50-line receipt writes').toBeLessThanOrEqual(350);

    // 50 tracked lines, one new lot each, with tracking on and every lot recorded. Each lot entry adds a bounded core cost
    // (tracking/lot reads, lot, lot balance and lot movement writes); PURCHASING_MAX_RECEIPT_LOTS caps entries at 100.
    // Documented bound: the untracked gate (350 docs, 275 ranges, 350 writes) plus 5 ranges and 3 writes per lot entry,
    // rounded: <= 350 docs read, <= 550 ranges, <= 500 writes.
    expect(trackedStats.lotMovements, 'every tracked line keeps its lot evidence').toBeGreaterThanOrEqual(50);
    expect(trackedStats.documents, '50-line tracked receipt docs read').toBeLessThanOrEqual(350);
    expect(trackedStats.ranges, '50-line tracked receipt ranges').toBeLessThanOrEqual(550);
    expect(trackedStats.writes, '50-line tracked receipt writes').toBeLessThanOrEqual(500);

    // While a whole-branch count is open, each line also reads the branch's open-round marker (never the round document,
    // which counters write) and looks up its count line (+1 range, +2 docs). Items the round already lists write nothing
    // more. Bound: <= 450 docs, <= 325 ranges, <= 350 writes. Measured: 308 docs, 312 ranges, 309 writes.
    expect(duringCount.documents, '50-line receipt during a count docs read').toBeLessThanOrEqual(450);
    expect(duringCount.ranges, '50-line receipt during a count ranges').toBeLessThanOrEqual(325);
    expect(duringCount.writes, '50-line receipt during a count writes').toBeLessThanOrEqual(350);

    // Worst case: every line is a new lot of a new item, so each one also reads the marker, its lot movement, its lot's
    // line, the item's found lots and the lot balance, and adds a pending count line; the round is never written
    // (+5 ranges, +4 docs, +1 write per line). Bound: the tracked gate plus that: <= 550 docs, <= 800 ranges, <= 550 writes.
    // Measured: 458 docs, 762 ranges, 509 writes.
    expect(trackedDuringCount.pendingCountLines, 'every new lot joins the open whole-branch round').toBe(trackedStats.pendingCountLines + 50);
    expect(trackedDuringCount.documents, '50-line tracked receipt during a count docs read').toBeLessThanOrEqual(550);
    expect(trackedDuringCount.ranges, '50-line tracked receipt during a count ranges').toBeLessThanOrEqual(800);
    expect(trackedDuringCount.writes, '50-line tracked receipt during a count writes').toBeLessThanOrEqual(550);

    // One scheduled prepare run: at most 100 source rows and about 100 lines (one item's lots can carry it past).
    // Documented bound per run: <= 800 docs, <= 600 ranges, <= 210 writes, well inside the invocation read budget
    // (2,000 ranges, 16,000 docs). Measured: 100 untracked lines in 502 ranges, 501 docs, 101 writes.
    const prepareStats = await t.run(async (ctx) => {
      const categoryId = (await ctx.db.query('productCategories').first())!._id;
      const fields = {
        branchId: setup.hotBranchId, blind: true, salesMode: 'keep' as const, state: 'preparing' as const, open: false, recountUnits: 4,
        createdBy: 'test|buyer20', createdByLabel: 'buyer20@example.com', startedAt: now, lastActivityAt: now,
        totals: { lines: 0, counted: 0, changed: 0, overRule: 0 }, postedLines: 0, skippedLines: 0, revision: 0,
      };
      const rounds = {
        branch: await ctx.db.insert('stockCountSessions', { ...fields, scope: { kind: 'branch' } }),
        category: await ctx.db.insert('stockCountSessions', { ...fields, scope: { kind: 'category', categoryId } }),
      };
      const runs: Record<string, { documents: number; ranges: number; writes: number; lines: number; budgetRanges: number }> = {};
      for (const [name, sessionId] of Object.entries(rounds)) {
        for (let run = 0; run < 3; run++) {
          const before = (await ctx.db.get(sessionId))!;
          if (before.state !== 'preparing') break;
          const { db, stats } = countDb(ctx.db);
          const wrapped = { ...ctx, db } as unknown as MutationCtx;
          await prepareCountPage(wrapped, sessionId, before.prepareCursor ?? '');
          const after = (await ctx.db.get(sessionId))!;
          expect(after.prepareError, `${name} run ${run} failed`).toBeUndefined();
          runs[`${name}_${run}`] = { ...stats, lines: after.totals.lines - before.totals.lines, budgetRanges: readBudget(wrapped).ranges };
        }
        // The scheduled follow-up runs find the round closed and do nothing.
        await ctx.db.patch(sessionId, { state: 'cancelled' });
      }
      return runs;
    });
    expect(Object.keys(prepareStats).length).toBeGreaterThanOrEqual(4);
    for (const [name, run] of Object.entries(prepareStats)) {
      expect(run.lines, `${name} lines`).toBeLessThanOrEqual(200);
      expect(run.documents, `${name} docs read`).toBeLessThanOrEqual(800);
      expect(run.ranges, `${name} ranges`).toBeLessThanOrEqual(600);
      expect(run.writes, `${name} writes`).toBeLessThanOrEqual(210);
    }

    // One scheduled posting page of a 600-line approved round: 50 lines, every other one a count movement of -1, items
    // in Needs recount cleared on their last line. Documented bound per page of plain lines: <= 600 ranges, <= 500 docs,
    // <= 200 writes (measured: 357 ranges, 246 docs, 111 writes). Items with many lots, holds or bins read more per line,
    // so a page stops early past 8,000 docs or 1,000 ranges and runs again from the same cursor, staying inside the
    // invocation budget (2,000 ranges, 16,000 docs).
    const postStats = await t.run(async (ctx) => {
      const sessionId = await ctx.db.insert('stockCountSessions', {
        branchId: setup.hotBranchId, scope: { kind: 'branch' }, blind: false, salesMode: 'keep', state: 'posting', open: false, recountUnits: 4,
        createdBy: 'test|buyer20', createdByLabel: 'buyer20@example.com', startedAt: now, lastActivityAt: now, submittedAt: now,
        approvedBy: 'test|buyer20', approvedByLabel: 'buyer20@example.com', approvedAt: now, postCursor: '',
        totals: { lines: 600, counted: 600, changed: 300, overRule: 0 }, postedLines: 0, skippedLines: 0, revision: 2,
      });
      for (let i = 0; i < 600; i++) {
        const changed = i % 2 === 0;
        await ctx.db.insert('stockCountLines', {
          sessionId, branchId: setup.hotBranchId, variantId: setup.variantIds[(i % 58) + 2], label: `Item ${i} · 50ml`, sku: `SKU-${i}`,
          status: 'counted', snapshotOnHand: 500, countedQty: changed ? 499 : 500, countedAt: now, systemAtCount: 500,
          diff: changed ? -1 : 0, changed, overRule: false, recountRound: 0, revision: 1, ...(changed ? { reasonCode: 'entry_error' } : {}),
        });
      }
      const { db, stats } = countDb(ctx.db);
      const wrapped = { ...ctx, db } as unknown as MutationCtx;
      await postCountPage(wrapped, sessionId, '');
      const after = (await ctx.db.get(sessionId))!;
      return { ...stats, sessionId, posted: after.postedLines, state: after.state, cursor: after.postCursor, budgetRanges: readBudget(wrapped).ranges };
    });
    expect(postStats.state).toBe('posting');
    expect(postStats.cursor).toBeTruthy();
    // 25 changed lines, plus a zero movement on each Needs-recount item's last line.
    expect(postStats.posted).toBeGreaterThanOrEqual(25);
    expect(postStats.ranges, 'posting page ranges').toBeLessThanOrEqual(600);
    expect(postStats.documents, 'posting page docs read').toBeLessThanOrEqual(500);
    expect(postStats.writes, 'posting page writes').toBeLessThanOrEqual(200);

    // With stock valuation running, started as Start does and its backfill run to the end, the same receipt and the
    // round's next posting page. Each movement also reads its item's running total and open rows and writes a row and
    // the total; the settings and progress are read once per call. No chunk size needs lowering.
    await t.run(async (ctx) => {
      const settings = (await ctx.db.query('commerceSettings').first())!;
      await ctx.db.patch(settings._id, { stockCosting: { method: 'fifo', startedAt: now, startedBy: 'test|buyer20' } });
      await ctx.db.insert('stockValuationBackfill', { state: 'running', throughCreationTime: 0, variantsDone: 0, oversizedCount: 0, startedAt: now });
    });
    const backfillState = () => t.run(async (ctx) => (await ctx.db.query('stockValuationBackfill').first())!.state);
    for (let run = 0; run < 20 && await backfillState() !== 'done'; run++) await t.mutation(internal.commerce.stockValuation.backfill, {});
    expect(await backfillState()).toBe('done');
    await setRoundOpen(false);
    const valuedReceipt = await untrackedReceipt('VALUED');
    const valuedPost = await t.run(async (ctx) => {
      const { db, stats } = countDb(ctx.db);
      const wrapped = { ...ctx, db } as unknown as MutationCtx;
      const before = (await ctx.db.get(postStats.sessionId))!;
      await postCountPage(wrapped, postStats.sessionId, postStats.cursor!);
      const after = (await ctx.db.get(postStats.sessionId))!;
      return { ...stats, posted: after.postedLines - before.postedLines, budgetRanges: readBudget(wrapped).ranges };
    });
    // The untracked receipt gate plus about 1 range and 2 writes per line. Measured: 260 docs, 314 ranges, 409 writes
    // (off: 207, 263, 309). Bound: <= 400 docs, <= 350 ranges, <= 450 writes.
    expect(valuedReceipt.documents, 'valued 50-line receipt docs read').toBeLessThanOrEqual(400);
    expect(valuedReceipt.ranges, 'valued 50-line receipt ranges').toBeLessThanOrEqual(350);
    expect(valuedReceipt.writes, 'valued 50-line receipt writes').toBeLessThanOrEqual(450);
    // Reads stay inside the plain page gate, far from the page's stop (1,000 ranges); each count movement writes 2 more.
    // Measured: 29 lines in 381 ranges, 284 docs, 190 writes. Bound: <= 600 ranges, <= 500 docs, <= 300 writes.
    expect(valuedPost.posted).toBeGreaterThanOrEqual(25);
    expect(valuedPost.ranges, 'valued posting page ranges').toBeLessThanOrEqual(600);
    expect(valuedPost.documents, 'valued posting page docs read').toBeLessThanOrEqual(500);
    expect(valuedPost.writes, 'valued posting page writes').toBeLessThanOrEqual(300);
  });

  it('keeps a posting page of items with many lots, holds and bins inside the invocation budget', { timeout: 60_000 }, async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    // Seeded one write per run: each run has its own read budget.
    const { branchId, categoryId, bins } = await t.run(async (ctx) => {
      const branchId = await seedTestBranch(ctx, 'lot-heavy');
      const bins: Id<'stockBins'>[] = [];
      for (let b = 0; b < 10; b++) bins.push(await ctx.db.insert('stockBins', { branchId, name: `Shelf ${b}`, normalizedName: `shelf ${b}` }));
      return { branchId, categoryId: await ctx.db.insert('productCategories', { name: 'Retail', sort: 0 }), bins };
    });
    const lines: { variantId: Id<'productVariants'>; lotId: Id<'stockLots'>; label: string }[] = [];
    // Four lot-tracked items, each with 60 lots of 5 units, 2 of each lot in a bin, and 10 one-unit holds.
    for (let i = 0; i < 4; i++) {
      const name = `Lot item ${i}`;
      const variantId = await t.run(async (ctx) => {
        const productId = await ctx.db.insert('products', {
          categoryId, name, status: 'active', vatProfile: 'standard', options: [], minPrice: 100, maxPrice: 100, variantCount: 1, sort: i, revision: 1,
        });
        const variantId = await ctx.db.insert('productVariants', {
          productId, optionValueIds: [], label: '50ml', sku: `LOT-${i}`, price: 100, status: 'active', revision: 1,
          ...stockSearchFields({ name, status: 'active' }, { label: '50ml', sku: `LOT-${i}`, barcode: undefined }),
        });
        await ctx.db.insert('stockTracking', { variantId, enabledBy: 'seed', enabledAt: now });
        return variantId;
      });
      for (let j = 0; j < 60; j++) {
        await t.run((ctx) => writeStockMovement(ctx, {
          branchId, variantId, delta: 5, kind: 'opening', sourceKey: `lot-${i}-${j}`, actor: 'seed',
          lotReceipt: { code: `L-${i}-${String(j).padStart(2, '0')}`, expiresAt: now + (30 + j) * 86_400_000 },
        }));
      }
      const lots = await t.run((ctx) => ctx.db.query('stockLotBalances').withIndex('by_branchId_and_variantId_and_inStock_and_expiresAt', (q) =>
        q.eq('branchId', branchId).eq('variantId', variantId).eq('inStock', true)).collect());
      await t.run(async (ctx) => {
        for (const [j, lot] of lots.entries()) {
          await ctx.db.insert('stockBinPositions', { branchId, variantId, binId: bins[j % bins.length], lotId: lot.lotId, quantity: 2 });
        }
      });
      for (const lot of lots) lines.push({ variantId, lotId: lot.lotId, label: `${name} · 50ml` });
      for (let h = 0; h < 10; h++) {
        await t.run((ctx) => reserveStock(ctx, { branchId, variantId, sourceKey: `hold-${i}-${h}`, actor: 'till', quantity: 1, expiresAt: now + 3_600_000 }));
      }
    }
    const sessionId = await t.run(async (ctx) => {
      const sessionId = await ctx.db.insert('stockCountSessions', {
        branchId, scope: { kind: 'branch' }, blind: false, salesMode: 'keep', state: 'posting', open: false, recountUnits: 4,
        createdBy: 'test|lead', createdByLabel: 'lead@example.com', startedAt: now, lastActivityAt: now, submittedAt: now,
        approvedBy: 'test|lead', approvedByLabel: 'lead@example.com', approvedAt: now, postCursor: '',
        totals: { lines: lines.length, counted: lines.length, changed: lines.length, overRule: 0 }, postedLines: 0, skippedLines: 0, revision: 2,
      });
      // Every lot counted one short: each line moves units out of a bin and may release a hold before its movement.
      for (const line of lines) {
        await ctx.db.insert('stockCountLines', {
          sessionId, branchId, ...line, status: 'counted', snapshotOnHand: 5, countedQty: 4, countedAt: now,
          systemAtCount: 5, diff: -1, changed: true, overRule: false, recountRound: 0, revision: 1, reasonCode: 'damaged',
        });
      }
      return sessionId;
    });
    // Each line reads its item's 60 lots, holds and bin positions twice (plan, then the ledger), so the page stops early
    // past 8,000 docs and runs again from the same cursor. Measured: 30 lines in 410 ranges, 8,223 docs (2.3 MB), 157 writes.
    const runPage = () => t.run(async (ctx) => {
      const before = (await ctx.db.get(sessionId))!;
      const { db, stats } = countDb(ctx.db);
      const wrapped = { ...ctx, db } as unknown as MutationCtx;
      await postCountPage(wrapped, sessionId, before.postCursor ?? '');
      const after = (await ctx.db.get(sessionId))!;
      const budget = readBudget(wrapped);
      return {
        ...stats, posted: after.postedLines - before.postedLines, skipped: after.skippedLines, sameCursor: after.postCursor === before.postCursor,
        budgetDocuments: budget.documents, budgetRanges: budget.ranges,
      };
    });
    const first = await runPage();
    expect(first.posted).toBeGreaterThan(0);
    expect(first.posted).toBeLessThan(50);
    expect(first.sameCursor).toBe(true);
    expect(first.skipped).toBe(0);
    expect(first.documents, 'heavy posting page docs read').toBeLessThanOrEqual(9_000);
    expect(first.ranges, 'heavy posting page ranges').toBeLessThanOrEqual(1_000);
    expect(first.bytes, 'heavy posting page bytes').toBeLessThanOrEqual(4 * 1024 * 1024);
    expect(first.writes, 'heavy posting page writes').toBeLessThanOrEqual(300);
    expect(first.budgetDocuments).toBeLessThan(16_000);
    expect(first.budgetRanges).toBeLessThan(2_000);
    // The next page skips the lines already posted and goes on.
    const second = await runPage();
    expect(second.posted).toBeGreaterThan(0);
    const movements = await t.run((ctx) => ctx.db.query('stockMovements').withIndex('by_sourceKey').collect());
    expect(movements.filter((row) => row.sourceKey.startsWith(`count:${sessionId}:`))).toHaveLength(first.posted + second.posted);
  });

  it('keeps a posting page of matching lot lines, each recording its count time, inside the budget', { timeout: 60_000 }, async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    const { branchId, categoryId } = await t.run(async (ctx) => ({
      branchId: await seedTestBranch(ctx, 'matched'), categoryId: await ctx.db.insert('productCategories', { name: 'Retail', sort: 0 }),
    }));
    const lines: { variantId: Id<'productVariants'>; lotId: Id<'stockLots'>; label: string }[] = [];
    // Twelve flagged items of ten lots each, so a page has 45 early lot lines and 5 last-line ones.
    for (let i = 0; i < 12; i++) {
      const name = `Matched ${i}`;
      const variantId = await t.run(async (ctx) => {
        const productId = await ctx.db.insert('products', {
          categoryId, name, status: 'active', vatProfile: 'standard', options: [], minPrice: 100, maxPrice: 100, variantCount: 1, sort: i, revision: 1,
        });
        const variantId = await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: '50ml', price: 100, status: 'active', revision: 1 });
        await ctx.db.insert('stockTracking', { variantId, enabledBy: 'seed', enabledAt: now });
        return variantId;
      });
      for (let j = 0; j < 10; j++) {
        await t.run((ctx) => writeStockMovement(ctx, {
          branchId, variantId, delta: 5, kind: 'opening', sourceKey: `m-${i}-${j}`, actor: 'seed',
          lotReceipt: { code: `M-${i}-${j}`, expiresAt: now + (30 + j) * 86_400_000 },
        }));
      }
      await t.run(async (ctx) => {
        const lots = await ctx.db.query('stockLotBalances').withIndex('by_branchId_and_variantId_and_inStock_and_expiresAt', (q) =>
          q.eq('branchId', branchId).eq('variantId', variantId).eq('inStock', true)).collect();
        for (const lot of lots) lines.push({ variantId, lotId: lot.lotId, label: name });
        const level = (await ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', (q) => q.eq('variantId', variantId).eq('branchId', branchId)).unique())!;
        await ctx.db.patch(level._id, { needsRecount: true, recountSince: now - 1 });
      });
    }
    const sessionId = await t.run(async (ctx) => {
      const sessionId = await ctx.db.insert('stockCountSessions', {
        branchId, scope: { kind: 'branch' }, blind: false, salesMode: 'keep', state: 'posting', open: false, recountUnits: 4,
        createdBy: 'test|lead', createdByLabel: 'lead@example.com', startedAt: now, lastActivityAt: now, submittedAt: now,
        approvedBy: 'test|lead', approvedByLabel: 'lead@example.com', approvedAt: now, postCursor: '',
        totals: { lines: lines.length, counted: lines.length, changed: 0, overRule: 0 }, postedLines: 0, skippedLines: 0, revision: 2,
      });
      for (const line of lines) {
        await ctx.db.insert('stockCountLines', {
          sessionId, branchId, ...line, status: 'counted', snapshotOnHand: 5, countedQty: 5, countedAt: now, countedFrom: now,
          systemAtCount: 5, diff: 0, changed: false, overRule: false, recountRound: 0, revision: 1,
        });
      }
      return sessionId;
    });
    const page = await t.run(async (ctx) => {
      const { db, stats } = countDb(ctx.db);
      await postCountPage({ ...ctx, db } as unknown as MutationCtx, sessionId, '');
      const stamped = (await ctx.db.query('stockLotBalances').collect()).filter((row) => row.countedAt === now).length;
      return { ...stats, stamped };
    });
    expect(page.stamped).toBe(50);
    expect(page.documents, 'matched posting page docs read').toBeLessThanOrEqual(1_000);
    expect(page.ranges, 'matched posting page ranges').toBeLessThanOrEqual(400);
    // A line and its lot's count time each, the round, and the zero movement that clears each finished item's flag.
    expect(page.writes, 'matched posting page writes').toBeLessThanOrEqual(120);
  });

  it('keeps the lot code search bounded when far more codes match than it shows', async () => {
    const t = convexTest(schema, modules);
    const identity = { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'test|owner' };
    await asTestOwner(t, identity);
    const now = Date.now();
    const branchId = await t.run(async (ctx) => {
      const branchId = await seedTestBranch(ctx, 'koh-samui');
      const grant = (await ctx.db.query('staffGrants').withIndex('by_email', (q) => q.eq('email', identity.email)).unique())!;
      await ctx.db.insert('stockGrants', {
        branchId, staffGrantId: grant._id, roles: { requester: true, approver: true, buyer: true, receiver: true, lead: true },
        revision: 1, changedBy: 'owner', changedAt: now,
      });
      const categoryId = await ctx.db.insert('productCategories', { name: 'Retail', sort: 0 });
      const productId = await ctx.db.insert('products', {
        categoryId, name: 'Serum', status: 'active', vatProfile: 'standard', options: [], minPrice: 100, maxPrice: 100, variantCount: 1, sort: 0, revision: 1,
      });
      const variantId = await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: '50ml', price: 100, status: 'active', revision: 1 });
      // 500 lots in capitals and 60 in lower case: two of the three ranges overflow or fill.
      for (let i = 0; i < 560; i++) {
        const lotId = await ctx.db.insert('stockLots', { variantId, code: `${i < 500 ? 'L' : 'l'}-${String(i).padStart(4, '0')}`, expiresAt: now + 86_400_000 });
        await ctx.db.insert('stockLotBalances', { branchId, variantId, lotId, expiresAt: now + 86_400_000, onHand: 1, inStock: true });
      }
      return branchId;
    });
    const { result, db } = await measure(t, stockLotEndpoints.findByCode, { branchId, code: 'L-' }, identity);
    expect((result as { more: boolean; lots: unknown[] }).lots).toHaveLength(20);
    expect((result as { more: boolean }).more).toBe(true);
    // At most three ranges of 51 codes, one balance for each of the first 50 of each, and the items of the 20 shown.
    expect(db.documents, 'lot search docs read').toBeLessThanOrEqual(340);
    expect(db.ranges, 'lot search ranges').toBeLessThanOrEqual(130);
    expect(db.writes).toBe(0);
  });

  it('keeps the lot expiry list and its tab counts bounded with 25 items at the lot limit', async () => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    const day = 86_400_000;
    const branchId = await t.run(async (ctx) => {
      const branchId = await seedTestBranch(ctx, 'koh-samui');
      const staffGrantId = await ctx.db.insert('staffGrants', {
        email: 'lead@example.com', role: 'manager', branchIds: [branchId], tokenIdentifier: 'test|lead',
        revision: 1, createdAt: now, updatedAt: now, updatedByEmail: 'owner@example.com',
      });
      await ctx.db.insert('stockGrants', {
        branchId, staffGrantId, roles: { requester: true, approver: true, buyer: true, receiver: true, lead: true }, revision: 1, changedBy: 'owner', changedAt: now,
      });
      const categoryId = await ctx.db.insert('productCategories', { name: 'Retail', sort: 0 });
      // 25 tracked items, each at the 100-lot limit: one expired lot and 99 upcoming, interleaved by expiry so a page of
      // 25 upcoming rows names 25 different items.
      for (let item = 0; item < 25; item++) {
        const productId = await ctx.db.insert('products', {
          categoryId, name: `Lot item ${item}`, status: 'active', vatProfile: 'standard', options: [], minPrice: 100, maxPrice: 100, variantCount: 1, sort: item, revision: 1,
        });
        const variantId = await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: '50ml', price: 100, status: 'active', revision: 1 });
        await ctx.db.insert('stockTracking', { variantId, enabledBy: 'owner', enabledAt: now });
        await ctx.db.insert('stockLevels', { branchId, productId, variantId, onHand: 100, revision: 1 });
        for (let lot = 0; lot < 100; lot++) {
          const expiresAt = lot === 0 ? now - day : now + day + (lot * 25 + item) * 60_000;
          const lotId = await ctx.db.insert('stockLots', { variantId, code: `L-${item}-${lot}`, expiresAt });
          await ctx.db.insert('stockLotBalances', { branchId, variantId, lotId, expiresAt, onHand: 1, inStock: true, revision: 1 });
        }
      }
      return branchId;
    });
    const identity = { issuer: 'test', subject: 'lead', tokenIdentifier: 'test|lead', email: 'lead@example.com', emailVerified: true };
    const paginationOpts = { cursor: null, numItems: 25 };

    // Upcoming: one stock read per item on the page (level, tracking, holds, bins, up to 101 lots).
    const month = await measure(t, expansionEndpoints.branchExpiry, { branchId, window: 'month', paginationOpts }, identity);
    const rows = (month.result as { page: { variantId: string; sellsFirst: boolean }[] }).page;
    expect(new Set(rows.map(row => row.variantId)).size).toBe(25);
    expect(rows.filter(row => row.sellsFirst)).toHaveLength(25);
    expect(month.db.documents, 'upcoming page docs read').toBeLessThanOrEqual(2_700);
    expect(month.db.ranges, 'upcoming page ranges').toBeLessThanOrEqual(200);
    expect(month.db.documents).toBeLessThan(READ_BUDGET_DOCUMENTS);
    expect(month.db.ranges).toBeLessThan(READ_BUDGET_RANGES);

    // Expired rows can never sell first, so the expired tab reads no item stock at all: 25 rows, their lot and item, and
    // the access check.
    const expired = await measure(t, expansionEndpoints.branchExpiry, { branchId, window: 'expired', paginationOpts }, identity);
    expect((expired.result as { page: unknown[] }).page).toHaveLength(25);
    expect(expired.db.documents, 'expired page docs read').toBeLessThanOrEqual(85);
    expect(expired.db.ranges, 'expired page ranges').toBeLessThanOrEqual(80);

    const counts = await measure(t, expansionEndpoints.branchExpiryCounts, { branchId }, identity);
    expect(counts.result).toEqual({ expired: 25, week: 101, month: 101, canCorrect: true });
    expect(counts.db.documents, 'tab count docs read').toBeLessThanOrEqual(3 * 101 + 5);
    expect(counts.db.ranges, 'tab count ranges').toBeLessThanOrEqual(10);
  });
});

describe('expired lot review budgets', () => {
  const lead = { issuer: 'test', subject: 'lot-lead', tokenIdentifier: 'test|lot-lead', email: 'lotlead@example.com', emailVerified: true };
  const day = 86_400_000;

  /** `items` tracked items, each with `lots` lots of 10 units (the first expired) and holds and bin positions of 1 unit on the others. */
  async function seedBranch(shape: { items: number; lots: number; bins: number; holds: number }) {
    const t = convexTest(schema, modules);
    await asTestOwner(t, { email: lead.email, emailVerified: true, tokenIdentifier: lead.tokenIdentifier });
    const { branchId, binIds } = await t.run(async (ctx) => {
      const branchId = await seedTestBranch(ctx);
      const grant = (await ctx.db.query('staffGrants').withIndex('by_email', (q) => q.eq('email', lead.email)).unique())!;
      const roles = { requester: true, buyer: true, receiver: true, lead: true, approver: true };
      await ctx.db.insert('stockGrants', { staffGrantId: grant._id, branchId, roles, revision: 1, changedBy: 'seed', changedAt: Date.now() });
      const binIds: Id<'stockBins'>[] = [];
      for (let b = 0; b < shape.bins; b++) binIds.push(await ctx.db.insert('stockBins', { branchId, name: `Bin ${b}`, normalizedName: `bin ${b}` }));
      return { branchId, binIds };
    });
    const expired: Id<'stockLots'>[] = [];
    for (let item = 0; item < shape.items; item++) {
      expired.push(await t.run(async (ctx) => {
        const now = Date.now();
        const categoryId = await ctx.db.insert('productCategories', { name: `Shop ${item}`, sort: item });
        const productId = await ctx.db.insert('products', { categoryId, name: `Item ${item}`, status: 'active', vatProfile: 'standard', options: [], minPrice: 1000, maxPrice: 1000, variantCount: 1, sort: item, revision: 0 });
        const variantId = await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: '50 ml', productName: `Item ${item}`, price: 1000, status: 'active', revision: 0, lotTracked: true });
        await ctx.db.insert('stockTracking', { variantId, enabledBy: 'seed', enabledAt: now });
        const lotIds: Id<'stockLots'>[] = [];
        for (let index = 0; index < shape.lots; index++) {
          const expiresAt = index === 0 ? now - 60_000 : now + (index + 1) * day;
          const lotId = await ctx.db.insert('stockLots', { variantId, code: `I${item}-L${index}`, expiresAt, receivedAt: now - 300 * day });
          await ctx.db.insert('stockLotBalances', { branchId, variantId, lotId, expiresAt, onHand: 10, inStock: true, revision: 1 });
          lotIds.push(lotId);
        }
        await ctx.db.insert('stockLevels', { branchId, variantId, productId, onHand: 10 * shape.lots, revision: 1, needsRecount: false });
        const live = lotIds.slice(1);
        for (let b = 0; b < shape.bins; b++) {
          await ctx.db.insert('stockBinPositions', { branchId, variantId, binId: binIds[b]!, lotId: live[b % live.length]!, quantity: 1 });
        }
        for (let h = 0; h < shape.holds; h++) {
          await ctx.db.insert('stockReservations', {
            branchId, variantId, sourceKey: `hold-${item}-${h}`, quantity: 1, expiresAt: now + day,
            allocations: [{ lotId: live[(h + shape.bins) % live.length]!, quantity: 1 }], state: 'active', actor: 'seed', createdAt: now,
          });
        }
        return lotIds[0]!;
      }));
    }
    return { t, branchId, expired };
  }

  it('reviews and writes off 50 expired lots on a realistic branch (50 items, 10 lots, 5 bin positions, 3 holds each)', async () => {
    const { t, branchId, expired } = await seedBranch({ items: 50, lots: 10, bins: 5, holds: 3 });
    const card = await measure(t, stockLotEndpoints.expiredLotsReview, { branchId }, lead);
    expect((card.result as { lots: unknown[] }).lots).toHaveLength(50);
    // One range for the lots, then one get per item and per lot. Measured 153 documents, 105 ranges, 37 KB.
    expect(card.db.documents).toBeLessThanOrEqual(160);
    expect(card.db.ranges).toBeLessThanOrEqual(110);
    expect(card.db.bytes).toBeLessThanOrEqual(64 * 1024);

    const sheet = await measure(t, stockLotEndpoints.expiredLotsToWriteOff, { branchId }, lead);
    const lots = (sheet.result as { lots: { unchecked: boolean; writable: number }[] }).lots;
    expect(lots).toHaveLength(50);
    expect(lots.filter((lot) => lot.unchecked)).toEqual([]);
    expect(lots.every((lot) => lot.writable === 10)).toBe(true);
    // Per item: its level, tracking, holds, bin positions and lots. Measured 1,153 documents, 355 ranges, 320 KB.
    expect(sheet.db.documents).toBeLessThanOrEqual(1_300);
    expect(sheet.db.ranges).toBeLessThanOrEqual(400);
    expect(sheet.db.bytes).toBeLessThanOrEqual(512 * 1024);

    // One lot by itself reads its own item only, however much the branch holds.
    const one = await measure(t, stockLotEndpoints.writeOffLotUnits, {
      branchId, lotId: expired.pop()!, operationKey: 'budget-one', expectedRevision: 1, quantity: 1, reasonCode: 'expired',
    }, lead);
    expect(one.db.documents).toBeLessThanOrEqual(100);
    expect(one.db.ranges).toBeLessThanOrEqual(60);
    expect(one.db.writes).toBeLessThanOrEqual(15);

    // 9 found and 1 lost per lot: 98 write-off movements in one transaction.
    const writeOff = await measure(t, stockLotEndpoints.writeOffExpiredLots, {
      branchId, operationKey: 'budget-50', lots: expired.map((lotId) => ({ lotId, expectedRevision: 1, free: 10, found: 9 })),
    }, lead);
    expect(writeOff.result).toMatchObject({ units: 490, skipped: [] });
    // Measured 3,153 documents, 1,005 ranges, 888 KB, 403 writes.
    expect(writeOff.db.documents).toBeLessThanOrEqual(3_500);
    expect(writeOff.db.ranges).toBeLessThanOrEqual(1_100);
    expect(writeOff.db.bytes).toBeLessThanOrEqual(1024 * 1024);
    expect(writeOff.db.writes).toBeLessThanOrEqual(450);
  }, 300_000);

  it('keeps the card and the sheet inside the read budget when every item is at its hold, bin and lot caps', async () => {
    const { t, branchId } = await seedBranch({ items: 50, lots: 100, bins: 128, holds: 100 });
    const card = await measure(t, stockLotEndpoints.expiredLotsReview, { branchId }, lead);
    expect((card.result as { lots: unknown[] }).lots).toHaveLength(50);
    expect(card.db.documents).toBeLessThanOrEqual(160);

    // Items that no longer fit in the budget are marked unchecked rather than failing the sheet.
    // Measured 48 of 50 items checked: 15,993 documents, 345 ranges, 4.6 MB.
    const sheet = await measure(t, stockLotEndpoints.expiredLotsToWriteOff, { branchId }, lead);
    const lots = (sheet.result as { lots: { unchecked: boolean }[] }).lots;
    expect(lots).toHaveLength(50);
    expect(lots.filter((lot) => !lot.unchecked).length).toBeGreaterThanOrEqual(45);
    expect(sheet.db.documents).toBeLessThanOrEqual(READ_BUDGET_DOCUMENTS);
    expect(sheet.db.ranges).toBeLessThanOrEqual(READ_BUDGET_RANGES);
    expect(sheet.db.bytes).toBeLessThanOrEqual(READ_BUDGET_BYTES);
  }, 600_000);
});

describe('lot correction budgets', () => {
  const lead = { issuer: 'test', subject: 'lot-fixer', tokenIdentifier: 'test|lot-fixer', email: 'lotfixer@example.com', emailVerified: true };
  const receiver = { issuer: 'test', subject: 'lot-receiver', tokenIdentifier: 'test|lot-receiver', email: 'lotreceiver@example.com', emailVerified: true };
  const day = 86_400_000;

  /**
   * One lot of a tracked item at `branches` branches (a lead at every one), each with `holds` one-unit holds on it,
   * `bins` bin positions at the first branch, `movements` sales of the lot there and `corrections` corrections made
   * from every branch in turn.
   */
  async function seedLot(shape: { branches: number; holds: number; bins: number; movements: number; corrections: number }) {
    const t = convexTest(schema, modules);
    const { branchId, lotId } = await t.run(async (ctx) => {
      const now = Date.now();
      const branchIds: Id<'branches'>[] = [];
      for (let b = 0; b < shape.branches; b++) branchIds.push(await seedTestBranch(ctx, b === 0 ? undefined : `branch-${b}`));
      const staffGrantId = await ctx.db.insert('staffGrants', {
        email: lead.email, role: 'cashier', tokenIdentifier: lead.tokenIdentifier, branchIds, createdAt: now, updatedAt: now, updatedByEmail: 'seed',
      });
      const roles = { requester: true, buyer: true, receiver: true, lead: true, approver: true };
      for (const id of branchIds) await ctx.db.insert('stockGrants', { staffGrantId, branchId: id, roles, revision: 1, changedBy: 'seed', changedAt: now });
      const receiverGrantId = await ctx.db.insert('staffGrants', {
        email: receiver.email, role: 'cashier', tokenIdentifier: receiver.tokenIdentifier, branchIds: [branchIds[0]!], createdAt: now, updatedAt: now, updatedByEmail: 'seed',
      });
      await ctx.db.insert('stockGrants', {
        staffGrantId: receiverGrantId, branchId: branchIds[0]!, roles: { ...roles, lead: false, approver: false, buyer: false }, revision: 1, changedBy: 'seed', changedAt: now,
      });
      const categoryId = await ctx.db.insert('productCategories', { name: 'Shop', sort: 1 });
      const productId = await ctx.db.insert('products', { categoryId, name: 'Item', status: 'active', vatProfile: 'standard', options: [], minPrice: 1000, maxPrice: 1000, variantCount: 1, sort: 1, revision: 0 });
      const variantId = await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: '50 ml', productName: 'Item', price: 1000, status: 'active', revision: 0, lotTracked: true });
      await ctx.db.insert('stockTracking', { variantId, enabledBy: 'seed', enabledAt: now });
      const expiresAt = now + 100 * day;
      const lotId = await ctx.db.insert('stockLots', { variantId, code: 'L-1', expiresAt, receivedAt: now - 10 * day });
      const onHand = shape.holds + shape.bins + 10;
      for (const [index, id] of branchIds.entries()) {
        await ctx.db.insert('stockLotBalances', { branchId: id, variantId, lotId, expiresAt, onHand, inStock: true, revision: 1 });
        await ctx.db.insert('stockLevels', { branchId: id, variantId, productId, onHand, revision: 1, needsRecount: false });
        for (let h = 0; h < shape.holds; h++) {
          await ctx.db.insert('stockReservations', {
            branchId: id, variantId, sourceKey: `hold-${index}-${h}`, quantity: 1, expiresAt: now + day,
            allocations: [{ lotId, quantity: 1 }], state: 'active', actor: 'seed', createdAt: now,
          });
        }
      }
      const here = branchIds[0]!;
      for (let b = 0; b < shape.bins; b++) {
        const binId = await ctx.db.insert('stockBins', { branchId: here, name: `Bin ${b}`, normalizedName: `bin ${b}` });
        await ctx.db.insert('stockBinPositions', { branchId: here, variantId, binId, lotId, quantity: 1 });
      }
      for (let m = 0; m < shape.movements; m++) {
        const movementId = await ctx.db.insert('stockMovements', {
          branchId: here, variantId, delta: -1, before: onHand, after: onHand - 1, kind: 'sale', sourceKey: `sale-${m}`,
          actor: 'till', actorLabel: 'till@example.com', createdAt: now - m * 60_000,
        });
        await ctx.db.insert('stockLotMovements', { movementId, allocations: [{ lotId, quantity: 1 }] });
      }
      const details = { code: 'L-1', supplierCode: 'SUP-1', expiresAt, receivedAt: now - 10 * day };
      for (let c = 0; c < shape.corrections; c++) {
        await ctx.db.insert('stockLotCorrections', {
          lotId, variantId, branchId: branchIds[c % branchIds.length]!, actor: lead.tokenIdentifier, actorLabel: lead.email,
          reasonCode: 'other', reason: 'Label was smudged on arrival', before: details, after: details, createdAt: now - c * 60_000,
        });
      }
      return { branchId: here, lotId };
    });
    return { t, branchId, lotId };
  }

  it('previews and lists the history of a lot on a realistic item (3 branches, 3 holds each, 5 bin positions)', async () => {
    const { t, branchId, lotId } = await seedLot({ branches: 3, holds: 3, bins: 5, movements: 60, corrections: 5 });
    const preview = await measure(t, stockLotEndpoints.previewLotCorrection, { branchId, lotId }, lead);
    expect(preview.result).toMatchObject({ canCorrect: true, here: { onHand: 18, free: 10 } });
    expect((preview.result as { holds: unknown[] }).holds).toHaveLength(9);
    // Per branch holding it: access and that branch's holds; then the bins here. Measured 29 documents, 20 ranges, 10 KB.
    expect(preview.db.documents).toBeLessThanOrEqual(40);
    expect(preview.db.ranges).toBeLessThanOrEqual(30);
    expect(preview.db.bytes).toBeLessThanOrEqual(16 * 1024);

    const history = await measure(t, stockLotEndpoints.lotHistory, { branchId, lotId }, lead);
    expect(history.result).toMatchObject({ more: true });
    expect((history.result as { entries: unknown[] }).entries).toHaveLength(55);
    // 51 movements and one lot record each, plus the corrections. Measured 112 documents, 59 ranges, 31 KB.
    expect(history.db.documents).toBeLessThanOrEqual(130);
    expect(history.db.ranges).toBeLessThanOrEqual(70);
    expect(history.db.bytes).toBeLessThanOrEqual(48 * 1024);
  }, 120_000);

  it('stays inside the read budget for a lot at 50 branches with 100 holds each, 128 bin positions and 50 corrections', async () => {
    const { t, branchId, lotId } = await seedLot({ branches: 50, holds: 100, bins: 128, movements: 60, corrections: 50 });
    const preview = await measure(t, stockLotEndpoints.previewLotCorrection, { branchId, lotId }, lead);
    expect(preview.result).toMatchObject({ canCorrect: true });
    expect((preview.result as { branches: unknown[] }).branches).toHaveLength(50);
    // Measured 5,331 documents, 255 ranges, 1.9 MB.
    expect(preview.db.documents).toBeLessThanOrEqual(6_000);
    expect(preview.db.documents).toBeLessThanOrEqual(READ_BUDGET_DOCUMENTS);
    expect(preview.db.ranges).toBeLessThanOrEqual(READ_BUDGET_RANGES);
    expect(preview.db.bytes).toBeLessThanOrEqual(READ_BUDGET_BYTES);

    // Someone who can't correct lots sees this branch only: no other branch's stock, holds or leads are read.
    const viewOnly = await measure(t, stockLotEndpoints.previewLotCorrection, { branchId, lotId }, receiver);
    expect(viewOnly.result).toMatchObject({ canCorrect: false, blocked: 'role', here: { onHand: 238, free: 10 } });
    expect((viewOnly.result as { branches: unknown[] }).branches).toHaveLength(1);
    // This branch's 100 holds and 128 bin positions are most of it.
    expect(viewOnly.db.documents).toBeLessThanOrEqual(300);

    const history = await measure(t, stockLotEndpoints.lotHistory, { branchId, lotId }, lead);
    expect((history.result as { entries: unknown[] }).entries).toHaveLength(100);
    // Measured 204 documents, 106 ranges, 78 KB.
    expect(history.db.documents).toBeLessThanOrEqual(250);
    expect(history.db.documents).toBeLessThanOrEqual(READ_BUDGET_DOCUMENTS);
    expect(history.db.ranges).toBeLessThanOrEqual(READ_BUDGET_RANGES);
    expect(history.db.bytes).toBeLessThanOrEqual(READ_BUDGET_BYTES);
  }, 600_000);
});

describe('Today budget', () => {
  it('reads at most ten rows a job however many are waiting', async () => {
    const t = convexTest(schema, modules);
    const boss = { issuer: 'test', subject: 'boss', tokenIdentifier: 'boss', email: 'boss@example.com', emailVerified: true };
    const seed = await t.run(async ctx => {
      const branchId = await seedTestBranch(ctx, 'koh-samui');
      const originId = await seedTestBranch(ctx, 'phuket');
      const staffGrantId = await ctx.db.insert('staffGrants', { role: 'manager', branchIds: [branchId], email: boss.email, tokenIdentifier: boss.tokenIdentifier, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' });
      await ctx.db.insert('stockGrants', { branchId, staffGrantId, roles: { requester: true, approver: true, buyer: true, receiver: true, lead: true }, revision: 1, changedBy: 'owner', changedAt: 1 });
      const categoryId = await ctx.db.insert('productCategories', { name: 'Shop', sort: 0 });
      const productId = await ctx.db.insert('products', { categoryId, name: 'Robe', status: 'active', vatProfile: 'standard', options: [], minPrice: 1000, maxPrice: 1000, variantCount: 1, sort: 0, revision: 1 });
      const supplierId = await ctx.db.insert('suppliers', { name: 'Coastal Supply', nameKey: 'coastal supply', status: 'active', revision: 1, createdAt: 1, updatedAt: 1 });
      return { branchId, originId, productId, supplierId };
    });
    const { branchId, originId, productId, supplierId } = seed;
    const add = (count: number, tag: string) => t.run(async ctx => {
      const receiptId = await ctx.db.insert('supplierReceipts', { branchId, reference: `GR-${tag}`, kind: 'direct', lineCount: 1, acceptedUnits: 0, rejectedUnits: 0, heldUnits: 2, hasExceptions: true, actorKey: 'boss', actorLabel: 'Boss', createdAt: 1, revision: 1 });
      for (let i = 0; i < count; i++) {
        const code = `${tag}${i}`;
        const variantId = await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: code, price: 1000, status: 'active', revision: 1, ...stockSearchFields({ name: 'Robe', status: 'active' }, { label: code }) });
        await ctx.db.insert('stockLevels', { branchId, productId, variantId, onHand: 1, revision: 1, needsRecount: true });
        await ctx.db.insert('stockReorderPoints', { branchId, variantId, quantity: 5, revision: 1, changedBy: 'boss', changedAt: 1 });
        const lotId = await ctx.db.insert('stockLots', { variantId, code, expiresAt: 1000 });
        await ctx.db.insert('stockLotBalances', { branchId, variantId, lotId, expiresAt: 1000, onHand: 1, inStock: true, revision: 1 });
        await ctx.db.insert('purchaseHolds', { branchId, status: 'open', receiptId, receiptReference: `GR-${tag}`, variantId, item: { productName: 'Robe', variantLabel: code }, quantity: 2, acceptedQuantity: 0, reason: 'Not ordered', createdAt: 1, revision: 1 });
        await ctx.db.insert('stockTransfers', { originId, destinationId: branchId, sourceKey: code, state: 'inTransit', createdBy: 'boss', createdAt: 1 });
        await ctx.db.insert('purchaseOrders', { branchId, reference: `PO-${code}`, referenceCode: code, status: 'ordered', phase: 'open', supplierId, supplier: { name: 'Coastal Supply' }, expectedDate: '2026-01-01', issuedRevision: 1, revision: 1, lineCount: 1, openLineCount: 1, orderedUnits: 1, acceptedUnits: 0, dueUnits: 1, totalCost: 0, createdByKey: 'boss', createdByLabel: 'Boss', createdAt: 1, updatedAt: 1 });
        for (const status of ['awaiting_approval', 'approved'] as const) {
          await ctx.db.insert('purchaseRequests', { branchId, reference: `PR-${code}-${status}`, referenceCode: code, status, requesterKey: 'nok', requesterLabel: 'Nok', lineCount: 1, revision: 1, needBySort: '9999-12-31', submittedAt: 1, createdAt: 1, updatedAt: 1 });
        }
      }
    });
    const read = () => measure(t, todayEndpoints.summary, { branchId, today: '2026-01-01' }, boss);
    await add(50, 'a');
    const first = await read();
    const many = { count: 9, more: true };
    expect(first.result).toMatchObject({ recount: many, expiredLots: many, deliveriesDue: many, transfersArriving: many, requestsToApprove: many, requestsToOrder: many, heldDeliveries: many });
    // Eight jobs of ten rows, plus access.
    expect(first.db.documents).toBeLessThanOrEqual(90);
    expect(first.db.ranges).toBeLessThanOrEqual(20);
    // The deliveries due list pages 25 orders from the same range.
    const readDue = () => measure(t, purchasingEndpoints.orders, { branchId, view: { kind: 'due', today: '2026-01-01' }, paginationOpts: { numItems: 25, cursor: null } }, boss);
    const firstDue = await readDue();
    expect((firstDue.result as { page: unknown[] }).page).toHaveLength(25);
    expect(firstDue.db.documents).toBeLessThanOrEqual(35);
    await add(50, 'b');
    const second = await read();
    expect(second.db.documents).toBe(first.db.documents);
    expect(second.db.ranges).toBe(first.db.ranges);
    const secondDue = await readDue();
    expect(secondDue.db.documents).toBe(firstDue.db.documents);
    expect(secondDue.db.ranges).toBe(firstDue.db.ranges);
    // Separate receiving: each order also says whether this person issued it, from one indexed read of its issued revision.
    await t.run(ctx => ctx.db.insert('stockBranchPolicies', { branchId, directOrder: true, directReceipt: true, separateReceiving: true, revision: 1, changedBy: 'owner', changedAt: 1 }));
    const separateDue = await readDue();
    expect(separateDue.db.documents).toBeLessThanOrEqual(firstDue.db.documents + 26);
    expect(separateDue.db.ranges).toBeLessThanOrEqual(firstDue.db.ranges + 25);
  }, 60_000);
});

describe('sidebar search, approvals bell and Today’s delivery check budgets', () => {
  const boss = { issuer: 'test', subject: 'boss', tokenIdentifier: 'boss', email: 'boss@example.com', emailVerified: true };
  async function seed() {
    const t = convexTest(schema, modules);
    const { branchId, productId, supplierId } = await t.run(async ctx => {
      const branchId = await seedTestBranch(ctx, 'koh-samui');
      const staffGrantId = await ctx.db.insert('staffGrants', { role: 'manager', branchIds: [branchId], email: boss.email, tokenIdentifier: boss.tokenIdentifier, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' });
      await ctx.db.insert('stockGrants', { branchId, staffGrantId, roles: { requester: true, approver: true, buyer: false, receiver: true, lead: false }, revision: 1, changedBy: 'owner', changedAt: 1 });
      const categoryId = await ctx.db.insert('productCategories', { name: 'Shop', sort: 0 });
      const productId = await ctx.db.insert('products', { categoryId, name: 'Robe', status: 'active', vatProfile: 'standard', options: [], minPrice: 1000, maxPrice: 1000, variantCount: 1, sort: 0, revision: 1 });
      const supplierId = await ctx.db.insert('suppliers', { name: 'Coastal Supply', nameKey: 'coastal supply', status: 'active', revision: 1, createdAt: 1, updatedAt: 1 });
      return { branchId, productId, supplierId };
    });
    return { t, branchId, productId, supplierId };
  }

  it('reads five items however many match', async () => {
    const { t, branchId, productId } = await seed();
    const add = (count: number, tag: string) => t.run(async ctx => {
      for (let i = 0; i < count; i++) {
        const variantId = await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: `${tag}${i}`, price: 1000, status: 'active', revision: 1, ...stockSearchFields({ name: 'Robe', status: 'active' }, { label: `${tag}${i}` }) });
        await ctx.db.insert('stockLevels', { branchId, productId, variantId, onHand: 1, revision: 1 });
        await ctx.db.insert('stockIncoming', { branchId, variantId, quantity: 2 });
      }
    });
    const read = () => measure(t, searchEndpoints.items, { branchId, search: 'robe' }, boss);
    await add(40, 'a');
    const first = await read();
    expect(first.result).toHaveLength(5);
    // Five items, their balance and incoming units, and access.
    expect(first.db.documents).toBeLessThanOrEqual(20);
    expect(first.db.ranges).toBeLessThanOrEqual(18);
    await add(40, 'b');
    const second = await read();
    expect(second.db.documents).toBe(first.db.documents);
    expect(second.db.ranges).toBe(first.db.ranges);
  }, 60_000);

  it('reads at most ten waiting requests beside the approver’s own for the bell', async () => {
    const { t, branchId } = await seed();
    const add = (count: number, requesterKey: string) => t.run(async ctx => {
      for (let i = 0; i < count; i++) {
        await ctx.db.insert('purchaseRequests', { branchId, reference: `PR-${requesterKey}-${i}`, referenceCode: `${i}`, status: 'awaiting_approval', requesterKey, requesterLabel: requesterKey, lineCount: 1, revision: 1, needBySort: '9999-12-31', submittedAt: 1, createdAt: 1, updatedAt: 1 });
      }
    });
    const read = () => measure(t, todayEndpoints.requestsWaiting, { branchId }, boss);
    await add(5, 'boss');
    await add(30, 'nok');
    const first = await read();
    expect(first.result).toEqual({ count: 9, more: true });
    // Five of the approver's own, then room for them in the ten read, and access.
    expect(first.db.documents).toBeLessThanOrEqual(24);
    expect(first.db.ranges).toBeLessThanOrEqual(8);
    await add(30, 'aom');
    const second = await read();
    expect(second.db.documents).toBe(first.db.documents);
    expect(second.db.ranges).toBe(first.db.ranges);
  }, 60_000);

  it('asks who issued each of the nine due orders at most once', async () => {
    const { t, branchId, supplierId } = await seed();
    await t.run(async ctx => {
      for (let i = 0; i < 9; i++) {
        await ctx.db.insert('purchaseOrders', { branchId, reference: `PO-${i}`, referenceCode: `${i}`, status: 'ordered', phase: 'open', supplierId, supplier: { name: 'Coastal Supply' }, expectedDate: '2026-01-01', issuedRevision: 1, revision: 1, lineCount: 1, openLineCount: 1, orderedUnits: 1, acceptedUnits: 0, dueUnits: 1, totalCost: 0, createdByKey: 'boss', createdByLabel: 'Boss', createdAt: 1, updatedAt: 1 });
      }
    });
    const read = () => measure(t, todayEndpoints.summary, { branchId, today: '2026-01-01' }, boss);
    const shared = await read();
    await t.run(ctx => ctx.db.insert('stockBranchPolicies', { branchId, directOrder: false, directReceipt: false, separateReceiving: true, revision: 1, changedBy: 'owner', changedAt: 1 }));
    const separate = await read();
    expect(separate.result).toMatchObject({ deliveriesDue: { count: 9, more: false, theirs: true } });
    expect(separate.db.documents - shared.db.documents).toBeLessThanOrEqual(10);
    expect(separate.db.ranges - shared.db.ranges).toBeLessThanOrEqual(9);
  }, 60_000);
});

describe('Held goods queue budget', () => {
  it('reads a few documents a hold for a full page of open holds with orders, with receiving separate', async () => {
    const t = convexTest(schema, modules);
    const buyer = { issuer: 'test', subject: 'buyer', tokenIdentifier: 'buyer', email: 'buyer@example.com', emailVerified: true };
    const { branchId, supplierId, variantId } = await t.run(async ctx => {
      const branchId = await seedTestBranch(ctx, 'koh-samui');
      const staffGrantId = await ctx.db.insert('staffGrants', { role: 'manager', branchIds: [branchId], email: buyer.email, tokenIdentifier: buyer.tokenIdentifier, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' });
      await ctx.db.insert('stockGrants', { branchId, staffGrantId, roles: { requester: false, approver: false, buyer: true, receiver: false, lead: false }, revision: 1, changedBy: 'owner', changedAt: 1 });
      await ctx.db.insert('stockBranchPolicies', { branchId, directOrder: true, directReceipt: true, separateReceiving: true, revision: 1, changedBy: 'owner', changedAt: 1 });
      const categoryId = await ctx.db.insert('productCategories', { name: 'Shop', sort: 0 });
      const productId = await ctx.db.insert('products', { categoryId, name: 'Robe', status: 'active', vatProfile: 'standard', options: [], minPrice: 1000, maxPrice: 1000, variantCount: 1, sort: 0, revision: 1 });
      const variantId = await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: 'M', price: 1000, status: 'active', revision: 1 });
      const supplierId = await ctx.db.insert('suppliers', { name: 'Coastal Supply', nameKey: 'coastal supply', status: 'active', revision: 1, createdAt: 1, updatedAt: 1 });
      return { branchId, supplierId, variantId };
    });
    const item = { productName: 'Robe', variantLabel: 'M' };
    // Worst case a row: its own open order with the item still due, the buyer's own issue to look up, and a supplier
    // name only its receipt knows.
    const add = (count: number, tag: string) => t.run(async ctx => {
      for (let i = 0; i < count; i++) {
        const code = `${tag}${i}`;
        const orderId = await ctx.db.insert('purchaseOrders', { branchId, reference: `PO-${code}`, referenceCode: code, status: 'ordered', phase: 'open', supplierId, supplier: { name: 'Coastal Supply' }, issuedRevision: 1, revision: 1, lineCount: 1, openLineCount: 1, orderedUnits: 1, acceptedUnits: 0, dueUnits: 1, totalCost: 0, createdByKey: 'buyer', createdByLabel: 'Buyer', createdAt: 1, updatedAt: 1 });
        await ctx.db.insert('purchaseOrderLines', { orderId, branchId, variantId, item, ordered: 1, cancelled: 0, accepted: 0, corrected: 0, returned: 0, rejected: 0, acceptedValue: 0, open: true, sort: 0 });
        await ctx.db.insert('purchaseOrderRevisions', { orderId, branchId, revision: 1, reference: `PO-${code}`, supplier: { name: 'Coastal Supply' }, lines: [], actorKey: 'buyer', actorLabel: 'Buyer', issuedAt: 1 });
        const receiptId = await ctx.db.insert('supplierReceipts', { branchId, reference: `GR-${code}`, kind: 'order', orderId, supplier: { name: 'Coastal Supply' }, lineCount: 1, acceptedUnits: 0, rejectedUnits: 0, heldUnits: 2, hasExceptions: true, actorKey: 'nok', actorLabel: 'Nok', createdAt: 1, revision: 1 });
        await ctx.db.insert('purchaseHolds', { branchId, status: 'open', receiptId, receiptReference: `GR-${code}`, orderId, orderReference: `PO-${code}`, variantId, item, quantity: 2, acceptedQuantity: 0, reason: 'Not ordered', createdAt: 1, revision: 1 });
      }
    });
    const read = () => measure(t, purchasingEndpoints.holds, { branchId, status: 'open', paginationOpts: { numItems: PURCHASING_PAGE_SIZE, cursor: null } }, buyer);
    await add(PURCHASING_PAGE_SIZE, 'a');
    const first = await read();
    const rows = (first.result as { page: { acceptPath: { kind: string; selfReceiptBlocked?: boolean } }[] }).page;
    expect(rows).toHaveLength(PURCHASING_PAGE_SIZE);
    expect(rows.every(row => row.acceptPath.kind === 'own_order' && row.acceptPath.selfReceiptBlocked)).toBe(true);
    // A row: the hold, its receipt, order, order line and issued revision; plus access.
    expect(first.db.documents).toBeLessThanOrEqual(PURCHASING_PAGE_SIZE * 5 + 10);
    expect(first.db.ranges).toBeLessThanOrEqual(PURCHASING_PAGE_SIZE * 4 + 10);
    await add(PURCHASING_PAGE_SIZE, 'b');
    const second = await read();
    expect(second.db.documents).toBe(first.db.documents);
    expect(second.db.ranges).toBe(first.db.ranges);
    // Rows that look for a linked order instead: nothing due on their order, and one linked order each.
    await t.run(async ctx => {
      for (const line of await ctx.db.query('purchaseOrderLines').collect()) await ctx.db.patch(line._id, { accepted: 1, open: false });
      for (const hold of await ctx.db.query('purchaseHolds').collect()) {
        await ctx.db.insert('purchaseOrders', { branchId, reference: `${hold.orderReference}-R`, referenceCode: `${hold.orderReference}-R`, status: 'draft', phase: 'draft', forHoldId: hold._id, supplierId, supplier: { name: 'Coastal Supply' }, issuedRevision: 0, revision: 1, lineCount: 1, openLineCount: 1, orderedUnits: 2, acceptedUnits: 0, dueUnits: 2, totalCost: 0, createdByKey: 'buyer', createdByLabel: 'Buyer', createdAt: 1, updatedAt: 1 });
      }
    });
    const linked = await read();
    const paths = (linked.result as { page: { acceptPath: { kind: string; replacement?: object } }[] }).page;
    expect(paths.every(row => row.acceptPath.kind === 'no_due' && row.acceptPath.replacement)).toBe(true);
    // A row: the hold, its receipt, order, order line and linked order; plus access.
    expect(linked.db.documents).toBeLessThanOrEqual(PURCHASING_PAGE_SIZE * 5 + 10);
    expect(linked.db.ranges).toBeLessThanOrEqual(PURCHASING_PAGE_SIZE * 4 + 10);
  }, 60_000);
});

describe('Last supplier and price budget', () => {
  it('reads a few lines an item for a 50-line order, however long the history', async () => {
    const t = convexTest(schema, modules);
    const buyer = { issuer: 'test', subject: 'buyer', tokenIdentifier: 'buyer', email: 'buyer@example.com', emailVerified: true };
    const { branchId, supplierId, variantIds } = await t.run(async ctx => {
      const branchId = await seedTestBranch(ctx, 'koh-samui');
      const staffGrantId = await ctx.db.insert('staffGrants', { role: 'manager', branchIds: [branchId], email: buyer.email, tokenIdentifier: buyer.tokenIdentifier, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' });
      await ctx.db.insert('stockGrants', { branchId, staffGrantId, roles: { requester: false, approver: false, buyer: true, receiver: false, lead: false }, revision: 1, changedBy: 'owner', changedAt: 1 });
      const categoryId = await ctx.db.insert('productCategories', { name: 'Shop', sort: 0 });
      const productId = await ctx.db.insert('products', { categoryId, name: 'Robe', status: 'active', vatProfile: 'standard', options: [], minPrice: 1000, maxPrice: 1000, variantCount: 50, sort: 0, revision: 1 });
      const supplierId = await ctx.db.insert('suppliers', { name: 'Coastal Supply', nameKey: 'coastal supply', status: 'active', revision: 1, createdAt: 1, updatedAt: 1 });
      const variantIds: Id<'productVariants'>[] = [];
      for (let i = 0; i < 50; i++) variantIds.push(await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: `${i}`, price: 1000, status: 'active', revision: 1 }));
      return { branchId, supplierId, variantIds };
    });
    // Worst case: every recent line has no price and sits on its own draft or unpriced receipt, so all of them are read.
    const add = (rounds: number, tag: string) => t.run(async ctx => {
      for (let round = 0; round < rounds; round++) {
        for (const [i, variantId] of variantIds.entries()) {
          const code = `${tag}${round}-${i}`;
          const item = { productName: 'Robe', variantLabel: `${i}` };
          for (const open of [true, false]) {
            const orderId = await ctx.db.insert('purchaseOrders', { branchId, reference: `PO-${code}-${open}`, referenceCode: code, status: 'ordered', phase: 'open', supplierId, supplier: { name: 'Coastal Supply' }, issuedRevision: 1, revision: 1, lineCount: 1, openLineCount: 1, orderedUnits: 1, acceptedUnits: 0, dueUnits: 1, totalCost: 0, createdByKey: 'boss', createdByLabel: 'Boss', createdAt: 1, updatedAt: 1 });
            await ctx.db.insert('purchaseOrderLines', { orderId, branchId, variantId, item, ordered: 1, cancelled: 0, accepted: 0, corrected: 0, returned: 0, rejected: 0, acceptedValue: 0, open, sort: 0 });
          }
          const receiptId = await ctx.db.insert('supplierReceipts', { branchId, reference: `GR-${code}`, kind: 'direct', lineCount: 1, acceptedUnits: 1, rejectedUnits: 0, heldUnits: 0, hasExceptions: false, actorKey: 'boss', actorLabel: 'Boss', createdAt: 1, revision: 1 });
          await ctx.db.insert('supplierReceiptLines', { receiptId, branchId, variantId, item, accepted: 1, rejected: 0, corrected: 0, returned: 0 });
        }
      }
    });
    const read = () => measure(t, shortcutEndpoints.lastPurchases, { branchId, variantIds }, buyer);
    await add(3, 'a');
    const first = await read();
    expect(first.result as unknown[]).toHaveLength(50);
    // An item: 3 lists of 3 lines, their 9 orders or receipts and one supplier; plus access. Each document read by id
    // counts as a range too. Measured: 654 ranges.
    expect(first.db.documents).toBeLessThanOrEqual(50 * 19 + 10);
    expect(first.db.ranges).toBeLessThanOrEqual(50 * 13 + 10);
    expect(first.db.documents).toBeLessThanOrEqual(READ_BUDGET_DOCUMENTS);
    expect(first.db.ranges).toBeLessThanOrEqual(READ_BUDGET_RANGES);
    await add(3, 'b');
    const second = await read();
    expect(second.db.documents).toBe(first.db.documents);
    expect(second.db.ranges).toBe(first.db.ranges);
  }, 60_000);

  it('reads 100 reorder points for low stock in one bounded pass', async () => {
    const t = convexTest(schema, modules);
    const boss = { issuer: 'test', subject: 'boss', tokenIdentifier: 'boss', email: 'boss@example.com', emailVerified: true };
    const { branchId, productId } = await t.run(async ctx => {
      const branchId = await seedTestBranch(ctx, 'koh-samui');
      const staffGrantId = await ctx.db.insert('staffGrants', { role: 'manager', branchIds: [branchId], email: boss.email, tokenIdentifier: boss.tokenIdentifier, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' });
      await ctx.db.insert('stockGrants', { branchId, staffGrantId, roles: { requester: true, approver: false, buyer: false, receiver: false, lead: false }, revision: 1, changedBy: 'owner', changedAt: 1 });
      const categoryId = await ctx.db.insert('productCategories', { name: 'Shop', sort: 0 });
      const productId = await ctx.db.insert('products', { categoryId, name: 'Robe', status: 'active', vatProfile: 'standard', options: [], minPrice: 1000, maxPrice: 1000, variantCount: 200, sort: 0, revision: 1 });
      return { branchId, productId };
    });
    const add = (count: number, tag: string, point: { onHand: number; quantity?: number; status?: 'active' | 'archived' }) => t.run(async ctx => {
      const status = point.status ?? 'active';
      for (let i = 0; i < count; i++) {
        const variantId = await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: `${tag}${i}`, price: 1000, status, revision: 1, ...stockSearchFields({ name: 'Robe', status: 'active' }, { label: `${tag}${i}` }) });
        await ctx.db.insert('stockLevels', { branchId, productId, variantId, onHand: point.onHand, revision: 1 });
        await ctx.db.insert('stockReorderPoints', { branchId, variantId, quantity: point.quantity, revision: 1, changedBy: 'boss', changedAt: 1 });
      }
    });
    const read = () => measure(t, todayEndpoints.lowStock, { branchId }, boss);

    // 100 set points, none low: one row and one stock level each, plus access.
    await add(100, 'calm', { onHand: 9, quantity: 5 });
    const calm = await read();
    expect(calm.result).toBeNull();
    expect(calm.db.documents).toBeLessThanOrEqual(205);
    expect(calm.db.ranges).toBeLessThanOrEqual(110);
    // The most it can read: 200 rows, half of them cleared, and 100 set points that each need their item read to
    // find it is archived.
    await t.run(async ctx => {
      for (const table of ['stockReorderPoints', 'stockLevels', 'productVariants'] as const) for (const row of await ctx.db.query(table).collect()) await ctx.db.delete(row._id);
    });
    await add(100, 'gone', { onHand: 1, quantity: 5, status: 'archived' });
    await add(100, 'cleared', { onHand: 1 });
    const worst = await read();
    expect(worst.result).toBeNull();
    expect(worst.db.documents).toBeLessThanOrEqual(405);
    // Ten low ones end it: every row is still listed, but only the first ten items are looked at.
    await t.run(async ctx => {
      for (const row of await ctx.db.query('productVariants').take(10)) await ctx.db.patch(row._id, { status: 'active' });
    });
    const low = await read();
    expect(low.result).toEqual({ count: 9, more: true });
    expect(low.db.documents).toBeLessThanOrEqual(230);
  }, 60_000);

  it('reads a count in review with 60 leads without reading them all', async () => {
    const t = convexTest(schema, modules);
    const boss = { issuer: 'test', subject: 'boss', tokenIdentifier: 'boss', email: 'boss@example.com', emailVerified: true };
    const { branchId, sessionId, variantId } = await t.run(async ctx => {
      const branchId = await seedTestBranch(ctx, 'koh-samui');
      const roles = { requester: true, approver: false, buyer: false, receiver: false, lead: true };
      for (let i = 0; i < 60; i++) {
        const email = i === 0 ? boss.email : `lead${i}@example.com`;
        const staffGrantId = await ctx.db.insert('staffGrants', { role: 'manager', branchIds: [branchId], email, tokenIdentifier: i === 0 ? boss.tokenIdentifier : `lead${i}`, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' });
        await ctx.db.insert('stockGrants', { branchId, staffGrantId, roles, revision: 1, changedBy: 'owner', changedAt: 1 });
      }
      const categoryId = await ctx.db.insert('productCategories', { name: 'Shop', sort: 0 });
      const productId = await ctx.db.insert('products', { categoryId, name: 'Robe', status: 'active', vatProfile: 'standard', options: [], minPrice: 1000, maxPrice: 1000, variantCount: 1, sort: 0, revision: 1 });
      const variantId = await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: 'V0', price: 1000, status: 'active', revision: 1, ...stockSearchFields({ name: 'Robe', status: 'active' }, { label: 'V0' }) });
      await ctx.db.insert('stockLevels', { branchId, productId, variantId, onHand: 1, revision: 1 });
      const sessionId = await ctx.db.insert('stockCountSessions', {
        branchId, scope: { kind: 'branch' }, blind: false, salesMode: 'keep', recountUnits: 4, createdBy: 'lead1', createdByLabel: 'lead1@example.com',
        lastActivityAt: 1, totals: { lines: 200, counted: 200, changed: 0, overRule: 0 }, postedLines: 0, skippedLines: 0, revision: 1,
        state: 'review', open: true, startedAt: 1, submittedAt: 1,
      });
      return { branchId, sessionId, variantId };
    });
    const read = () => measure(t, todayEndpoints.summary, { branchId, today: '2026-01-01' }, boss);

    const notCounted = await read();
    expect(notCounted.result).toMatchObject({ countsToReview: { count: 1, more: false, sessionId } });
    // The count, its leads and access.
    expect(notCounted.db.documents).toBeLessThanOrEqual(15);
    expect(notCounted.db.ranges).toBeLessThanOrEqual(20);

    await t.run(async ctx => {
      const lineId = await ctx.db.insert('stockCountLines', { sessionId, branchId, variantId, label: 'Robe', status: 'counted', snapshotOnHand: 1, changed: false, overRule: false, recountRound: 0, revision: 1 });
      for (let i = 0; i < 150; i++) {
        await ctx.db.insert('stockCountEntries', { sessionId, lineId, variantId, actor: 'boss', actorLabel: boss.email, quantity: 1, mode: 'replace', clientKey: `k${i}`, fingerprint: `f${i}`, countedQty: 1, lineRevision: 1, recountRound: 0, at: 1 });
      }
    });
    const counted = await read();
    expect(counted.result).not.toHaveProperty('countsToReview.sessionId');
    // One saved count, 11 lead grants and the two staff rows that settle it: never every save or every lead.
    expect(counted.db.documents - notCounted.db.documents).toBeLessThanOrEqual(14);
    expect(counted.db.ranges - notCounted.db.ranges).toBeLessThanOrEqual(5);
  }, 60_000);
});

describe('the quick count’s open-count lookup, at its worst', () => {
  // A round still preparing has no line for an item yet, so a category round reads the item and its product, and a bin
  // round reads its bin positions: the most one item may have (128). The sheet asks about 50 items at a time.
  it.each(['category', 'bin'] as const)('keeps 50 items inside the invocation budget for a %s round', { timeout: 60_000 }, async (kind) => {
    const t = convexTest(schema, modules);
    const now = Date.now();
    const identity = { issuer: 'test', subject: 'counter', tokenIdentifier: 'test|counter', email: 'counter@example.com', emailVerified: true };
    const { branchId, categoryId, bins } = await t.run(async (ctx) => {
      const branchId = await seedTestBranch(ctx, 'held-lookup');
      const staffGrantId = await ctx.db.insert('staffGrants', {
        email: identity.email, role: 'manager', branchIds: [branchId], tokenIdentifier: identity.tokenIdentifier,
        revision: 1, createdAt: now, updatedAt: now, updatedByEmail: 'owner@example.com',
      });
      await ctx.db.insert('stockGrants', {
        branchId, staffGrantId, roles: { requester: false, approver: false, buyer: false, receiver: true, lead: false },
        revision: 1, changedBy: 'owner', changedAt: now,
      });
      const bins: Id<'stockBins'>[] = [];
      for (let b = 0; b < (kind === 'bin' ? 128 : 0); b++) bins.push(await ctx.db.insert('stockBins', { branchId, name: `Shelf ${b}`, normalizedName: `shelf ${b}` }));
      return { branchId, categoryId: await ctx.db.insert('productCategories', { name: 'Retail', sort: 0 }), bins };
    });
    const variantIds: Id<'productVariants'>[] = [];
    for (let i = 0; i < 50; i++) {
      variantIds.push(await t.run(async (ctx) => {
        const name = `Item ${i}`;
        const productId = await ctx.db.insert('products', {
          categoryId, name, status: 'active', vatProfile: 'standard', options: [], minPrice: 100, maxPrice: 100, variantCount: 1, sort: i, revision: 1,
        });
        const variantId = await ctx.db.insert('productVariants', {
          productId, optionValueIds: [], label: '50ml', sku: `HELD-${i}`, price: 100, status: 'active', revision: 1,
          ...stockSearchFields({ name, status: 'active' }, { label: '50ml', sku: `HELD-${i}`, barcode: undefined }),
        });
        for (const binId of bins) await ctx.db.insert('stockBinPositions', { branchId, variantId, binId, quantity: 1 });
        return variantId;
      }));
    }
    const sessionId = await t.run((ctx) => ctx.db.insert('stockCountSessions', {
      branchId, scope: kind === 'bin' ? { kind, binId: bins.at(-1)! } : { kind, categoryId }, state: 'preparing', open: true,
      blind: true, salesMode: 'keep', recountUnits: 4, createdBy: identity.tokenIdentifier, createdByLabel: identity.email,
      startedAt: now, lastActivityAt: now, totals: { lines: 0, counted: 0, changed: 0, overRule: 0 }, postedLines: 0, skippedLines: 0, revision: 0,
    }));

    const { result, db } = await measure(t, countEndpoints.itemsInOpenCount, { branchId, variantIds }, identity);
    expect(result).toMatchObject({ sessionId, variantIds });
    // Inside the invocation budget (2,000 ranges, 16,000 docs, 8 MiB). Measured: category 156 ranges, 105 docs;
    // bin 106 ranges, 6,405 docs (1.4 MB).
    expect(db.ranges).toBeLessThanOrEqual(200);
    expect(db.documents).toBeLessThanOrEqual(kind === 'bin' ? 6600 : 150);
    expect(db.bytes).toBeLessThanOrEqual(2 * 1024 * 1024);
  });
});
