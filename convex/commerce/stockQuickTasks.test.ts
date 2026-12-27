// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import schema from '../schema';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { emptyStockRoles } from './private/stockAccess';
import { writeStockMovement } from './private/stockLedger';

const modules = import.meta.glob('/convex/**/*.ts');
const stock = api.commerce.stock;
const paginationOpts = { numItems: 25, cursor: null };

async function fixture() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner' });
  const lead = t.withIdentity({ email: 'lead@example.com', emailVerified: true, tokenIdentifier: 'lead' });
  const receiver = t.withIdentity({ email: 'receiver@example.com', emailVerified: true, tokenIdentifier: 'receiver' });
  const { branchId, otherBranchId, leadId, receiverId } = await t.run(async ctx => {
    const branchId = await seedTestBranch(ctx);
    const otherBranchId = await seedTestBranch(ctx, 'other');
    const grant = (name: string, role: 'manager' | 'cashier') => ctx.db.insert('staffGrants', {
      role, branchIds: [branchId], email: `${name}@example.com`, tokenIdentifier: name, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
    });
    return { branchId, otherBranchId, leadId: await grant('lead', 'manager'), receiverId: await grant('receiver', 'cashier') };
  });
  await owner.mutation(stock.setGrant, { branchId, staffGrantId: leadId, roles: { ...emptyStockRoles, lead: true, receiver: true }, expectedRevision: 0 });
  await owner.mutation(stock.setGrant, { branchId, staffGrantId: receiverId, roles: { ...emptyStockRoles, receiver: true }, expectedRevision: 0 });
  const productId = await lead.mutation(stock.saveProduct, {
    branchId, name: 'Linen robe', vatProfile: 'standard', variants: [{ label: 'Medium', sku: 'ROBE-M', price: 74_900 }],
  });
  const variantId = (await lead.query(stock.getProduct, { branchId, productId }))!.variants[0]._id;
  return { t, lead, receiver, branchId, otherBranchId, productId, variantId };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

const addRows = ({ t, branchId, variantId }: Fixture, rows: { actor: string; label?: string; reasonCode?: string; kind?: 'sale' | 'adjust' }[]) =>
  t.run(async ctx => {
    const ids: Id<'stockMovements'>[] = [];
    for (const [index, row] of rows.entries()) {
      ids.push(await ctx.db.insert('stockMovements', { fingerprint: 'seed',
        branchId, variantId, kind: row.kind ?? 'sale', delta: -1, before: 9, after: 8, sourceKey: `sale:rows:${index}`,
        actor: row.actor, actorLabel: row.label, reasonCode: row.reasonCode, itemLabel: 'Linen robe · Medium', createdAt: 1_000 + index,
      }));
    }
    return ids;
  });

it('finds activity by part of a staff name or email, and never by a hidden sign-in token', async () => {
  const f = await fixture();
  const [desk, , token] = await addRows(f, [
    { actor: 'x|desk', label: 'front.desk@example.com' }, { actor: 'x|spa', label: 'spa@example.com' }, { actor: 'https://clerk.example.com|user_front' },
  ]);
  const search = (actor: string) => f.lead.query(stock.listActivity, { branchId: f.branchId, actor, paginationOpts });
  expect((await search('front')).page.map(row => row._id)).toEqual([desk]);
  expect((await search(' DESK@ ')).page.map(row => row._id)).toEqual([desk]);
  expect((await search('user_front')).page).toEqual([]);
  expect((await search('')).page.map(row => row._id)).toContain(token);
});

