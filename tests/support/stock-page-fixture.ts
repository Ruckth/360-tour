/**
 * A big, invented Stock database for the page reads: four branches, every list past a page and the capped counts past
 * their cap. Rows are inserted directly, so the same fixture loads on older versions of the app.
 */
import type { Id } from '../../convex/_generated/dataModel';
import type { MutationCtx } from '../../convex/_generated/server';
import { resolveCommerceSettings } from '../../convex/commerce/model';
import { stockSearchFields } from '../../convex/commerce/private/stockCatalog';
import { seedTestBranch } from '../../convex/testing/staff.test-support';

/** Saturday 7 November 2026, 10:00 in Bangkok. */
export const NOW = Date.parse('2026-11-07T10:00:00+07:00');
export const TODAY = '2026-11-07';
export const MONTH = '2026-11';
const DAY = 86_400_000;

export const PAGE_PEOPLE = ['full', 'lead', 'receiver', 'requester', 'approver', 'buyer', 'none', 'owner'] as const;
export type PagePerson = (typeof PAGE_PEOPLE)[number];
export const pageIdentity = (person: PagePerson) => ({
  issuer: 'test', subject: person, tokenIdentifier: `test|${person}`, email: `${person}@example.com`, emailVerified: true,
});

const NO_ROLES = { requester: false, approver: false, buyer: false, receiver: false, lead: false };
const ALL_ROLES = { requester: true, approver: true, buyer: true, receiver: true, lead: true };
const rolesOf = (person: PagePerson) => person === 'full' ? ALL_ROLES
  : person === 'none' || person === 'owner' ? null : { ...NO_ROLES, [person]: true };