it('looks past the first page of rows for a staff, reason or item and type match, a bounded number of rows at a time', async () => {
  const f = await fixture();
  // Newest first: 150 sales by the spa, then one old adjustment by the desk.
  await addRows(f, [
    { actor: 'x|desk', label: 'desk@example.com', reasonCode: 'damaged', kind: 'adjust' },
    ...Array.from({ length: 150 }, () => ({ actor: 'x|spa', label: 'spa@example.com' })),
  ]);
  const page = (filter: { actor?: string; reasonCode?: string; variantId?: Id<'productVariants'>; kind?: 'adjust' }, cursor: string | null) =>
    f.lead.query(stock.listActivity, { branchId: f.branchId, ...filter, paginationOpts: { numItems: 25, cursor } });
  /** Every step from the top until one has a match: the pages it took. */
  const steps = async (filter: Parameters<typeof page>[0]) => {
    let last = await page(filter, null);
    const pages = [last];
    while (!last.page.length && !last.isDone) {
      last = await page(filter, last.continueCursor);
      pages.push(last);
    }
    return pages;
  };
  // A reason alone starts at its index, so the match is in the first step.
  expect((await steps({ reasonCode: 'damaged' })).map(result => result.page.length)).toEqual([1]);
  for (const filter of [{ actor: 'desk' }, { variantId: f.variantId, kind: 'adjust' as const }]) {
    const pages = await steps(filter);
    // The match is row 151, so the fourth step of 50 rows finds it.
    expect(pages.map(result => result.page.length)).toEqual([0, 0, 0, 1]);
    expect(pages[3].page).toMatchObject([{ kind: 'adjust', actorLabel: 'desk@example.com' }]);
  }
  // A filtered step is every match among the 50 rows it looked at: never longer than two screen pages, so the client doesn't split it.
  const first = await page({ actor: 'spa' }, null);
  expect(first.page).toHaveLength(50);
  const second = await page({ actor: 'spa' }, first.continueCursor);
  const third = await page({ actor: 'spa' }, second.continueCursor);
  expect(new Set([...first.page, ...second.page, ...third.page].map(row => row._id)).size).toBe(150);
});

it('tells only stock leads how many units a row can still put back', async () => {
  const f = await fixture();
  const { branchId, variantId } = f;
  const operationId = await f.lead.mutation(stock.postOperation, {
    branchId, kind: 'opening', operationKey: 'opening', lines: [{ variantId, quantity: 9, expectedRevision: 0 }],
  });
  const { lines: [{ movementId }] } = await f.lead.query(stock.getOperation, { branchId, operationId });
  await f.t.run(ctx => writeStockMovement(ctx, { branchId, variantId, kind: 'sale', delta: -1, sourceKey: 'sale:one:robe', actor: 'desk' }));
  const rows = async (staff: Fixture['lead']) => Object.fromEntries((await staff.query(stock.listActivity, { branchId, paginationOpts })).page.map(row => [row.kind, row.reversibleQuantity]));
  expect(await rows(f.lead)).toEqual({ opening: 9, sale: undefined });
  expect(await rows(f.receiver)).toEqual({ opening: undefined, sale: undefined });
  await f.lead.mutation(stock.postCorrection, { branchId, movementId, quantity: 3, expectedRevision: 2, reason: 'Miscounted', operationKey: 'fix' });
  expect(await rows(f.lead)).toEqual({ correction: undefined, opening: 6, sale: undefined });
  await expect(f.receiver.mutation(stock.postCorrection, { branchId, movementId, quantity: 1, expectedRevision: 3, reason: 'No', operationKey: 'refused' }))
    .rejects.toMatchObject({ data: { code: 'STOCK_FORBIDDEN' } });
});

const archive = (f: Fixture, extra: { onlyUnused?: boolean } = {}) =>
  f.lead.mutation(stock.archiveProduct, { branchId: f.branchId, productId: f.productId, expectedRevision: 1, ...extra });
/** The three parts of the question the screen asks before it archives. */
const impact = async (f: Fixture) => {
  const args = { branchId: f.branchId, productId: f.productId };
  const [used, waiting, drafts] = await Promise.all([
    f.lead.query(stock.productArchiveImpact, args), f.lead.query(stock.productArchiveWaiting, args), f.lead.query(stock.productArchiveUnissued, args),
  ]);
  const unchecked = waiting.unchecked || drafts.unchecked;
  return { ...used, ...waiting, unissued: drafts.unissued, unchecked, asks: used.inUse || waiting.waiting || drafts.unissued || unchecked };
};

it('archives an unused product without asking and restores it on Undo', async () => {
  const f = await fixture();
  await expect(impact(f)).resolves.toMatchObject({ asks: false, hasStock: false, hasReservations: false, openOrders: 0 });
  await archive(f, { onlyUnused: true });
  await f.lead.mutation(stock.restoreProduct, { branchId: f.branchId, productId: f.productId, expectedRevision: 2 });
  expect(await f.t.run(ctx => ctx.db.get(f.productId))).toMatchObject({ status: 'active', revision: 3 });
});