export async function seedStockPages(ctx: MutationCtx) {
  const branchIds: Id<'branches'>[] = [];
  for (const key of ['koh-samui', 'phuket', 'krabi', 'phangan']) branchIds.push(await seedTestBranch(ctx, key));
  const [hot, second] = branchIds;

  for (const person of PAGE_PEOPLE) {
    const staffGrantId = await ctx.db.insert('staffGrants', {
      email: `${person}@example.com`, role: person === 'owner' ? 'owner' : 'manager', branchIds: person === 'owner' ? [] : branchIds,
      tokenIdentifier: `test|${person}`, revision: 1, createdAt: NOW, updatedAt: NOW, updatedByEmail: 'system:test',
    });
    const roles = rolesOf(person);
    if (roles) for (const branchId of branchIds) await ctx.db.insert('stockGrants', { branchId, staffGrantId, roles, revision: 1, changedBy: 'seed', changedAt: NOW });
  }
  for (const branchId of branchIds) await ctx.db.insert('stockBranchPolicies', { branchId, directOrder: true, directReceipt: true, revision: 1, changedBy: 'seed', changedAt: NOW });
  const settings = resolveCommerceSettings(null);
  await ctx.db.insert('commerceSettings', {
    key: 'default', ...settings, paymentsMode: 'attempts',
    stockCosting: { method: 'fifo', startedAt: NOW - 90 * DAY, startedBy: 'seed' },
  });
  await ctx.db.insert('stockValuationBackfill', { state: 'done', throughCreationTime: NOW, variantsDone: 120, oversizedCount: 0, startedAt: NOW - 90 * DAY, doneAt: NOW - 89 * DAY });
  await ctx.db.insert('stockMarginBackfill', { state: 'done', status: 'void', cursor: null, ordersDone: 1, startedAt: NOW - 90 * DAY, doneAt: NOW - 89 * DAY });

  const suppliers: Id<'suppliers'>[] = [];
  for (let i = 0; i < 6; i++) suppliers.push(await ctx.db.insert('suppliers', { name: `Supplier ${i}`, nameKey: `supplier ${i}`, status: 'active', revision: 1, createdAt: NOW, updatedAt: NOW }));

  const categories: Id<'productCategories'>[] = [];
  for (let i = 0; i < 100; i++) categories.push(await ctx.db.insert('productCategories', { name: `Category ${i}`, sort: i }));

  const variants: Id<'productVariants'>[] = [];
  const names: string[] = [];
  for (let i = 0; i < 120; i++) {
    const name = `Item ${String(i).padStart(3, '0')}`;
    const sku = `SKU-${String(i).padStart(4, '0')}`;
    const lotTracked = i % 20 === 19;
    const productId = await ctx.db.insert('products', {
      categoryId: categories[i % 100], name, status: 'active', vatProfile: 'standard', options: [], minPrice: 25000, maxPrice: 25000, variantCount: 1, sort: i, revision: 1,
    });
    variants.push(await ctx.db.insert('productVariants', {
      productId, optionValueIds: [], label: '50ml', sku, price: 25000, status: 'active', revision: 1, ...(lotTracked ? { lotTracked: true } : {}),
      ...stockSearchFields({ name, status: 'active' }, { label: '50ml', sku, barcode: undefined }),
    }));
    names.push(`${name} · 50ml`);
  }

  // Levels and reorder points. At the working branch only items 31, 45 and 90 are low: the first sits behind 30 healthy ones.
  const low = new Set([31, 45, 90]);
  for (const [i, variantId] of variants.entries()) {
    const productId = (await ctx.db.get(variantId))!.productId;
    for (const [b, branchId] of branchIds.entries()) {
      if (b > 0 && i >= 60) continue;
      if (b === 0 && i === 1) continue;
      const onHand = b === 0 ? (low.has(i) ? 2 : i === 100 ? -1 : 500) : i % 7 === 0 ? 0 : 20;
      await ctx.db.insert('stockLevels', { branchId, productId, variantId, onHand, revision: 1, needsRecount: b === 0 && i < 110 });
    }
    if (i < 110) await ctx.db.insert('stockReorderPoints', { branchId: hot, variantId, ...(i % 11 === 10 ? {} : { quantity: 5 }), revision: 1, changedBy: 'seed', changedAt: NOW });
    if (i < 30) await ctx.db.insert('stockReorderPoints', { branchId: second, variantId, quantity: 30, revision: 1, changedBy: 'seed', changedAt: NOW });
    if (i % 4 === 0) await ctx.db.insert('stockIncoming', { branchId: hot, variantId, quantity: 6 });
  }

  const movements: Id<'stockMovements'>[] = [];
  const kinds = ['sale', 'sale', 'sale', 'purchase_receipt', 'write_off', 'adjust', 'count', 'return'] as const;
  for (let i = 0; i < 400; i++) {
    const kind = kinds[i % kinds.length];
    const lost = kind === 'write_off' || kind === 'adjust' || kind === 'sale';
    const actor = i % 3 === 0 ? 'somchai@example.com' : 'full@example.com';
    movements.push(await ctx.db.insert('stockMovements', {
      branchId: hot, variantId: variants[i % 40], delta: lost ? -1 : 1, before: 10, after: lost ? 9 : 11, kind,
      ...(kind === 'write_off' || kind === 'adjust' ? { reasonCode: i % 2 ? 'damaged' : 'expired' } : {}),
      sourceKey: `hist:${i}`, actor: `test|${actor}`, actorLabel: actor, itemLabel: names[i % 40], sku: `SKU-${String(i % 40).padStart(4, '0')}`,
      createdAt: NOW - 5 * DAY + i * 60_000,
    }));
  }
  for (let i = 0; i < 120; i++) {
    const movementId = movements[i * 3];
    await ctx.db.insert('stockProblemReports', {
      branchId: hot, movementId, actor: 'test|receiver', actorLabel: 'receiver@example.com', reason: `Check ${i}`,
      createdAt: NOW - 1000 - i, status: i < 110 ? 'open' : 'resolved', revision: 1,
    });
  }

  // Valuation: one running total per item with stock, cost rows for the loss movements, margins by month.
  for (const [i, variantId] of variants.entries()) {
    for (const [b, branchId] of branchIds.entries()) {
      if (b > 0 && i >= 30) continue;
      await ctx.db.insert('stockValues', {
        branchId, variantId, quantity: i === 100 ? -1 : 10, value: i === 100 ? -500 : 5000 + i, estimatedQty: 0, missingQty: i % 17 === 0 ? 10 : 0,
        estimatedRows: 0, missingRows: i % 17 === 0 ? 1 : 0, needsCost: i % 17 === 0, method: 'fifo', revision: 1,
      });
    }
    if (i % 17 === 0) {
      await ctx.db.insert('stockValuationLayers', {
        scope: 'branch', branchId: hot, variantId, kind: 'purchase_receipt', createdAt: NOW - 20 * DAY, quantity: 10, value: 0,
        remainingQty: 10, remainingValue: 0, open: true, cost: 'missing', source: 'seed', listed: true,
      });
    }
  }
  for (let i = 0; i < 6; i++) {
    await ctx.db.insert('stockValuationLayers', {
      scope: 'transit', branchId: second, variantId: variants[i], kind: 'transfer_out', createdAt: NOW - DAY, quantity: 2, value: 700,
      remainingQty: 2, remainingValue: 700, open: true, cost: 'actual', source: 'transfer', listed: false,
    });
  }
  for (const [i, movementId] of movements.entries()) {
    const movement = (await ctx.db.get(movementId))!;
    if (movement.kind !== 'write_off' && movement.kind !== 'adjust') continue;
    await ctx.db.insert('stockValuationLayers', {
      scope: 'branch', branchId: hot, variantId: movement.variantId, movementId, kind: movement.kind, createdAt: movement.createdAt,
      quantity: movement.delta, value: -400 - i, remainingQty: 0, remainingValue: 0, open: false, cost: i % 5 === 0 ? 'estimated' : 'actual', source: 'current', listed: false,
    });
  }
  for (const month of ['2026-10', MONTH]) {
    for (let i = 0; i < 80; i++) {
      await ctx.db.insert('stockMarginMonths', { branchId: hot, month, variantId: variants[i], units: 3, revenue: 75000 + i, cost: 30000, estimated: 0, missing: i === 5 ? 1 : 0 });
    }
  }

  // Purchasing: orders in every phase, requests, receipts and held goods.
  const orders: Id<'purchaseOrders'>[] = [];
  for (let i = 0; i < 60; i++) {
    const phase = i < 30 ? 'open' : i < 40 ? 'draft' : 'closed';
    const supplierId = suppliers[i % 6];
    const orderId = await ctx.db.insert('purchaseOrders', {
      branchId: hot, reference: `PO-${String(i).padStart(6, '0')}`, referenceCode: `A${String(i).padStart(4, '0')}`,
      status: phase === 'open' ? 'ordered' : phase === 'draft' ? 'draft' : 'received', phase, supplierId, supplier: { name: `Supplier ${i % 6}` },
      ...(phase === 'open' ? { expectedDate: `2026-11-${String(1 + (i % 12)).padStart(2, '0')}`, issuedAt: NOW - DAY + i } : {}),
      issuedRevision: phase === 'draft' ? 0 : 1, revision: 2, lineCount: 2, openLineCount: phase === 'open' ? 2 : 0,
      orderedUnits: 20, acceptedUnits: phase === 'closed' ? 20 : 0, dueUnits: phase === 'open' ? 20 : 0, totalCost: 100000,
      createdByKey: 'test|full', createdByLabel: 'full@example.com', createdAt: NOW - 2 * DAY + i, updatedAt: NOW - DAY + i,
    });
    orders.push(orderId);
    for (const [sort, variantId] of [variants[i % 40], variants[(i + 7) % 40]].entries()) {
      await ctx.db.insert('purchaseOrderLines', {
        orderId, branchId: hot, variantId, item: { productName: 'Item', variantLabel: '50ml', sku: 'SKU' }, ordered: 10, cancelled: 0,
        accepted: phase === 'closed' ? 10 : 0, rejected: 0, acceptedValue: phase === 'closed' ? 50_000 : 0, corrected: 0, returned: 0, unitCost: 5000,
        open: phase === 'open', sort,
      });
    }
  }
  const requests: Id<'purchaseRequests'>[] = [];
  const requestStatuses = ['awaiting_approval', 'approved', 'draft', 'needs_changes'] as const;
  for (let i = 0; i < 48; i++) {
    const status = requestStatuses[i % 4];
    const requester = i % 8 < 4 ? 'requester' : 'full';
    const requestId = await ctx.db.insert('purchaseRequests', {
      branchId: hot, reference: `PR-${String(i).padStart(6, '0')}`, referenceCode: `R${String(i).padStart(4, '0')}`, status,
      requesterKey: `test|${requester}`, requesterLabel: `${requester}@example.com`, lineCount: 2, revision: 1, itemSummary: ['Item'],
      needBySort: '2026-11-20', ...(status === 'approved' ? { fullyOrdered: false, decidedByKey: 'test|approver', decidedByLabel: 'approver@example.com', decidedAt: NOW } : {}),
      submittedAt: NOW - DAY + i, createdAt: NOW - 2 * DAY + i, updatedAt: NOW - DAY + i,
    });
    requests.push(requestId);
    for (let sort = 0; sort < 2; sort++) {
      await ctx.db.insert('purchaseRequestLines', {
        requestId, branchId: hot, requesterKey: `test|${requester}`, variantId: variants[(i + sort) % 40], item: { productName: 'Item', variantLabel: '50ml' },
        quantity: 4, approvedQuantity: status === 'approved' ? 4 : 0, committedQuantity: 0, requestStatus: status, sort,
      });
    }
  }
  const receipts: Id<'supplierReceipts'>[] = [];
  const holds: Id<'purchaseHolds'>[] = [];
  for (let i = 0; i < 30; i++) {
    const orderId = orders[i % 12];
    const receiptId = await ctx.db.insert('supplierReceipts', {
      branchId: hot, reference: `GR-${String(i).padStart(6, '0')}`, kind: 'order', orderId, orderReference: `PO-${String(i % 12).padStart(6, '0')}`,
      supplierId: suppliers[i % 6], supplier: { name: `Supplier ${i % 6}` }, deliveryReference: `DN-${i}`, deliveryKey: `dn-${i}`,
      lineCount: 2, acceptedUnits: 8, rejectedUnits: 0, heldUnits: 1, hasExceptions: true, invoiceTotal: 40000, acceptedValue: 40000,
      actorKey: 'test|receiver', actorLabel: 'receiver@example.com', createdAt: NOW - DAY + i, revision: 1,
    });
    receipts.push(receiptId);
    for (let line = 0; line < 2; line++) {
      await ctx.db.insert('supplierReceiptLines', {
        receiptId, branchId: hot, orderId, variantId: variants[(i + line) % 40], item: { productName: 'Item', variantLabel: '50ml' },
        accepted: 4, rejected: 0, corrected: 0, returned: 0, unitCost: 5000,
      });
    }
    holds.push(await ctx.db.insert('purchaseHolds', {
      branchId: hot, status: 'open', receiptId, receiptReference: `GR-${String(i).padStart(6, '0')}`, orderId, orderReference: `PO-${String(i % 12).padStart(6, '0')}`,
      variantId: variants[i % 40], item: { productName: 'Item', variantLabel: '50ml' }, quantity: 1, acceptedQuantity: 0, reason: 'Box opened',
      createdAt: NOW - DAY + i, revision: 1, supplierId: suppliers[i % 6], supplierName: `Supplier ${i % 6}`,
    }));
  }

  // Transfers both ways, with other branches repeating, and one in transit per destination line.
  const transfers: Id<'stockTransfers'>[] = [];
  for (let i = 0; i < 60; i++) {
    const out = i < 30;
    const other = branchIds[1 + (i % 3)];
    const transferId = await ctx.db.insert('stockTransfers', {
      originId: out ? hot : other, destinationId: out ? other : hot, sourceKey: `tr:${i}`, state: i % 2 ? 'inTransit' : 'draft', revision: 1,
      createdBy: 'full@example.com', createdAt: NOW - DAY + i, ...(i % 2 ? { sentAt: NOW - 1000 + i, sentBy: 'full@example.com' } : {}),
    });
    transfers.push(transferId);
    for (let line = 0; line < 3; line++) await ctx.db.insert('stockTransferLines', { transferId, variantId: variants[(i + line) % 40], quantity: 2, received: 0, allocations: [], receivedLots: [] });
  }

  // Six lot-tracked items with 40 lots each: over 100 expired and over 100 within a week.
  const tracked = [19, 39, 59, 79, 99, 119];
  let lotNo = 0;
  for (const i of tracked) {
    await ctx.db.insert('stockTracking', { variantId: variants[i], enabledBy: 'seed', enabledAt: NOW - 90 * DAY });
    for (let n = 0; n < 42; n++) {
      const expiresAt = n < 19 ? NOW - (19 - n) * 3_600_000 : n < 38 ? NOW + (n - 18) * 3 * 3_600_000 : NOW + (10 + (n - 38) * 3) * DAY;
      const code = `L-${i}-${n}`;
      const lotId = await ctx.db.insert('stockLots', { variantId: variants[i], code, expiresAt });
      await ctx.db.insert('stockLotBalances', { branchId: hot, variantId: variants[i], lotId, expiresAt, onHand: 2, inStock: true, revision: 1 });
      lotNo++;
    }
  }

  // Checkout holds on items without lots, with their open bills.
  for (let i = 0; i < 30; i++) {
    const orderId = await ctx.db.insert('orders', {
      orderNumber: 1000 + i, currency: 'THB', status: 'draft', itemCount: 1, hasItems: true, stockBranchId: hot, total: 25000, due: 25000, revision: 1,
      createdBy: 'till', createdAt: NOW, updatedAt: NOW, vatVersion: 2,
    });
    await ctx.db.insert('stockReservations', {
      branchId: hot, variantId: variants[i % 10], sourceKey: `hold:${i}`, quantity: 1, expiresAt: NOW + 600_000 + i, allocations: [],
      orderId, checkout: true, state: 'active', actor: 'till', createdAt: NOW,
    });
  }

  // An open count in review and two older rounds.
  const round = {
    branchId: hot, scope: { kind: 'branch' as const }, blind: false, salesMode: 'keep' as const, recountUnits: 4,
    createdBy: 'test|receiver', createdByLabel: 'receiver@example.com', lastActivityAt: NOW,
    totals: { lines: 60, counted: 40, changed: 20, overRule: 0 }, postedLines: 0, skippedLines: 0, revision: 1,
  };
  for (let i = 0; i < 2; i++) await ctx.db.insert('stockCountSessions', { ...round, state: 'cancelled', open: false, startedAt: NOW - 10 * DAY + i, cancelReason: 'Old' });
  const sessionId = await ctx.db.insert('stockCountSessions', { ...round, state: 'review', open: true, startedAt: NOW - 3_600_000, submittedAt: NOW - 1000 });
  await ctx.db.insert('stockCountOpenRounds', { branchId: hot, sessionId, scopeKind: 'branch', acceptsNewStock: true, salesMode: 'keep' });
  for (let i = 0; i < 60; i++) {
    const counted = i < 40;
    await ctx.db.insert('stockCountLines', {
      sessionId, branchId: hot, variantId: variants[i], label: names[i], sku: `SKU-${String(i).padStart(4, '0')}`,
      status: counted ? 'counted' : 'pending', snapshotOnHand: 500,
      ...(counted ? { countedQty: i < 20 ? 499 : 500, countedAt: NOW - 2000, countedByLabel: 'receiver@example.com', systemAtCount: 500, diff: i < 20 ? -1 : 0 } : {}),
      changed: i < 20, overRule: false, recountRound: 0, revision: counted ? 1 : 0,
    });
  }

  return { hot, second, branchIds, variants, suppliers, orders, requests, receipts, holds, transfers, sessionId, lots: lotNo };
}

export type StockPageSeed = Awaited<ReturnType<typeof seedStockPages>>;