/** An open count round, as starting one leaves it. */
const openCount = (f: Fixture, scope: Doc<'stockCountSessions'>['scope'], branchId = f.branchId, itemIds?: Id<'productVariants'>[]) =>
  f.t.run(ctx => ctx.db.insert('stockCountSessions', {
    branchId, scope, itemIds, blind: true, salesMode: 'keep', state: 'counting', open: true, recountUnits: 4,
    createdBy: 'lead', createdByLabel: 'lead@example.com', startedAt: 1, lastActivityAt: 1,
    totals: { lines: 0, counted: 0, changed: 0, overRule: 0 }, postedLines: 0, skippedLines: 0, revision: 1,
  }));

/** A purchase request line for the fixture's item, as a saved request would leave it. */
const requestLine = (f: Fixture, requestStatus: Doc<'purchaseRequestLines'>['requestStatus'], approvedQuantity: number, committedQuantity: number, branchId = f.branchId) =>
  f.t.run(async ctx => {
    const requestId = await ctx.db.insert('purchaseRequests', {
      branchId, reference: 'PR-1', referenceCode: 'PR-1', status: requestStatus, requesterKey: 'desk', requesterLabel: 'desk@example.com',
      lineCount: 1, revision: 1, createdAt: 1, updatedAt: 1,
    });
    await ctx.db.insert('purchaseRequestLines', {
      requestId, branchId, requesterKey: 'desk', variantId: f.variantId, item: { productName: 'Linen robe', variantLabel: 'Medium' },
      quantity: 4, approvedQuantity, committedQuantity, requestStatus, sort: 0,
    });
  });
const heldDelivery = (f: Fixture, status: 'open' | 'declined', branchId = f.branchId) => f.t.run(async ctx => {
  const supplierId = await ctx.db.insert('suppliers', { name: 'Coastal Supply', nameKey: 'coastal supply', status: 'active', revision: 1, createdAt: 1, updatedAt: 1 });
  const receiptId = await ctx.db.insert('supplierReceipts', {
    branchId, reference: 'GR-1', kind: 'order', supplierId, supplier: { name: 'Coastal Supply' }, lineCount: 1,
    acceptedUnits: 0, rejectedUnits: 0, heldUnits: 2, hasExceptions: true, actorKey: 'desk', actorLabel: 'desk@example.com', createdAt: 1, revision: 1,
  });
  await ctx.db.insert('purchaseHolds', {
    branchId, status, receiptId, receiptReference: 'GR-1', variantId: f.variantId, item: { productName: 'Linen robe', variantLabel: 'Medium' },
    quantity: 2, acceptedQuantity: 0, reason: 'Box opened', createdAt: 1, revision: 1,
  });
});

/** An order or transfer that hasn't been issued: its lines are not open, so only the draft check can see them. */
const draftOrder = (f: Fixture, status: 'draft' | 'awaiting_approval' | 'deleted', branchId = f.branchId, withItem = true) => f.t.run(async ctx => {
  const supplierId = await ctx.db.insert('suppliers', { name: 'Coastal Supply', nameKey: 'coastal supply', status: 'active', revision: 1, createdAt: 1, updatedAt: 1 });
  const orderId = await ctx.db.insert('purchaseOrders', {
    branchId, reference: 'PO-2', referenceCode: 'PO-2', status, phase: status === 'deleted' ? 'deleted' : 'draft', supplierId, supplier: { name: 'Coastal Supply' },
    issuedRevision: 0, revision: 1, lineCount: withItem ? 1 : 0, openLineCount: 0, orderedUnits: withItem ? 4 : 0, acceptedUnits: 0, dueUnits: 0, totalCost: 0,
    createdByKey: 'lead', createdByLabel: 'lead@example.com', createdAt: 1, updatedAt: 1,
  });
  if (withItem) await ctx.db.insert('purchaseOrderLines', {
    orderId, branchId, variantId: f.variantId, item: { productName: 'Linen robe', variantLabel: 'Medium' },
    ordered: 4, cancelled: 0, accepted: 0, rejected: 0, acceptedValue: 0, corrected: 0, returned: 0, unitCost: 100, open: false, sort: 0,
  });
});
const transfer = (f: Fixture, state: 'draft' | 'inTransit' | 'cancelled') => f.t.run(async ctx => {
  const transferId = await ctx.db.insert('stockTransfers', { originId: f.branchId, destinationId: f.otherBranchId, sourceKey: 'move', state, createdBy: 'lead', createdAt: 1 });
  await ctx.db.insert('stockTransferLines', { transferId, variantId: f.variantId, quantity: 1, received: 0, allocations: [], receivedLots: [] });
});

const uses: Record<string, (f: Fixture) => Promise<unknown>> = {
  'stock at this branch': f => f.t.run(ctx => writeStockMovement(ctx, {
    branchId: f.branchId, variantId: f.variantId, kind: 'opening', delta: 2, sourceKey: 'late', actor: 'lead',
  })),
  'stock below zero': f => f.t.run(ctx => ctx.db.insert('stockLevels', { branchId: f.branchId, productId: f.productId, variantId: f.variantId, onHand: -1, revision: 1 })),
  'stock at another branch': f => f.t.run(ctx => writeStockMovement(ctx, {
    branchId: f.otherBranchId, variantId: f.variantId, kind: 'opening', delta: 2, sourceKey: 'late', actor: 'lead',
  })),
  'a hold': f => f.t.run(async ctx => {
    const place = { branchId: f.branchId, variantId: f.variantId };
    await ctx.db.insert('stockLevels', { ...place, productId: f.productId, onHand: 0, revision: 1 });
    await ctx.db.insert('stockReservations', { ...place, sourceKey: 'hold', quantity: 1, expiresAt: Date.now() + 1000, allocations: [], state: 'active', actor: 'desk', createdAt: 1 });
  }),
  'an open order at another branch': f => f.t.run(async ctx => {
    const supplierId = await ctx.db.insert('suppliers', { name: 'Coastal Supply', nameKey: 'coastal supply', status: 'active', revision: 1, createdAt: 1, updatedAt: 1 });
    const orderId = await ctx.db.insert('purchaseOrders', {
      branchId: f.otherBranchId, reference: 'PO-1', referenceCode: 'PO-1', status: 'ordered', phase: 'open', supplierId, supplier: { name: 'Coastal Supply' },
      issuedRevision: 1, revision: 2, lineCount: 1, openLineCount: 1, orderedUnits: 4, acceptedUnits: 0, dueUnits: 4, totalCost: 400,
      createdByKey: 'lead', createdByLabel: 'lead@example.com', issuedAt: 1, createdAt: 1, updatedAt: 1,
    });
    await ctx.db.insert('purchaseOrderLines', {
      orderId, branchId: f.otherBranchId, variantId: f.variantId, item: { productName: 'Linen robe', variantLabel: 'Medium' },
      ordered: 4, cancelled: 0, accepted: 0, rejected: 0, acceptedValue: 0, corrected: 0, returned: 0, unitCost: 100, open: true, sort: 0,
    });
  }),
  'a delivery held for a decision': f => heldDelivery(f, 'open'),
  'a delivery held at another branch': f => heldDelivery(f, 'open', f.otherBranchId),
  'a request waiting for approval': f => requestLine(f, 'awaiting_approval', 0, 0),
  // Sending either of these later would fail on the archived item.
  'a draft request': f => requestLine(f, 'draft', 0, 0),
  'a request sent back for changes, at another branch': f => requestLine(f, 'needs_changes', 0, 0, f.otherBranchId),
  'an approved request not ordered yet, at another branch': f => requestLine(f, 'approved', 4, 3, f.otherBranchId),
  'more request lines than one check reads': async f => { for (let i = 0; i < 101; i++) await requestLine(f, 'closed', 0, 0); },
  'units on the way between branches': f => transfer(f, 'inTransit'),
  'an open count that picked it': f => openCount(f, { kind: 'items' }, f.branchId, [f.variantId]),
  'an open whole-branch count at another branch': f => openCount(f, { kind: 'branch' }, f.otherBranchId),
  'a saved draft order': f => draftOrder(f, 'draft'),
  'an order waiting for approval, at another branch': f => draftOrder(f, 'awaiting_approval', f.otherBranchId),
  'a transfer not sent yet': f => transfer(f, 'draft'),
  'more unissued drafts than one check reads': async f => { for (let i = 0; i < 13; i++) await draftOrder(f, 'draft', i % 2 ? f.branchId : f.otherBranchId, false); },
};

it.each(Object.keys(uses))('asks first, and refuses a quiet archive, when the product has %s', async name => {
  const f = await fixture();
  // The screen saw an unused product; this arrives before its archive reaches the server.
  await expect(impact(f)).resolves.toMatchObject({ asks: false });
  await uses[name](f);
  await expect(archive(f, { onlyUnused: true })).rejects.toMatchObject({ data: { code: 'STOCK_PRODUCT_IN_USE' } });
  expect(await f.t.run(ctx => ctx.db.get(f.productId))).toMatchObject({ status: 'active', revision: 1 });
  await expect(impact(f)).resolves.toMatchObject({ asks: true });
  // Confirmed in the dialog, it archives as before.
  await archive(f);
  expect(await f.t.run(ctx => ctx.db.get(f.productId))).toMatchObject({ status: 'archived' });
});

it('does not ask about a request or held delivery that is finished with', async () => {
  const f = await fixture();
  await heldDelivery(f, 'declined');
  await requestLine(f, 'approved', 4, 4);
  await requestLine(f, 'approved', 0, 0);
  for (const status of ['declined', 'closed', 'deleted'] as const) await requestLine(f, status, 4, 0);
  await draftOrder(f, 'deleted');
  await transfer(f, 'cancelled');
  for (let i = 0; i < 12; i++) await draftOrder(f, 'draft', f.branchId, false);
  await expect(impact(f)).resolves.toMatchObject({ asks: false, heldDelivery: false, requested: false, unissued: false, unchecked: false });
  await archive(f, { onlyUnused: true });
  expect(await f.t.run(ctx => ctx.db.get(f.productId))).toMatchObject({ status: 'archived' });
});

it('says which of a held delivery and a request the archive asks about', async () => {
  const f = await fixture();
  await requestLine(f, 'awaiting_approval', 0, 0);
  await expect(impact(f)).resolves.toMatchObject({ asks: true, requested: true, heldDelivery: false });
  await heldDelivery(f, 'open');
  await expect(impact(f)).resolves.toMatchObject({ asks: true, requested: true, heldDelivery: true });
});

it('says when an open count is why the archive asks', async () => {
  const f = await fixture();
  await openCount(f, { kind: 'items' }, f.otherBranchId, []);
  await expect(impact(f)).resolves.toMatchObject({ asks: false, counting: false });
  await openCount(f, { kind: 'branch' });
  // Not stock in use: the question mustn't point at stock or orders elsewhere.
  await expect(impact(f)).resolves.toMatchObject({ asks: true, counting: true, inUse: false, unchecked: false });
});

it('says whether the archive asks about an unissued draft, or had too much to check', async () => {
  const f = await fixture();
  await draftOrder(f, 'awaiting_approval');
  await expect(impact(f)).resolves.toMatchObject({ asks: true, unissued: true, unchecked: false, inUse: false });
  for (let i = 0; i < 12; i++) await draftOrder(f, 'draft', f.branchId, false);
  await expect(impact(f)).resolves.toMatchObject({ asks: true, unissued: false, unchecked: true });
  // A long request history is also "too much to check", not a request that is waiting.
  const g = await fixture();
  for (let i = 0; i < 101; i++) await requestLine(g, 'closed', 0, 0);
  await expect(impact(g)).resolves.toMatchObject({ asks: true, requested: false, unchecked: true, inUse: false });
});

it('keeps archiving to product editors', async () => {
  const f = await fixture();
  await expect(f.receiver.mutation(stock.archiveProduct, { branchId: f.branchId, productId: f.productId, expectedRevision: 1, onlyUnused: true })).rejects.toThrow();
  expect(await f.t.run(ctx => ctx.db.get(f.productId))).toMatchObject({ status: 'active' });
});
